//! For tests: the tree of spent notes, a ready statement, values of all constraints in a row.
use std::collections::HashMap;

use p3_air::{Air, AirBuilder, BaseAir, RowWindow};
use p3_field::PrimeCharacteristicRing;
use p3_matrix::dense::RowMajorMatrix;
use zqash_core::air::DEPTH;
use zqash_core::note::{self, Digest};
use zqash_core::poseidon2::compress;
use zqash_prover::air::F;
use zqash_prover::testkit::{Tree, junk};

use crate::air::*;

/// What lies at the place of a spent note.
pub const MARK: Digest = [1, 0, 0, 0, 0, 0, 0, 0];
pub struct Spent {
    zeros: Vec<Digest>,
    nodes: HashMap<(usize, u32), Digest>,
}
impl Default for Spent {
    fn default() -> Self {
        let mut zeros = vec![[0; 8]];
        for l in 0..SPENT_DEPTH {
            zeros.push(compress(&zeros[l], &zeros[l]));
        }
        Self { zeros, nodes: HashMap::new() }
    }
}
impl Spent {
    fn at(&self, l: usize, i: u32) -> Digest {
        *self.nodes.get(&(l, i)).unwrap_or(&self.zeros[l])
    }
    pub fn mark(&mut self, place: u32) {
        self.nodes.insert((0, place), MARK);
        for l in 0..SPENT_DEPTH {
            let p = place >> (l + 1);
            let h = compress(&self.at(l, 2 * p), &self.at(l, 2 * p + 1));
            self.nodes.insert((l + 1, p), h);
        }
    }
    pub fn add(&mut self, nf: &Digest) {
        places(nf).into_iter().for_each(|p| self.mark(p));
    }
    pub fn path(&self, place: u32) -> [Digest; SPENT_DEPTH] {
        core::array::from_fn(|l| self.at(l, (place >> l) ^ 1))
    }
    pub fn root(&self) -> Digest {
        self.at(SPENT_DEPTH, 0)
    }
}

pub const ASSET: u32 = 256;
/// Three real notes and an empty lane. Everyone knows the secrets.
pub struct Sample {
    pub w: Witness,
    pub tree: Tree,
    pub spent: Spent,
    pub all: u64,
}
pub const AMOUNTS: [u64; NOTES] = [0x0005_1234_fff8_9abc, 0x0003_0001_ffff_0001, 0x0001_ffff_ffff_ffff, 0];
pub fn sample(seed: u32) -> Sample {
    let mut tree = Tree::default();
    let mut spent = Spent::default();
    for i in 0..6 {
        tree.push(junk(seed * 1000 + i), junk(seed * 1000 + 100 + i));
        spent.add(&junk(seed * 1000 + 500 + i));
    }
    let secret = |k: u32| (junk(seed * 1000 + 200 + k), junk(seed * 1000 + 300 + k));
    let mut index = [0; NOTES];
    for k in 0..3 {
        let (sk, rho) = secret(k as u32);
        index[k] = tree.push(junk(70 + k as u32), note::commitment(&note::partial(&note::owner(&sk), &rho), ASSET, AMOUNTS[k])) + 1;
    }
    tree.push(junk(8), junk(9));
    let inputs = core::array::from_fn(|k| {
        let (sk, rho) = secret(k as u32);
        let place = note::nullifier(&sk, index[k])[0];
        Input { sk, rho, amount: AMOUNTS[k], index: index[k], path: if AMOUNTS[k] == 0 { [[0; 8]; DEPTH] } else { tree.path(index[k]) }, spent: spent.path(place) }
    });
    Sample { w: Witness { inputs }, tree, spent, all: AMOUNTS.iter().sum() }
}
impl Sample {
    pub fn publics(&self, least: u64) -> [u32; NUM_PUBLIC] {
        let tags = core::array::from_fn(|k| self.w.inputs[k].tag(1, 7));
        publics(&self.tree.root(), &self.spent.root(), ASSET, 1, 7, least, &tags, &core::array::from_fn(|i| (i * 7 + 3) as u8))
    }
}

struct Bld<'a> {
    cur: &'a [F],
    nxt: &'a [F],
    pc: Vec<F>,
    pv: &'a [F],
    r: usize,
    out: Vec<F>,
}
impl<'a> AirBuilder for Bld<'a> {
    type F = F;
    type Expr = F;
    type Var = F;
    type PreprocessedWindow = RowWindow<'a, F>;
    type MainWindow = RowWindow<'a, F>;
    type PublicVar = F;
    type PeriodicVar = F;
    fn main(&self) -> Self::MainWindow {
        RowWindow::from_two_rows(self.cur, self.nxt)
    }
    fn preprocessed(&self) -> &Self::PreprocessedWindow {
        unimplemented!()
    }
    fn is_first_row(&self) -> F {
        F::from_bool(self.r == 0)
    }
    fn is_last_row(&self) -> F {
        F::from_bool(self.r == N - 1)
    }
    fn is_transition(&self) -> F {
        F::from_bool(self.r != N - 1)
    }
    fn assert_zero<I: Into<F>>(&mut self, x: I) {
        self.out.push(x.into());
    }
    fn public_values(&self) -> &[F] {
        self.pv
    }
    fn periodic_values(&self) -> &[F] {
        &self.pc
    }
}
pub fn row_constraints(air: &HoldAir, t: &RowMajorMatrix<F>, r: usize, pv: &[F]) -> Vec<F> {
    let n = (r + 1) % N;
    let mut b = Bld { cur: &t.values[r * WIDTH..][..WIDTH], nxt: &t.values[n * WIDTH..][..WIDTH], pc: air.periodic_values(r), pv, r, out: vec![] };
    air.eval(&mut b);
    b.out
}
/// Violated constraints: (row, constraint).
pub fn violations(t: &RowMajorMatrix<F>, publics: &[u32; NUM_PUBLIC]) -> Vec<(usize, usize)> {
    let air = HoldAir::default();
    let pv: Vec<F> = publics.iter().map(|&x| F::from_u32(x)).collect();
    let mut bad = vec![];
    for r in 0..N {
        for (i, v) in row_constraints(&air, t, r, &pv).into_iter().enumerate() {
            if v != F::ZERO {
                bad.push((r, i));
            }
        }
    }
    bad
}
