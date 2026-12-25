//! Shared by tests and measurements: the off-chain tree and a ready statement.
use std::collections::HashMap;

use p3_air::BaseAir;
use p3_field::PrimeCharacteristicRing;
use p3_matrix::dense::RowMajorMatrix;
use zqash_core::air::{DEPTH, N, NUM_PUBLIC, WIDTH};
use zqash_core::note::{self, Digest};
use zqash_core::poseidon2::compress;

use crate::air::{Cells, F, Input, Output, TransactAir, Witness};

/// Tree: stores only occupied nodes, leaves are added in pairs, as in the program.
pub struct Tree {
    pub zeros: [Digest; DEPTH + 1],
    nodes: HashMap<(usize, u32), Digest>,
    pub next: u32,
}
impl Default for Tree {
    fn default() -> Self {
        let mut zeros = [[0; 8]; DEPTH + 1];
        for l in 0..DEPTH {
            zeros[l + 1] = compress(&zeros[l], &zeros[l]);
        }
        Self { zeros, nodes: HashMap::new(), next: 0 }
    }
}
impl Tree {
    pub fn at(&self, l: usize, i: u32) -> Digest {
        *self.nodes.get(&(l, i)).unwrap_or(&self.zeros[l])
    }
    /// Returns the index of the leading leaf of the two.
    pub fn push(&mut self, a: Digest, b: Digest) -> u32 {
        let i = self.next;
        self.next += 2;
        self.nodes.insert((0, i), a);
        self.nodes.insert((0, i + 1), b);
        for l in 0..DEPTH {
            let p = i >> (l + 1);
            let h = compress(&self.at(l, 2 * p), &self.at(l, 2 * p + 1));
            self.nodes.insert((l + 1, p), h);
        }
        i
    }
    pub fn path(&self, index: u32) -> [Digest; DEPTH] {
        core::array::from_fn(|l| self.at(l, (index >> l) ^ 1))
    }
    pub fn root(&self) -> Digest {
        self.at(DEPTH, 0)
    }
}

/// Predictable numbers for tests. NOT for secrets.
pub fn junk(seed: u32) -> Digest {
    compress(&[seed, 1, 2, 3, 4, 5, 6, 7], &[9; 8])
}

pub fn statement(w: &Witness, root: &Digest, public_asset: u32, total: u64, context: &[u8; 32]) -> [u32; NUM_PUBLIC] {
    let nf = [w.inputs[0].nullifier(), w.inputs[1].nullifier()];
    let cm = [0, 1].map(|k| note::commitment(&w.outputs[k].partial, w.asset, w.outputs[k].amount));
    note::publics([&nf[0], &nf[1]], root, [&cm[0], &cm[1]], public_asset, total, context)
}

/// Two real input notes, two outputs, a public amount.
pub fn sample_witness(seed: u32) -> (Witness, Digest, u64) {
    let mut t = Tree::default();
    for i in 0..5 {
        t.push(junk(seed * 1000 + i), junk(seed * 1000 + 100 + i));
    }
    let (asset, a, b, total) = (2u32, 0x0005_1234_5678_9abcu64, 0x0003_0001_ffff_0001u64, 0x0002_ffff_0000_ff07u64);
    let secret = |k: u32| (junk(seed * 1000 + 200 + k), junk(seed * 1000 + 300 + k));
    let cm = |k: u32, x: u64| note::commitment(&note::partial(&note::owner(&secret(k).0), &secret(k).1), asset, x);
    let i = t.push(cm(0, a), junk(5));
    t.push(junk(6), junk(7));
    let j = t.push(junk(8), cm(1, b)) + 1;
    t.push(junk(9), junk(10));
    let input = |k: u32, amount, index| Input { sk: secret(k).0, rho: secret(k).1, amount, index, path: t.path(index) };
    let change = a + b - total;
    let out = |k: u32, amount| Output { partial: junk(seed * 1000 + 400 + k), amount };
    let w = Witness { asset, inputs: [input(0, a, i), input(1, b, j)], outputs: [out(0, change - 0x0001_0002_0003_004d), out(1, 0x0001_0002_0003_004d)] };
    (w, t.root(), total)
}
pub fn sample(seed: u32) -> (Cells, [u32; NUM_PUBLIC]) {
    let (w, root, total) = sample_witness(seed);
    (Cells::new(&w, total), statement(&w, &root, w.asset, total, &core::array::from_fn(|i| (i * 7 + 3) as u8)))
}

/// Values of all constraints in a row (naive, over the base field).
pub fn row_constraints(air: &TransactAir, t: &RowMajorMatrix<F>, r: usize, pv: &[F]) -> Vec<F> {
    use p3_air::{Air, AirBuilder, RowWindow};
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
    let n = (r + 1) % N;
    let mut b = Bld { cur: &t.values[r * WIDTH..][..WIDTH], nxt: &t.values[n * WIDTH..][..WIDTH], pc: air.periodic_values(r), pv, r, out: vec![] };
    air.eval(&mut b);
    b.out
}

/// Violated constraints: (row, constraint).
pub fn violations(t: &RowMajorMatrix<F>, publics: &[u32; NUM_PUBLIC]) -> Vec<(usize, usize)> {
    let air = TransactAir::default();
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
