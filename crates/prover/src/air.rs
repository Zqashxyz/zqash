//! The same circuit as in `zqash_core::air`, but for the Plonky3 prover, plus trace generation.
use std::borrow::Cow;

use p3_air::{Air, AirBuilder, BaseAir, WindowAccess};
use p3_field::{PrimeCharacteristicRing, PrimeField32};
use p3_koala_bear::{GenericPoseidon2LinearLayersKoalaBear, KoalaBear};
use p3_koala_bear::{KOALABEAR_POSEIDON2_RC_16_EXTERNAL_FINAL as RF, KOALABEAR_POSEIDON2_RC_16_EXTERNAL_INITIAL as RI, KOALABEAR_POSEIDON2_RC_16_INTERNAL as RP};
use p3_matrix::dense::RowMajorMatrix;
use p3_poseidon2::GenericPoseidon2LinearLayers;
use zqash_core::air::*;
use zqash_core::note::{self, Digest};

pub type F = KoalaBear;
type Lin = GenericPoseidon2LinearLayersKoalaBear;

#[derive(Clone)]
pub struct TransactAir {
    periodic: Vec<Vec<F>>,
    /// For tests only: the constraint with this number is off.
    pub skip: Option<usize>,
}
impl Default for TransactAir {
    fn default() -> Self {
        Self { periodic: periodic(), skip: None }
    }
}

/// Values of the periodic columns by row.
pub fn periodic() -> Vec<Vec<F>> {
    let mut p = vec![vec![F::ZERO; 32]; NUM_SHORT];
    for r in 0..4 {
        for i in 0..16 {
            p[PC_RC + i][1 + r] = RI[r][i];
            p[PC_RC + i][25 + r] = RF[r][i];
        }
        p[PC_FULL][1 + r] = F::ONE;
        p[PC_FULL][25 + r] = F::ONE;
    }
    for r in 0..20 {
        p[PC_RC][5 + r] = RP[r];
        p[PC_PART][5 + r] = F::ONE;
    }
    p[PC_INIT][0] = F::ONE;
    p[PC_IDLE][29] = F::ONE;
    p[PC_IDLE][30] = F::ONE;
    p[PC_LINK_ALL][31] = F::ONE;
    p[PC_MORE] = (0..32).map(|r| F::from_bool(r % 16 != 15)).collect();
    let only = |rows: &[usize]| -> Vec<F> { (0..N).map(|r| F::from_bool(rows.contains(&r))).collect() };
    let except = |rows: &[usize]| -> Vec<F> { (0..N).map(|r| F::from_bool(!rows.contains(&r))).collect() };
    let ends: Vec<usize> = (0..32).map(|k| k * 32 + 31).collect();
    let special = [ROW_NF, ROW_OWNER, ROW_PARTIAL, ROW_ROOT, N - 1];
    let link: Vec<usize> = ends.iter().copied().filter(|r| !special.contains(r)).collect();
    let free_j: Vec<usize> = ends.iter().copied().filter(|r| ![ROW_NF, ROW_OWNER, ROW_PARTIAL].contains(r)).collect();
    p.push(only(&[ROW_NF]));
    p.push(only(&[ROW_OWNER, ROW_PARTIAL]));
    p.push(only(&[ROW_PARTIAL, ROW_ROOT]));
    p.push(only(&[ROW_PARTIAL]));
    p.push(only(&[ROW_ROOT]));
    p.push(only(&[ROW_BALANCE]));
    p.push(only(&[ROW_CM]));
    p.push(only(&link));
    p.push(except(&free_j));
    p.push(except(&[ROW_PARTIAL, N - 1]));
    assert_eq!(p.len(), NUM_PERIODIC);
    p
}

impl BaseAir<F> for TransactAir {
    fn width(&self) -> usize {
        WIDTH
    }
    fn num_public_values(&self) -> usize {
        NUM_PUBLIC
    }
    fn num_periodic_columns(&self) -> usize {
        NUM_PERIODIC
    }
    fn periodic_columns(&self) -> Cow<'_, [Vec<F>]> {
        Cow::Borrowed(&self.periodic)
    }
}

impl<AB: AirBuilder<F = F>> Air<AB> for TransactAir {
    fn eval(&self, b: &mut AB) {
        let main = b.main();
        let cur: Vec<AB::Expr> = main.current_slice().iter().map(|&v| v.into()).collect();
        let nxt: Vec<AB::Expr> = main.next_slice().iter().map(|&v| v.into()).collect();
        let pc: Vec<AB::Expr> = b.periodic_values().iter().map(|&v| v.into()).collect();
        let pv: Vec<AB::Expr> = b.public_values().iter().map(|&v| v.into()).collect();
        let first = b.is_first_row();
        let k = |v: u32| AB::Expr::from(F::from_u32(v));
        let one = || AB::Expr::ONE;
        let mut out: Vec<AB::Expr> = Vec::with_capacity(NUM_CONSTRAINTS);
        for lane in 0..2 {
            let c = |i: usize| cur[lane * LANE + i].clone();
            let n = |i: usize| nxt[lane * LANE + i].clone();
            let p = |i: usize| pc[i].clone();
            let d = |i: usize| c(S + i) + c(FF + i);
            // 1. Rounds.
            let x: [AB::Expr; 16] = core::array::from_fn(|i| (c(S + i) + p(PC_RC + i)).cube());
            let mut ext: [AB::Expr; 16] = core::array::from_fn(|i| x[i].clone() * p(PC_FULL) + c(S + i) * p(PC_INIT));
            <Lin as GenericPoseidon2LinearLayers<16>>::external_linear_layer(&mut ext);
            let mut int: [AB::Expr; 16] = core::array::from_fn(|i| if i == 0 { x[0].clone() } else { c(S + i) });
            <Lin as GenericPoseidon2LinearLayers<16>>::internal_linear_layer(&mut int);
            let hold = one() - p(PC_LINK_ALL);
            for i in 0..16 {
                out.push(n(S + i) * hold.clone() - (ext[i].clone() + int[i].clone() * p(PC_PART) + c(S + i) * p(PC_IDLE)));
            }
            // 2. Left half of the input.
            (0..8).for_each(|i| out.push(hold.clone() * (n(FF + i) - c(FF + i))));
            (0..8).for_each(|i| out.push(p(PC_INIT) * (c(FF + i) - c(S + i))));
            // 3. Leaf index.
            out.push(p(PC_HOLD_J) * (n(J) - c(J)));
            let bit = c(J) - n(J).double();
            out.push(p(PC_LINK) * (bit.clone() * bit.clone() - bit.clone()));
            // 4. Tree level.
            (0..8).for_each(|i| out.push(p(PC_LINK) * (n(S + i) - d(i) + bit.clone() * (n(S + 8 + i) - n(S + i)))));
            // 5. Slot 0.
            for i in 0..8 {
                let want = match i {
                    0 => k(DOM_NF),
                    1 => c(J),
                    _ => k(0),
                };
                out.push(first.clone() * (c(S + 8 + i) - want));
            }
            // 6. nullifier, sk, owner domain.
            (0..8).for_each(|i| out.push(p(PC_NF) * (d(i) - pv[PUB_NF + 8 * lane + i].clone())));
            (0..8).for_each(|i| out.push(p(PC_NF) * (n(S + i) - c(FF + i))));
            (0..8).for_each(|i| out.push(p(PC_NF) * (n(S + 8 + i) - k(if i == 0 { DOM_OWNER } else { 0 }))));
            // 7. owner and partial.
            (0..8).for_each(|i| out.push(p(PC_CHAIN) * (n(S + i) - d(i))));
            // 8. VAL.
            out.push(p(PC_VAL) * (n(S + 8) - nxt[A].clone()));
            (0..3).for_each(|i| out.push(p(PC_VAL) * (n(S + VAL_DOM + i) - k(if i == 0 { DOM_NOTE } else { 0 }))));
            (0..4).for_each(|i| out.push(p(PC_VAL) * (n(R + i) - n(S + VAL_LIMB + i))));
            // 9. Dummy input.
            (0..4).for_each(|i| out.push(p(PC_VAL_IN) * (one() - c(E)) * n(S + VAL_LIMB + i)));
            out.push(n(E) - c(E));
            out.push(c(E) * c(E) - c(E));
            // 10. Root.
            (0..8).for_each(|i| out.push(p(PC_ROOT) * c(E) * (d(i) - pv[PUB_ROOT + i].clone())));
            out.push(p(PC_ROOT) * c(J));
            // 11. Output.
            (0..8).for_each(|i| out.push(p(PC_CM) * (d(i) - pv[PUB_CM + 8 * lane + i].clone())));
            // 12. Bits.
            for i in 0..4 {
                let b = c(R + i) - n(R + i).double() * p(PC_MORE);
                out.push(b.clone() * b.clone() - b);
            }
            assert_eq!(out.len(), (lane + 1) * LANE_CONSTRAINTS);
        }
        // 13. Asset.
        out.push(nxt[A].clone() - cur[A].clone());
        out.push(pv[PUB_ASSET].clone() * (cur[A].clone() - pv[PUB_ASSET].clone()));
        // 14. Running sum.
        for i in 0..4 {
            let v = nxt[S + VAL_LIMB + i].clone() + nxt[LANE + S + VAL_LIMB + i].clone();
            out.push(
                pc[PC_HOLD_T].clone() * (nxt[T + i].clone() - cur[T + i].clone())
                    + pc[PC_ROOT].clone() * v.clone()
                    + pc[PC_VAL_IN].clone() * (nxt[T + i].clone() - v),
            );
        }
        // 15. Balance.
        for i in 0..4 {
            let carry = |j: usize| if j == 0 || j == 4 { k(0) } else { cur[R + j].clone() - k(CARRY) };
            out.push(pc[PC_BALANCE].clone() * (cur[T + i].clone() - pv[PUB_TOTAL + i].clone() + carry(i) - carry(i + 1) * k(1 << 16)));
        }
        assert_eq!(out.len(), NUM_CONSTRAINTS);
        for (i, c) in out.into_iter().enumerate() {
            b.assert_zero(if self.skip == Some(i) { AB::Expr::ZERO } else { c });
        }
    }
}

/// Input: note, leaf index, siblings on the path to the root. Amount 0 makes the input a dummy.
#[derive(Clone, Debug)]
pub struct Input {
    pub sk: Digest,
    pub rho: Digest,
    pub amount: u64,
    pub index: u32,
    pub path: [Digest; DEPTH],
}
impl Input {
    /// Dummy input. `sk` and `rho` must be new random values.
    pub fn dummy(sk: Digest, rho: Digest) -> Self {
        Self { sk, rho, amount: 0, index: 0, path: [[0; 8]; DEPTH] }
    }
    pub fn nullifier(&self) -> Digest {
        note::nullifier(&self.sk, self.index)
    }
}
#[derive(Clone, Copy, Debug)]
pub struct Output {
    pub partial: Digest,
    pub amount: u64,
}
#[derive(Clone, Debug)]
pub struct Witness {
    pub asset: u8,
    pub inputs: [Input; 2],
    pub outputs: [Output; 2],
}

/// Private cells of the trace. Normally derived from the witness, tests put in their own.
#[derive(Clone, Debug)]
pub struct Cells {
    /// [lane] sk in slot 0 and in slot 1.
    pub sk: [[Digest; 2]; 2],
    pub rho: [Digest; 2],
    /// Right halves of VAL: [lane][input, output].
    pub val: [[Digest; 2]; 2],
    pub partial_out: [Digest; 2],
    pub index: [u32; 2],
    pub path: [[Digest; DEPTH]; 2],
    pub enabled: [bool; 2],
    pub asset: u32,
    /// Public amount by limb: needed only for the carries.
    pub total: [u32; 4],
}
impl Cells {
    pub fn new(w: &Witness, total: u64) -> Self {
        let i = |f: &dyn Fn(usize) -> Digest| [f(0), f(1)];
        Self {
            sk: [[w.inputs[0].sk; 2], [w.inputs[1].sk; 2]],
            rho: i(&|k| w.inputs[k].rho),
            val: [0, 1].map(|k| [note::val(w.asset, w.inputs[k].amount), note::val(w.asset, w.outputs[k].amount)]),
            partial_out: i(&|k| w.outputs[k].partial),
            index: [0, 1].map(|k| w.inputs[k].index),
            path: [0, 1].map(|k| w.inputs[k].path),
            enabled: [0, 1].map(|k| w.inputs[k].amount != 0),
            asset: w.asset as u32,
            total: note::limbs(total),
        }
    }
}

/// Trace from cells. Checks nothing: wrong cells give a wrong trace.
pub fn trace(w: &Cells) -> RowMajorMatrix<F> {
    let f = |a: &Digest| -> [F; 8] { a.map(F::from_u32) };
    let mut v = F::zero_vec(N * WIDTH);
    let zero = [0u32; 8];
    for lane in 0..2 {
        let mut prev = [F::ZERO; 8];
        for slot in 0..32usize {
            let lvl = slot.wrapping_sub(4);
            let mut j = w.index[lane];
            let (l, r) = match slot {
                0 => (f(&w.sk[lane][0]), f(&[DOM_NF, w.index[lane], 0, 0, 0, 0, 0, 0])),
                1 => (f(&w.sk[lane][1]), f(&[DOM_OWNER, 0, 0, 0, 0, 0, 0, 0])),
                2 => (prev, f(&w.rho[lane])),
                3 => (prev, f(&w.val[lane][0])),
                _ if lvl < DEPTH => {
                    j = w.index[lane].checked_shr(lvl as u32 + 1).unwrap_or(0);
                    let sib = f(&w.path[lane][lvl]);
                    if (w.index[lane] >> lvl) & 1 == 1 { (sib, prev) } else { (prev, sib) }
                }
                28 => (f(&w.partial_out[lane]), f(&w.val[lane][1])),
                _ => (prev, f(&zero)),
            };
            if slot >= 28 {
                j = 0;
            }
            let val = match slot {
                3 => Some(&w.val[lane][0]),
                28 => Some(&w.val[lane][1]),
                _ => None,
            };
            let mut s: [F; 16] = core::array::from_fn(|i| if i < 8 { l[i] } else { r[i - 8] });
            for row in 0..32 {
                let o = &mut v[(slot * 32 + row) * WIDTH + lane * LANE..][..LANE];
                o[S..S + 16].copy_from_slice(&s);
                o[FF..FF + 8].copy_from_slice(&l);
                o[J] = F::from_u32(j);
                o[E] = F::from_bool(w.enabled[lane]);
                if let (Some(x), true) = (val, row < 16) {
                    (0..4).for_each(|i| o[R + i] = F::from_u32(x[1 + i] >> row));
                }
                let rc: [F; 16] = match row {
                    1..=4 => RI[row - 1],
                    25..=28 => RF[row - 25],
                    5..=24 => core::array::from_fn(|i| if i == 0 { RP[row - 5] } else { F::ZERO }),
                    _ => [F::ZERO; 16],
                };
                let x: [F; 16] = core::array::from_fn(|i| (s[i] + rc[i]).cube());
                match row {
                    0 => <Lin as GenericPoseidon2LinearLayers<16>>::external_linear_layer(&mut s),
                    1..=4 | 25..=28 => {
                        s = x;
                        <Lin as GenericPoseidon2LinearLayers<16>>::external_linear_layer(&mut s)
                    }
                    5..=24 => {
                        s[0] = x[0];
                        <Lin as GenericPoseidon2LinearLayers<16>>::internal_linear_layer(&mut s)
                    }
                    _ => {}
                }
            }
            prev = core::array::from_fn(|i| s[i] + l[i]);
        }
    }
    // Shared columns.
    // The representative closest to zero: this also shows limbs like -1 that tests put in.
    let limb = |k: usize, io: usize, i: usize| {
        let x = w.val[k][io][1 + i] as i64;
        if x > F::ORDER_U32 as i64 / 2 { x - F::ORDER_U32 as i64 } else { x }
    };
    let ins: [i64; 4] = core::array::from_fn(|i| limb(0, 0, i) + limb(1, 0, i));
    let rest: [i64; 4] = core::array::from_fn(|i| ins[i] - limb(0, 1, i) - limb(1, 1, i));
    for r in 0..N {
        let o = &mut v[r * WIDTH..][..WIDTH];
        o[A] = F::from_u32(w.asset);
        for i in 0..4 {
            o[T + i] = F::from_i64(if r > ROW_ROOT { rest[i] } else if r > ROW_PARTIAL { ins[i] } else { 0 });
        }
    }
    let mut c = 0i64;
    for i in 0..3 {
        c = (rest[i] - w.total[i] as i64 + c).div_euclid(1 << 16);
        let u = (c + CARRY as i64).clamp(0, 7) as u32;
        // The balance row is 3 bits before the end of the window: the value in it is less than 8.
        (0..16).for_each(|k| v[(ROW_BALANCE - 13 + k) * WIDTH + R + i + 1] = F::from_u32((u << 13) >> k));
    }
    RowMajorMatrix::new(v, WIDTH)
}

pub fn canon(v: &[F]) -> Vec<u32> {
    v.iter().map(|x| x.as_canonical_u32()).collect()
}
