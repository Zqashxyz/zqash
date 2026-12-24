//! Circuit with 2 inputs and 2 outputs. 1024 rows, 65 columns, constraint degree 4.
//!
//! Two identical lanes run in parallel: lane k proves input k and output k.
//! A lane is 32 slots of 32 rows, one slot = one Poseidon2 compression (input 16, output 8):
//!   0      nf      = C(sk, [DOM_NF, index])
//!   1      owner   = C(sk, DOM_OWNER)
//!   2      partial = C(owner, rho)
//!   3      cm      = C(partial, VAL)
//!   4..28  24 tree levels
//!   28     output  = C(partial_out, VAL)
//!   29..32 free, they continue the chain
//! Rows of a slot: 0 initial linear layer, 1..=4 full rounds, 5..=24 partial,
//! 25..=28 full, 29..=30 idle, 31 link to the next slot.
//!
//! Lane columns: S state, FF left half of the slot input, J rest of the leaf index,
//! E input is real, R decomposition of the 16-bit amount limbs. Shared: asset A and running sum T.
use crate::field::{inv, mul, pow, Ext, GEN, P, W};
use crate::generated::PERIODIC;
use crate::params::LOG_N;
use crate::poseidon2::{external_ext, internal_ext};

pub const N: usize = 1 << LOG_N;
pub const DEPTH: usize = 24;

pub const S: usize = 0;
pub const FF: usize = 16;
pub const J: usize = 24;
pub const E: usize = 25;
pub const R: usize = 26;
pub const LANE: usize = 30;
pub const A: usize = 2 * LANE;
pub const T: usize = A + 1;
pub const WIDTH: usize = T + 4;

pub const LANE_CONSTRAINTS: usize = 117;
pub const NUM_CONSTRAINTS: usize = 2 * LANE_CONSTRAINTS + 10;
pub const CHUNKS: usize = 8;

pub const PUB_NF: usize = 0;
pub const PUB_ROOT: usize = 16;
pub const PUB_CM: usize = 24;
pub const PUB_ASSET: usize = 40;
pub const PUB_TOTAL: usize = 41;
/// Constraints do not read the context, Fiat-Shamir binds it.
pub const PUB_CONTEXT: usize = 45;
pub const NUM_PUBLIC: usize = 61;

pub const DOM_NF: u32 = 0x5a51_0001;
pub const DOM_OWNER: u32 = 0x5a51_0002;
pub const DOM_NOTE: u32 = 0x5a51_0003;
/// Position of the amount limb in the right half of VAL.
pub const VAL_LIMB: usize = 8 + 1;
pub const VAL_DOM: usize = 8 + 5;
/// Offset of the balance carries: a carry lies in [-4, 3].
pub const CARRY: u32 = 4;

pub const ROW_NF: usize = 31;
pub const ROW_OWNER: usize = 63;
pub const ROW_PARTIAL: usize = 95;
pub const ROW_ROOT: usize = (4 + DEPTH) * 32 - 1;
pub const ROW_BALANCE: usize = ROW_ROOT + 1 + 29;
pub const ROW_CM: usize = ROW_ROOT + 32;

// Periodic columns. The NUM_SHORT leading ones have period 32, we store coefficients for them.
pub const PC_RC: usize = 0;
pub const PC_INIT: usize = 16;
pub const PC_FULL: usize = 17;
pub const PC_PART: usize = 18;
pub const PC_IDLE: usize = 19;
pub const PC_LINK_ALL: usize = 20;
/// 0 in the last row of every 16-row window.
pub const PC_MORE: usize = 21;
pub const NUM_SHORT: usize = 22;
// The rest are built from the Lagrange polynomials of single rows.
pub const PC_NF: usize = 22;
pub const PC_CHAIN: usize = 23;
pub const PC_VAL: usize = 24;
pub const PC_VAL_IN: usize = 25;
pub const PC_ROOT: usize = 26;
pub const PC_BALANCE: usize = 27;
pub const PC_CM: usize = 28;
pub const PC_LINK: usize = 29;
pub const PC_HOLD_J: usize = 30;
pub const PC_HOLD_T: usize = 31;
pub const NUM_PERIODIC: usize = 32;

/// Rows whose Lagrange polynomials the verifier needs.
pub const ROWS: [usize; 8] = [0, ROW_NF, ROW_OWNER, ROW_PARTIAL, ROW_ROOT, ROW_BALANCE, ROW_CM, N - 1];
pub const ROW_POINTS: [u64; 8] = {
    let mut p = [0; 8];
    let mut i = 0;
    while i < 8 {
        p[i] = pow(W[LOG_N], ROWS[i] as u64);
        i += 1;
    }
    p
};
const N_INV: u64 = inv(N as u64);

/// Selector values at point z.
struct Sel<X> {
    pc: [X; NUM_SHORT],
    first: X,
    nf: X,
    partial: X,
    chain: X,
    root: X,
    val: X,
    balance: X,
    cm: X,
    link: X,
    hold: X,
    hold_j: X,
    hold_t: X,
}
#[inline(never)]
fn selectors<X: Ext>(z: &X, zn: &X, iv: &[X]) -> Sel<X> {
    // Powers of y = z^(N/32) and values of the short columns.
    let y = z.pow2k(LOG_N - 5);
    let mut yp = [X::one(); 32];
    for i in 1..32 {
        yp[i] = yp[i - 1].mul(&y);
    }
    let mut pc = [X::zero(); NUM_SHORT];
    for (c, v) in pc.iter_mut().enumerate() {
        *v = X::dot(&yp, &PERIODIC[c]).unwrap_or_default();
    }
    let van = zn.sub_base(1);
    let l: [X; 8] = core::array::from_fn(|i| van.mul(&iv[i]).scale(if i == 0 { 1 } else { mul(ROW_POINTS[i], N_INV) }));
    let [first, nf, owner, partial, root, balance, cm, last] = l;
    let chain = owner.add(&partial);
    let hold = X::one().sub(&pc[PC_LINK_ALL]);
    let hold_j = hold.add(&nf).add(&chain);
    Sel {
        first,
        nf,
        partial,
        chain,
        root,
        val: partial.add(&root),
        balance,
        cm,
        link: X::one().sub(&hold_j).sub(&root).sub(&last),
        hold,
        hold_j,
        hold_t: X::one().sub(&partial).sub(&last),
        pc,
    }
}

/// Horner over alpha. A group with a shared selector: `acc * a^n + sel * (c0 a^(n-1) + ... + c(n-1))`.
struct Acc<'a, X> {
    v: X,
    alpha: &'a X,
    a4: X,
    a8: X,
}
impl<X: Ext> Acc<'_, X> {
    #[inline(always)]
    fn one(&mut self, c: X) {
        self.v = self.v.mul_add(self.alpha, &c);
    }
    #[inline(always)]
    fn horner<const M: usize>(&self, f: impl Fn(usize) -> X) -> X {
        let mut t = f(0);
        for i in 1..M {
            t = t.mul_add(self.alpha, &f(i));
        }
        t
    }
    #[inline(always)]
    fn g8(&mut self, sel: &X, f: impl Fn(usize) -> X) {
        let t = self.horner::<8>(f).mul(sel);
        self.v = self.v.mul_add(&self.a8, &t);
    }
    #[inline(always)]
    fn g4(&mut self, sel: &X, f: impl Fn(usize) -> X) {
        let t = self.horner::<4>(f).mul(sel);
        self.v = self.v.mul_add(&self.a4, &t);
    }
}

/// Poseidon2 rounds: S-box and linear layer (all layers are linear, so the layer is applied once).
#[inline(never)]
fn rounds<X: Ext>(a: &mut Acc<X>, s: &Sel<X>, c: &[X], n: &[X]) {
    let pc = &s.pc;
    let x: [X; 16] = core::array::from_fn(|i| {
        let t = c[S + i].add(&pc[PC_RC + i]);
        t.mul(&t).mul(&t)
    });
    let mut ext: [X; 16] = core::array::from_fn(|i| x[i].mul(&pc[PC_FULL]).add(&c[S + i].mul(&pc[PC_INIT])));
    external_ext(&mut ext);
    let mut int: [X; 16] = core::array::from_fn(|i| if i == 0 { x[0] } else { c[S + i] });
    internal_ext(&mut int);
    // hold * next - part * int - idle * cur - ext: selectors are factored out.
    let t = a.horner::<16>(|i| n[S + i]).mul(&s.hold);
    let t = t.sub(&a.horner::<16>(|i| int[i]).mul(&pc[PC_PART]));
    let t = t.sub(&a.horner::<16>(|i| c[S + i]).mul(&pc[PC_IDLE]));
    let t = t.sub(&a.horner::<16>(|i| ext[i]));
    a.v = a.v.mul_add(&a.a8.mul(&a.a8), &t);
}

/// Slots and links of one lane. `asset`: the asset in the next row.
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn links<X: Ext>(a: &mut Acc<X>, s: &Sel<X>, c: &[X], n: &[X], asset: &X, nf: &[u32], root: &[u32], cm: &[u32]) {
    // 2. The left half of the input is held for the whole slot and equals the input in row 0.
    a.g8(&s.hold, |i| n[FF + i].sub(&c[FF + i]));
    a.g8(&s.pc[PC_INIT], |i| c[FF + i].sub(&c[S + i]));
    // 3. Leaf index: J is held, at tree levels it gives away its lowest bit.
    a.one(s.hold_j.mul(&n[J].sub(&c[J])));
    let bit = c[J].sub(&n[J]).sub(&n[J]);
    a.one(s.link.mul(&bit.mul(&bit).sub(&bit)));
    // 4. Tree level: the slot output is the left or the right input of the next one.
    let d: [X; 8] = core::array::from_fn(|i| c[S + i].add(&c[FF + i]));
    a.g8(&s.link, |i| {
        let l = n[S + i];
        l.sub(&d[i]).add(&bit.mul(&n[S + 8 + i].sub(&l)))
    });
    // 5. Slot 0: nullifier domain and leaf index.
    a.g8(&s.first, |i| match i {
        0 => c[S + 8].sub_base(DOM_NF as u64),
        1 => c[S + 9].sub(&c[J]),
        _ => c[S + 8 + i],
    });
    // 6. End of slot 0: the nullifier is public, sk moves to slot 1, owner domain.
    a.g8(&s.nf, |i| d[i].sub_base(nf[i] as u64));
    a.g8(&s.nf, |i| n[S + i].sub(&c[FF + i]));
    a.g8(&s.nf, |i| if i == 0 { n[S + 8].sub_base(DOM_OWNER as u64) } else { n[S + 8 + i] });
    // 7. owner and partial move on as the left input.
    a.g8(&s.chain, |i| n[S + i].sub(&d[i]));
    // 8. VAL in slots 3 and 28: asset, domain, zeros, amount limbs in the R columns.
    a.g4(&s.val, |i| match i {
        0 => n[S + 8].sub(asset),
        1 => n[S + VAL_DOM].sub_base(DOM_NOTE as u64),
        _ => n[S + VAL_DOM + i - 1],
    });
    a.g4(&s.val, |i| n[R + i].sub(&n[S + VAL_LIMB + i]));
    // 9. Dummy input: amount 0.
    let off = s.partial.mul(&X::one().sub(&c[E]));
    a.g4(&off, |i| n[S + VAL_LIMB + i]);
    a.one(n[E].sub(&c[E]));
    a.one(c[E].mul(&c[E]).sub(&c[E]));
    // 10. A real input lies under the public root, the leaf index is used up.
    a.g8(&s.root.mul(&c[E]), |i| d[i].sub_base(root[i] as u64));
    a.one(s.root.mul(&c[J]));
    // 11. Output.
    a.g8(&s.cm, |i| d[i].sub_base(cm[i] as u64));
    // 12. R: every row gives away one bit, at the end of the window the rest is the bit itself.
    for i in 0..4 {
        let b = c[R + i].sub(&n[R + i].add(&n[R + i]).mul(&s.pc[PC_MORE]));
        a.one(b.mul(&b).sub(&b));
    }
}

/// Folding of all constraints at point z (Horner over alpha, same order as in `zqash-prover::air`).
/// `iv[i] = 1 / (z - ROW_POINTS[i])`.
#[inline(never)]
pub fn folded<X: Ext>(cur: &[X], nxt: &[X], publics: &[u32; NUM_PUBLIC], z: &X, zn: &X, alpha: &X, iv: &[X]) -> X {
    let s = selectors(z, zn, iv);
    let a4 = alpha.pow2k(2);
    let mut a = Acc { v: X::zero(), alpha, a4, a8: a4.mul(&a4) };
    for k in 0..2 {
        let (c, n) = (&cur[k * LANE..(k + 1) * LANE], &nxt[k * LANE..(k + 1) * LANE]);
        rounds(&mut a, &s, c, n);
        links(&mut a, &s, c, n, &nxt[A], &publics[PUB_NF + 8 * k..], &publics[PUB_ROOT..], &publics[PUB_CM + 8 * k..]);
    }
    // 13. The asset is the same in all rows and equals the public one when that is not 0.
    a.one(nxt[A].sub(&cur[A]));
    let pa = publics[PUB_ASSET] as u64;
    a.one(cur[A].sub_base(pa).scale(pa));
    // 14. T: sum of the input limbs, then minus the output limbs.
    for i in 0..4 {
        let v = nxt[S + VAL_LIMB + i].add(&nxt[LANE + S + VAL_LIMB + i]);
        a.one(nxt[T + i].sub(&cur[T + i]).mul(&s.hold_t).add(&v.mul(&s.root)).add(&nxt[T + i].sub(&v).mul(&s.partial)));
    }
    // 15. Balance over the integers: T_i - total_i + c_i = 2^16 c_{i+1}, c_0 = c_4 = 0.
    a.g4(&s.balance, |i| {
        let mut t = cur[T + i].sub_base(publics[PUB_TOTAL + i] as u64);
        if i > 0 {
            t = t.add(&cur[R + i]).sub_base(CARRY as u64);
        }
        if i < 3 {
            t = t.sub(&cur[R + i + 1].sub_base(CARRY as u64).scale(1 << 16));
        }
        t
    });
    a.v
}

/// Multipliers that assemble the quotient from 8 chunks: prod_{j != i} 1 / (w8^(i-j) - 1).
pub const CHUNK_C: [u64; CHUNKS] = chunk_c();
pub const CHUNK_SHIFT_INV: u64 = inv(pow(GEN, N as u64));
const fn chunk_c() -> [u64; CHUNKS] {
    let mut out = [0; CHUNKS];
    let mut i = 0;
    while i < CHUNKS {
        let mut p = 1;
        let mut j = 0;
        while j < CHUNKS {
            if i != j {
                p = p * (pow(W[3], ((CHUNKS + i - j) % CHUNKS) as u64) + P - 1) % P;
            }
            j += 1;
        }
        out[i] = inv(p);
        i += 1;
    }
    out
}

/// quotient(z) from the chunk values (8 chunks of D base polynomials, step `stride`).
pub fn quotient<X: Ext>(chunks: &[X], stride: usize, zn: &X) -> X {
    let t = zn.scale(CHUNK_SHIFT_INV);
    let v: [X; CHUNKS] = core::array::from_fn(|j| t.scale(pow(W[3], ((CHUNKS - j) % CHUNKS) as u64)).sub_base(1));
    // Products of all v except one: left and right.
    let mut left = [X::one(); CHUNKS];
    for i in 1..CHUNKS {
        left[i] = left[i - 1].mul(&v[i - 1]);
    }
    let mut x = X::zero();
    x.limbs_mut()[1] = 1;
    let mut q = X::zero();
    let mut right = X::one();
    for i in (0..CHUNKS).rev() {
        let mut e = X::zero();
        for k in chunks[i * stride..i * stride + X::D].iter().rev() {
            e = e.mul_add(&x, k);
        }
        q = left[i].mul(&right).scale(CHUNK_C[i]).mul_add(&e, &q);
        right = right.mul(&v[i]);
    }
    q
}
