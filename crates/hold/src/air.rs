//! Circuit "hold": up to 4 notes of one coin lie in the pool tree, none of them is spent, together they are at least `least`.
//! It spends nothing and does not show the nullifiers. 2048 rows, 4 equal lanes, one note each.
//!
//! A lane is 64 slots of 32 rows, one slot = one Poseidon2 compression, rounds as in `zqash_core::air`:
//!   0       nf      = C(sk, [DOM_NF, index])                    stays private
//!   1       tag     = C(sk, [DOM_HOLD, index, purpose, period]) public: the same note gives one tag per period
//!   2       owner   = C(sk, DOM_OWNER)
//!   3       partial = C(owner, rho)
//!   4       cm      = C(partial, VAL)
//!   5..29   24 levels of the pool tree
//!   29..60  31 levels of the tree of spent notes, from an EMPTY leaf at the place nf[0]
//!   60..64  free
//!
//! The tree of spent notes: the place of a spent note is the 31 bits of nf[0]. A field element below 2^31 - P has a second
//! 31-bit form, nf[0] + P, so the tree marks both places (`places`). Without that a spent note would have a way out.
use std::borrow::Cow;

use p3_air::{Air, AirBuilder, BaseAir, WindowAccess};
use p3_field::PrimeCharacteristicRing;
use p3_koala_bear::GenericPoseidon2LinearLayersKoalaBear;
use p3_koala_bear::{KOALABEAR_POSEIDON2_RC_16_EXTERNAL_FINAL as RF, KOALABEAR_POSEIDON2_RC_16_EXTERNAL_INITIAL as RI, KOALABEAR_POSEIDON2_RC_16_INTERNAL as RP};
use p3_matrix::dense::RowMajorMatrix;
use p3_poseidon2::GenericPoseidon2LinearLayers;
use zqash_core::air::{DEPTH, DOM_NF, DOM_NOTE, DOM_OWNER, VAL_DOM, VAL_LIMB};
use zqash_core::field::P;
use zqash_core::note::{self, Digest};
use zqash_core::poseidon2::compress;
use zqash_prover::air::F;

type Lin = GenericPoseidon2LinearLayersKoalaBear;

pub const LOG_N: usize = 11;
pub const N: usize = 1 << LOG_N;
pub const NOTES: usize = 4;
/// Levels of the tree of spent notes.
pub const SPENT_DEPTH: usize = 31;
pub const DOM_HOLD: u32 = 0x5a51_0004;

// Lane: state, left half of the slot input, rest of the index, input is real, 16-bit limbs, nf[0].
pub const S: usize = 0;
pub const FF: usize = 16;
pub const J: usize = 24;
pub const E: usize = 25;
pub const R: usize = 26;
pub const X: usize = 30;
pub const LANE: usize = 31;
// Shared: sum of the notes by limb, what is above the threshold by limb.
pub const T: usize = NOTES * LANE;
pub const U: usize = T + 4;
pub const WIDTH: usize = U + 4;

pub const PUB_ROOT: usize = 0;
pub const PUB_SPENT: usize = 8;
pub const PUB_ASSET: usize = 16;
pub const PUB_PURPOSE: usize = 17;
pub const PUB_PERIOD: usize = 18;
pub const PUB_LEAST: usize = 19;
pub const PUB_TAG: usize = 23;
/// Constraints do not read the context, Fiat-Shamir binds it.
pub const PUB_CONTEXT: usize = PUB_TAG + 8 * NOTES;
pub const NUM_PUBLIC: usize = PUB_CONTEXT + 16;

/// Carries of the sum lie in [-2, 5].
const CARRY: u32 = 2;
/// The last row of a slot.
pub const fn end(slot: usize) -> usize {
    slot * 32 + 31
}
const SLOT_CM: usize = 4;
const SLOT_ROOT: usize = SLOT_CM + DEPTH;
const SLOT_SPENT: usize = SLOT_ROOT + SPENT_DEPTH;
pub const ROW_NF: usize = end(0);
pub const ROW_TAG: usize = end(1);
pub const ROW_VAL: usize = end(3);
pub const ROW_ROOT: usize = end(SLOT_ROOT);
pub const ROW_SPENT: usize = end(SLOT_SPENT);
/// The second 16-row window of the slot with `cm`: the limbs of `U` in lane 0, three carries in lane 1.
pub const ROW_OVER: usize = SLOT_CM * 32 + 16;
/// 3 bits before the end of that window: the value here is below 8.
pub const ROW_BALANCE: usize = ROW_OVER + 13;

// Periodic columns.
const PC_RC: usize = 0;
const PC_INIT: usize = 16;
const PC_FULL: usize = 17;
const PC_PART: usize = 18;
const PC_IDLE: usize = 19;
const PC_HOLD: usize = 20;
const PC_MORE: usize = 21;
const PC_NF: usize = 22;
const PC_TAG: usize = 23;
const PC_CHAIN: usize = 24;
const PC_VAL: usize = 25;
const PC_LINK: usize = 26;
const PC_ROOT: usize = 27;
const PC_SPENT: usize = 28;
const PC_HOLD_J: usize = 29;
const PC_OVER: usize = 30;
const PC_BALANCE: usize = 31;
const NUM_PERIODIC: usize = 32;

/// Constraints of a lane in order, by name.
const LANE_GROUPS: [(&str, usize); 26] = [
    ("rounds", 16),
    ("left half is held", 8),
    ("left half = input", 8),
    ("index is held", 1),
    ("bit", 1),
    ("tree level", 8),
    ("first bit of spent", 1),
    ("empty leaf", 8),
    ("nf[0] is held", 1),
    ("nf[0] = nf", 1),
    ("nf domain", 8),
    ("sk of the tag", 8),
    ("tag domain", 8),
    ("tag is public", 8),
    ("sk of the owner", 8),
    ("owner domain", 8),
    ("chain", 8),
    ("asset and VAL domain", 4),
    ("R = amount limb", 4),
    ("dummy = 0", 4),
    ("E", 2),
    ("root", 8),
    ("index used up", 1),
    ("spent root", 8),
    ("place used up", 1),
    ("R bits", 4),
];
const SHARED_GROUPS: [(&str, usize); 5] = [("T is held", 4), ("U is held", 4), ("T = sum", 4), ("U is 16 bits", 4), ("balance", 4)];
const fn total(g: &[(&str, usize)]) -> usize {
    let (mut n, mut i) = (0, 0);
    while i < g.len() {
        n += g[i].1;
        i += 1;
    }
    n
}
pub const LANE_CONSTRAINTS: usize = total(&LANE_GROUPS);
pub const NUM_CONSTRAINTS: usize = NOTES * LANE_CONSTRAINTS + total(&SHARED_GROUPS);
/// Name of a constraint, for tests.
pub fn group(i: usize) -> &'static str {
    let lanes = NOTES * LANE_CONSTRAINTS;
    let (mut k, list): (usize, &[(&'static str, usize)]) = if i < lanes { (i % LANE_CONSTRAINTS, &LANE_GROUPS) } else { (i - lanes, &SHARED_GROUPS) };
    for &(n, len) in list {
        if k < len {
            return n;
        }
        k -= len;
    }
    unreachable!()
}

#[derive(Clone)]
pub struct HoldAir {
    periodic: Vec<Vec<F>>,
}
impl Default for HoldAir {
    fn default() -> Self {
        Self { periodic: periodic() }
    }
}
fn periodic() -> Vec<Vec<F>> {
    let mut p = vec![vec![F::ZERO; 32]; PC_NF];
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
    p[PC_HOLD] = (0..32).map(|r| F::from_bool(r != 31)).collect();
    p[PC_MORE] = (0..32).map(|r| F::from_bool(r % 16 != 15)).collect();
    let mut only = |f: &dyn Fn(usize) -> bool| p.push((0..N).map(|r| F::from_bool(f(r))).collect());
    only(&|r| r == ROW_NF);
    only(&|r| r == ROW_TAG);
    only(&|r| r == end(2) || r == ROW_VAL);
    only(&|r| r == ROW_VAL);
    // Links between tree levels: the next slot gets the digest of this one, and J gives away one bit.
    only(&|r| r % 32 == 31 && ((SLOT_CM..SLOT_ROOT).contains(&(r / 32)) || (SLOT_ROOT + 1..SLOT_SPENT).contains(&(r / 32))));
    only(&|r| r == ROW_ROOT);
    only(&|r| r == ROW_SPENT);
    only(&|r| r % 32 != 31 || r / 32 < SLOT_CM);
    only(&|r| r == ROW_OVER);
    only(&|r| r == ROW_BALANCE);
    assert_eq!(p.len(), NUM_PERIODIC);
    p
}

impl BaseAir<F> for HoldAir {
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

impl<AB: AirBuilder<F = F>> Air<AB> for HoldAir {
    fn eval(&self, b: &mut AB) {
        let main = b.main();
        let cur: Vec<AB::Expr> = main.current_slice().iter().map(|&v| v.into()).collect();
        let nxt: Vec<AB::Expr> = main.next_slice().iter().map(|&v| v.into()).collect();
        let pc: Vec<AB::Expr> = b.periodic_values().iter().map(|&v| v.into()).collect();
        let pv: Vec<AB::Expr> = b.public_values().iter().map(|&v| v.into()).collect();
        let first = b.is_first_row();
        let k = |v: u32| AB::Expr::from(F::from_u32(v));
        let one = || AB::Expr::ONE;
        let p = |i: usize| pc[i].clone();
        let mut out: Vec<AB::Expr> = Vec::with_capacity(NUM_CONSTRAINTS);
        for lane in 0..NOTES {
            let c = |i: usize| cur[lane * LANE + i].clone();
            let n = |i: usize| nxt[lane * LANE + i].clone();
            let d = |i: usize| c(S + i) + c(FF + i);
            // Rounds.
            let x: [AB::Expr; 16] = core::array::from_fn(|i| (c(S + i) + p(PC_RC + i)).cube());
            let mut ext: [AB::Expr; 16] = core::array::from_fn(|i| x[i].clone() * p(PC_FULL) + c(S + i) * p(PC_INIT));
            <Lin as GenericPoseidon2LinearLayers<16>>::external_linear_layer(&mut ext);
            let mut int: [AB::Expr; 16] = core::array::from_fn(|i| if i == 0 { x[0].clone() } else { c(S + i) });
            <Lin as GenericPoseidon2LinearLayers<16>>::internal_linear_layer(&mut int);
            for i in 0..16 {
                out.push(n(S + i) * p(PC_HOLD) - (ext[i].clone() + int[i].clone() * p(PC_PART) + c(S + i) * p(PC_IDLE)));
            }
            // The left half of the input is kept for the feed-forward.
            (0..8).for_each(|i| out.push(p(PC_HOLD) * (n(FF + i) - c(FF + i))));
            (0..8).for_each(|i| out.push(p(PC_INIT) * (c(FF + i) - c(S + i))));
            // Index: held through nf, tag, owner, partial and cm, then one bit per level.
            out.push(p(PC_HOLD_J) * (n(J) - c(J)));
            let bit = c(J) - n(J).double();
            out.push(p(PC_LINK) * (bit.clone() * bit.clone() - bit.clone()));
            (0..8).for_each(|i| out.push(p(PC_LINK) * (n(S + i) - d(i) + bit.clone() * (n(S + 8 + i) - n(S + i)))));
            // The second tree starts from an empty leaf at the place nf[0].
            let bit = c(X) - n(J).double();
            out.push(p(PC_ROOT) * (bit.clone() * bit.clone() - bit.clone()));
            (0..8).for_each(|i| out.push(p(PC_ROOT) * (n(S + i) + bit.clone() * (n(S + 8 + i) - n(S + i)))));
            out.push(n(X) - c(X));
            out.push(p(PC_NF) * (c(X) - d(0)));
            // Slot 0.
            for i in 0..8 {
                let want = match i {
                    0 => k(DOM_NF),
                    1 => c(J),
                    _ => k(0),
                };
                out.push(first.clone() * (c(S + 8 + i) - want));
            }
            // Slot 1: the same sk and index, purpose and period.
            (0..8).for_each(|i| out.push(p(PC_NF) * (n(S + i) - c(FF + i))));
            for i in 0..8 {
                let want = match i {
                    0 => k(DOM_HOLD),
                    1 => c(J),
                    2 => pv[PUB_PURPOSE].clone(),
                    3 => pv[PUB_PERIOD].clone(),
                    _ => k(0),
                };
                out.push(p(PC_NF) * (n(S + 8 + i) - want));
            }
            (0..8).for_each(|i| out.push(p(PC_TAG) * (d(i) - pv[PUB_TAG + 8 * lane + i].clone())));
            // Slot 2: the owner from the same sk. Slots 3 and 4: owner and partial go on as the left input.
            (0..8).for_each(|i| out.push(p(PC_TAG) * (n(S + i) - c(FF + i))));
            (0..8).for_each(|i| out.push(p(PC_TAG) * (n(S + 8 + i) - k(if i == 0 { DOM_OWNER } else { 0 }))));
            (0..8).for_each(|i| out.push(p(PC_CHAIN) * (n(S + i) - d(i))));
            // VAL: the public asset, the domain, amount limbs of 16 bits.
            out.push(p(PC_VAL) * (n(S + 8) - pv[PUB_ASSET].clone()));
            (0..3).for_each(|i| out.push(p(PC_VAL) * (n(S + VAL_DOM + i) - k(if i == 0 { DOM_NOTE } else { 0 }))));
            (0..4).for_each(|i| out.push(p(PC_VAL) * (n(R + i) - n(S + VAL_LIMB + i))));
            // A lane without a note adds nothing.
            (0..4).for_each(|i| out.push(p(PC_VAL) * (one() - c(E)) * n(S + VAL_LIMB + i)));
            out.push(n(E) - c(E));
            out.push(c(E) * c(E) - c(E));
            (0..8).for_each(|i| out.push(p(PC_ROOT) * c(E) * (d(i) - pv[PUB_ROOT + i].clone())));
            out.push(p(PC_ROOT) * c(J));
            (0..8).for_each(|i| out.push(p(PC_SPENT) * (d(i) - pv[PUB_SPENT + i].clone())));
            out.push(p(PC_SPENT) * c(J));
            // Every row of a window gives away one bit, at its end the rest is the bit itself.
            for i in 0..4 {
                let b = c(R + i) - n(R + i).double() * p(PC_MORE);
                out.push(b.clone() * b.clone() - b);
            }
            assert_eq!(out.len(), (lane + 1) * LANE_CONSTRAINTS);
        }
        (0..8).for_each(|i| out.push(nxt[T + i].clone() - cur[T + i].clone()));
        for i in 0..4 {
            let sum = (0..NOTES).map(|l| nxt[l * LANE + S + VAL_LIMB + i].clone()).fold(k(0), |a, x| a + x);
            out.push(p(PC_VAL) * (cur[T + i].clone() - sum));
        }
        (0..4).for_each(|i| out.push(p(PC_OVER) * (cur[U + i].clone() - cur[R + i].clone())));
        // Over the integers: sum of the notes = least + U. U is not negative, so the sum is at least `least`.
        for i in 0..4 {
            let carry = |j: usize| if j == 0 || j == 4 { k(0) } else { cur[LANE + R + j].clone() - k(CARRY) };
            out.push(p(PC_BALANCE) * (cur[T + i].clone() - cur[U + i].clone() - pv[PUB_LEAST + i].clone() + carry(i) - carry(i + 1) * k(1 << 16)));
        }
        assert_eq!(out.len(), NUM_CONSTRAINTS);
        out.into_iter().for_each(|c| b.assert_zero(c));
    }
}

/// A note and its paths in both trees. Amount 0 makes the lane empty: `sk` and `rho` must then be new random values,
/// and `spent` is still the path of its nf.
#[derive(Clone, Debug)]
pub struct Input {
    pub sk: Digest,
    pub rho: Digest,
    pub amount: u64,
    pub index: u32,
    pub path: [Digest; DEPTH],
    pub spent: [Digest; SPENT_DEPTH],
}
impl Input {
    pub fn nullifier(&self) -> Digest {
        note::nullifier(&self.sk, self.index)
    }
    pub fn tag(&self, purpose: u32, period: u32) -> Digest {
        compress(&self.sk, &[DOM_HOLD, self.index, purpose, period, 0, 0, 0, 0])
    }
}
#[derive(Clone, Debug)]
pub struct Witness {
    pub inputs: [Input; NOTES],
}
/// Places of a spent note in the tree of spent notes: every 31-bit number equal to nf[0] modulo P.
pub fn places(nf: &Digest) -> Vec<u32> {
    let x = nf[0] as u64;
    [x, x + P].into_iter().filter(|v| v >> SPENT_DEPTH == 0).map(|v| v as u32).collect()
}

/// The 32 states of one compression.
pub fn compression(l: &[F; 8], r: &[F; 8]) -> [[F; 16]; 32] {
    let mut s: [F; 16] = core::array::from_fn(|i| if i < 8 { l[i] } else { r[i - 8] });
    let full = |s: &mut [F; 16], rc: &[F; 16]| {
        *s = core::array::from_fn(|i| (s[i] + rc[i]).cube());
        <Lin as GenericPoseidon2LinearLayers<16>>::external_linear_layer(s);
    };
    core::array::from_fn(|row| {
        let now = s;
        match row {
            0 => <Lin as GenericPoseidon2LinearLayers<16>>::external_linear_layer(&mut s),
            1..=4 => full(&mut s, &RI[row - 1]),
            25..=28 => full(&mut s, &RF[row - 25]),
            5..=24 => {
                s[0] = (s[0] + RP[row - 5]).cube();
                <Lin as GenericPoseidon2LinearLayers<16>>::internal_linear_layer(&mut s)
            }
            _ => {}
        }
        now
    })
}
/// Trace. Checks nothing: a wrong witness gives a wrong trace.
pub fn trace(w: &Witness, pv: &[u32; NUM_PUBLIC]) -> RowMajorMatrix<F> {
    let f = |a: &Digest| -> [F; 8] { a.map(F::from_u32) };
    let mut v = F::zero_vec(N * WIDTH);
    for (lane, x) in w.inputs.iter().enumerate() {
        let mut prev = [F::ZERO; 8];
        let val = note::val(pv[PUB_ASSET], x.amount);
        let place = x.nullifier()[0];
        let up = |bit: u32, own: [F; 8], sib: &Digest| if bit & 1 == 1 { (f(sib), own) } else { (own, f(sib)) };
        for slot in 0..64usize {
            let mut j = x.index;
            let (l, r) = match slot {
                0 => (f(&x.sk), f(&[DOM_NF, x.index, 0, 0, 0, 0, 0, 0])),
                1 => (f(&x.sk), f(&[DOM_HOLD, x.index, pv[PUB_PURPOSE], pv[PUB_PERIOD], 0, 0, 0, 0])),
                2 => (f(&x.sk), f(&[DOM_OWNER, 0, 0, 0, 0, 0, 0, 0])),
                3 => (prev, f(&x.rho)),
                SLOT_CM => (prev, f(&val)),
                _ if slot <= SLOT_ROOT => {
                    let lvl = slot - SLOT_CM - 1;
                    j = x.index >> (lvl + 1);
                    up(x.index >> lvl, prev, &x.path[lvl])
                }
                _ if slot <= SLOT_SPENT => {
                    let lvl = slot - SLOT_ROOT - 1;
                    j = place >> (lvl + 1);
                    up(place >> lvl, if lvl == 0 { [F::ZERO; 8] } else { prev }, &x.spent[lvl])
                }
                _ => {
                    j = 0;
                    (prev, [F::ZERO; 8])
                }
            };
            let states = compression(&l, &r);
            for (row, s) in states.iter().enumerate() {
                let o = &mut v[(slot * 32 + row) * WIDTH + lane * LANE..][..LANE];
                o[S..S + 16].copy_from_slice(s);
                o[FF..FF + 8].copy_from_slice(&l);
                o[J] = F::from_u32(j);
                o[E] = F::from_bool(x.amount != 0);
                o[X] = F::from_u32(place);
                if slot == SLOT_CM && row < 16 {
                    (0..4).for_each(|i| o[R + i] = F::from_u32(val[1 + i] >> row));
                }
            }
            prev = core::array::from_fn(|i| states[31][i] + l[i]);
        }
    }
    let least = (0..4).fold(0u64, |a, i| a | (pv[PUB_LEAST + i] as u64 & 0xffff) << (16 * i));
    let all: u128 = w.inputs.iter().map(|x| x.amount as u128).sum();
    let over = note::limbs(all.saturating_sub(least as u128).min(u64::MAX as u128) as u64);
    let sum: [u32; 4] = core::array::from_fn(|i| w.inputs.iter().map(|x| note::limbs(x.amount)[i]).sum());
    for r in 0..N {
        let o = &mut v[r * WIDTH..][..WIDTH];
        for i in 0..4 {
            o[T + i] = F::from_u32(sum[i]);
            o[U + i] = F::from_u32(over[i]);
        }
    }
    let mut c = 0i64;
    for i in 0..4 {
        (0..16).for_each(|k| v[(ROW_OVER + k) * WIDTH + R + i] = F::from_u32(over[i] >> k));
        c = (sum[i] as i64 - over[i] as i64 - pv[PUB_LEAST + i] as i64 + c).div_euclid(1 << 16);
        if i < 3 {
            let u = (c + CARRY as i64).clamp(0, 7) as u32;
            (0..16).for_each(|k| v[(ROW_OVER + k) * WIDTH + LANE + R + i + 1] = F::from_u32((u << 13) >> k));
        }
    }
    RowMajorMatrix::new(v, WIDTH)
}

/// The public statement. The verifier builds it from its own data: both roots, the coin, the purpose, the period, the threshold.
#[allow(clippy::too_many_arguments)]
pub fn publics(root: &Digest, spent: &Digest, asset: u32, purpose: u32, period: u32, least: u64, tags: &[Digest; NOTES], context: &[u8; 32]) -> [u32; NUM_PUBLIC] {
    let mut p = [0; NUM_PUBLIC];
    p[PUB_ROOT..][..8].copy_from_slice(root);
    p[PUB_SPENT..][..8].copy_from_slice(spent);
    p[PUB_ASSET] = asset;
    p[PUB_PURPOSE] = purpose;
    p[PUB_PERIOD] = period;
    p[PUB_LEAST..][..4].copy_from_slice(&note::limbs(least));
    for (i, t) in tags.iter().enumerate() {
        p[PUB_TAG + 8 * i..][..8].copy_from_slice(t);
    }
    for i in 0..16 {
        p[PUB_CONTEXT + i] = u16::from_le_bytes([context[2 * i], context[2 * i + 1]]) as u32;
    }
    p
}
