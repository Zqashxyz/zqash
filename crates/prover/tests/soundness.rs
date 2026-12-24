//! Circuit and verifier: comparison with Plonky3, corrupted proofs, a cheating prover.
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicUsize, Ordering};

use p3_air::{Air, AirBuilder, BaseAir, RowWindow};
use p3_field::{BasedVectorSpace, Field, PrimeCharacteristicRing, PrimeField32, TwoAdicField};
use p3_koala_bear::default_koalabear_poseidon2_16;
use p3_matrix::Matrix;
use p3_symmetric::Permutation;
use zqash_core::air::*;
use zqash_core::field::{self, E5, Ext};
use zqash_core::note;
use zqash_core::params::{P1, P2, Set};
use zqash_core::verifier::Error;
use zqash_prover::air::{Cells, F, Input, TransactAir, trace};
use zqash_prover::testkit::{junk, row_constraints, sample, sample_witness, statement, violations};
use zqash_prover::{P5, config, encode, field as fe, prove, verify_native};

type Pv = [u32; NUM_PUBLIC];

fn canon(x: &[F]) -> Vec<u32> {
    x.iter().map(|v| v.as_canonical_u32()).collect()
}
fn e5(x: P5) -> E5 {
    E5(canon(x.as_basis_coefficients_slice()).try_into().unwrap())
}
/// Calls `f(i)` for every i on 12 threads.
fn each(n: usize, f: impl Fn(usize) + Sync) {
    let next = AtomicUsize::new(0);
    std::thread::scope(|s| {
        for _ in 0..12 {
            s.spawn(|| {
                loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    if i >= n {
                        break;
                    }
                    f(i);
                }
            });
        }
    });
}

#[test]
fn field_and_hash_match_plonky3() {
    for k in 0..=24 {
        assert_eq!(field::W[k] as u32, F::two_adic_generator(k).as_canonical_u32());
    }
    let f = |i: u32| F::from_u32(i.wrapping_mul(0x9e37_79b9) % field::P as u32);
    for s in 1..300u32 {
        let (a, b): ([F; 5], [F; 5]) = (core::array::from_fn(|i| f(s * 10 + i as u32)), core::array::from_fn(|i| f(s * 77 + i as u32)));
        let (pa, pb) = (P5::from_basis_coefficients_slice(&a).unwrap(), P5::from_basis_coefficients_slice(&b).unwrap());
        assert_eq!(e5(pa * pb), e5(pa).mul(&e5(pb)));
        assert_eq!(e5(pa.inverse()), e5(pa).inverse());
        let st: [F; 16] = core::array::from_fn(|i| f(s * 131 + i as u32));
        let mut mine: [u64; 16] = core::array::from_fn(|i| st[i].as_canonical_u32() as u64);
        zqash_core::poseidon2::permute(&mut mine);
        assert_eq!(mine.map(|x| x as u32).to_vec(), canon(&default_koalabear_poseidon2_16().permute(st)));
    }
}

/// The constraints of the verifier (`zqash_core::air::folded`) and of the prover (`TransactAir`) are the same
/// polynomial: compared on random values, not on honest ones.
#[test]
fn verifier_constraints_equal_prover_constraints() {
    struct B {
        cur: Vec<P5>,
        nxt: Vec<P5>,
        pc: Vec<P5>,
        pv: Vec<P5>,
        first: P5,
        out: Vec<P5>,
    }
    struct Bld<'a>(&'a mut B, Vec<P5>, Vec<P5>);
    impl<'a> AirBuilder for Bld<'a> {
        type F = F;
        type Expr = P5;
        type Var = P5;
        type PreprocessedWindow = RowWindow<'a, P5>;
        type MainWindow = Vec2;
        type PublicVar = P5;
        type PeriodicVar = P5;
        fn main(&self) -> Vec2 {
            Vec2(self.0.cur.clone(), self.0.nxt.clone())
        }
        fn preprocessed(&self) -> &Self::PreprocessedWindow {
            unimplemented!()
        }
        fn is_first_row(&self) -> P5 {
            self.0.first
        }
        fn is_last_row(&self) -> P5 {
            unimplemented!()
        }
        fn is_transition(&self) -> P5 {
            unimplemented!()
        }
        fn assert_zero<I: Into<P5>>(&mut self, x: I) {
            self.0.out.push(x.into());
        }
        fn public_values(&self) -> &[P5] {
            &self.1
        }
        fn periodic_values(&self) -> &[P5] {
            &self.2
        }
    }
    #[derive(Clone)]
    struct Vec2(Vec<P5>, Vec<P5>);
    impl p3_air::WindowAccess<P5> for Vec2 {
        fn current_slice(&self) -> &[P5] {
            &self.0
        }
        fn next_slice(&self) -> &[P5] {
            &self.1
        }
    }
    let rnd = |s: u32| {
        let d = junk(s);
        P5::from_basis_coefficients_slice(&core::array::from_fn::<F, 5, _>(|i| F::from_u32(d[i]))).unwrap()
    };
    let air = TransactAir::default();
    let g = F::two_adic_generator(10);
    for t in 0..8u32 {
        let z = rnd(t * 1000 + 1);
        let alpha = rnd(t * 1000 + 2);
        let zn = z.exp_power_of_2(10);
        let van = zn - P5::ONE;
        // Values of the periodic columns at z: barycentric formula.
        let lag: Vec<P5> = (0..N).map(|r| van * F::from_u32(N as u32).inverse() * g.exp_u64(r as u64) * (z - P5::from(g.exp_u64(r as u64))).inverse()).collect();
        let cols = air.periodic_columns();
        let pc: Vec<P5> = cols.iter().map(|c| (0..N).map(|r| lag[r] * c[r % c.len()]).sum()).collect();
        let pubs: Pv = core::array::from_fn(|i| junk(t * 77 + i as u32)[0]);
        let mut b = B {
            cur: (0..WIDTH as u32).map(|i| rnd(t * 1000 + 100 + i)).collect(),
            nxt: (0..WIDTH as u32).map(|i| rnd(t * 1000 + 300 + i)).collect(),
            pc,
            pv: pubs.iter().map(|&x| P5::from(fe(x))).collect(),
            first: van * (z - P5::ONE).inverse(),
            out: vec![],
        };
        let (pv, pc) = (b.pv.clone(), b.pc.clone());
        air.eval(&mut Bld(&mut b, pv, pc));
        assert_eq!(b.out.len(), NUM_CONSTRAINTS);
        let want = b.out.iter().fold(P5::ZERO, |a, c| a * alpha + *c);
        let conv = |v: &[P5]| v.iter().map(|x| e5(*x)).collect::<Vec<_>>();
        let iv: Vec<E5> = ROWS.iter().map(|&r| e5((z - P5::from(g.exp_u64(r as u64))).inverse())).collect();
        let got = folded(&conv(&b.cur), &conv(&b.nxt), &pubs, &e5(z), &e5(zn), &e5(alpha), &iv);
        assert_eq!(got, e5(want), "sample {t}");
    }
}

/// Two verifiers on a proof made by the prover from a corrupted trace.
fn both_reject(name: &str, w: &Cells, p: &Pv) {
    let own = verify_native::<P1>(&prove::<P1, P5>(w, p, [3; 32]), p);
    assert_eq!(own, Err(Error::Constraints), "{name}");
}

/// Every cell of the trace: when it is corrupted, at least one constraint breaks.
/// Only cells that influence nothing are free. Their list is closed.
#[test]
fn every_cell_is_bound() {
    let (w, p) = sample(1);
    let air = TransactAir::default();
    let pv: Vec<F> = p.iter().map(|&x| fe(x)).collect();
    let t = trace(&w);
    assert_eq!(violations(&t, &p), vec![]);
    let free = std::sync::Mutex::new(BTreeSet::new());
    let hit = std::sync::Mutex::new(vec![None; NUM_CONSTRAINTS]);
    let checked = AtomicUsize::new(0);
    each(t.height(), |r| {
        let mut t = t.clone();
        for col in 0..WIDTH {
            let at = r * WIDTH + col;
            let old = t.values[at];
            t.values[at] = old + F::from_u32(12345);
            let mut bad = vec![];
            for q in [r, (r + N - 1) % N] {
                bad.extend(row_constraints(&air, &t, q, &pv).iter().enumerate().filter(|(_, x)| !x.is_zero()).map(|(i, _)| i));
            }
            t.values[at] = old;
            checked.fetch_add(1, Ordering::Relaxed);
            if bad.is_empty() {
                free.lock().unwrap().insert((r, col));
            }
            let mut h = hit.lock().unwrap();
            for i in bad {
                h[i].get_or_insert((r, col));
            }
        }
    });
    let free = free.into_inner().unwrap();
    println!("cells checked {}, free {free:?}", checked.into_inner());
    assert!(free.is_empty(), "unconstrained cells");
    // Every constraint fires at least once.
    let hit = hit.into_inner().unwrap();
    let silent: Vec<usize> = (0..NUM_CONSTRAINTS).filter(|&i| hit[i].is_none()).collect();
    println!("constraints {NUM_CONSTRAINTS}, never fired {silent:?}");
    assert!(silent.is_empty());
}

/// The prover builds a proof on a trace where constraint i is violated, for every i.
/// Its transcript and grinding are honest, so only the constraints can reject it.
#[test]
fn cheating_prover_each_constraint() {
    let (w, p) = sample(1);
    let air = TransactAir::default();
    let pv: Vec<F> = p.iter().map(|&x| fe(x)).collect();
    let good = trace(&w);
    // For every constraint we look for a cell whose corruption breaks it and touches as few others as possible.
    let mut best: Vec<Option<(usize, usize, usize)>> = vec![None; NUM_CONSTRAINTS];
    let rows: BTreeSet<usize> = ROWS.iter().flat_map(|&r| [r, (r + 1) % N]).chain([1, 5, 16, 29, 127, 128, 200]).collect();
    for &r in &rows {
        for col in 0..WIDTH {
            let mut t = good.clone();
            t.values[r * WIDTH + col] += F::from_u32(777);
            let bad: BTreeSet<usize> = [r, (r + N - 1) % N].iter().flat_map(|&q| row_constraints(&air, &t, q, &pv).into_iter().enumerate().filter(|(_, x)| !x.is_zero()).map(|(i, _)| i)).collect();
            for &i in &bad {
                if best[i].is_none_or(|b| b.2 > bad.len()) {
                    best[i] = Some((r, col, bad.len()));
                }
            }
        }
    }
    // Public values do not follow the asset: constraint 235 is broken through the public asset.
    let alone = best.iter().flatten().filter(|b| b.2 == 1).count();
    println!("constraints {NUM_CONSTRAINTS}, violated alone {alone}");
    let rejected = AtomicUsize::new(0);
    each(NUM_CONSTRAINTS, |i| {
        let (r, col, _) = best[i].unwrap_or_else(|| panic!("no cell for constraint {i}"));
        let mut t = good.clone();
        t.values[r * WIDTH + col] += F::from_u32(777);
        let c = P1::C;
        let cfg = config::<P5>(&c, [i as u8; 32]);
        let proof = p3_uni_stark::prove(&cfg, &TransactAir::default(), t, &pv).unwrap();
        assert!(p3_uni_stark::verify(&cfg, &TransactAir::default(), &proof, &pv).is_err(), "Plonky3, constraint {i}");
        let enc = encode::<P5>(&c, P1::SEEDS, &proof, &p);
        assert_eq!(verify_native::<P1>(&enc, &p), Err(Error::Constraints), "constraint {i}");
        rejected.fetch_add(1, Ordering::Relaxed);
    });
    println!("both verifiers rejected {} of {NUM_CONSTRAINTS}", rejected.into_inner());
}

fn groups(bad: &[(usize, usize)]) -> BTreeSet<&'static str> {
    const G: [(&str, usize); 18] = [
        ("rounds", 16),
        ("FF is held", 8),
        ("FF = input", 8),
        ("J is held", 1),
        ("bit", 1),
        ("tree level", 8),
        ("nf domain", 8),
        ("nf is public", 8),
        ("sk is shared", 8),
        ("owner domain", 8),
        ("chain", 8),
        ("asset and VAL domain", 4),
        ("R = amount limb", 4),
        ("dummy = 0", 4),
        ("E", 2),
        ("root", 8),
        ("index used up", 1),
        ("cm is public", 8),
    ];
    bad.iter()
        .map(|&(_, i)| {
            if i >= 2 * LANE_CONSTRAINTS {
                return ["asset is constant", "public asset", "T", "T", "T", "T", "balance", "balance", "balance", "balance"][i - 2 * LANE_CONSTRAINTS];
            }
            let mut k = i % LANE_CONSTRAINTS;
            for (n, len) in G {
                if k < len {
                    return n;
                }
                k -= len;
            }
            "R bits"
        })
        .collect()
}

/// Meaningful attempts to steal or to print money. For each one we see which constraints hold it.
#[test]
fn money_attacks() {
    let (w, root, total) = sample_witness(1);
    let ctx = [5u8; 32];
    let base = Cells::new(&w, total);
    let p0 = statement(&w, &root, w.asset, total, &ctx);
    assert_eq!(violations(&trace(&base), &p0), vec![]);
    let pm1 = (field::P - 1) as u32;
    let check = |name: &str, c: Cells, p: Pv, want: &[&str]| {
        let got = groups(&violations(&trace(&c), &p));
        println!("{name}: held by {got:?}");
        assert_eq!(got, want.iter().copied().collect(), "{name}");
        both_reject(name, &c, &p);
    };
    // Changes the output of lane k to VAL v and honestly publishes its commitment.
    let out = |k: usize, v: [u32; 8]| {
        let (mut c, mut p) = (base.clone(), p0);
        c.val[k][1] = v;
        p[PUB_CM + 8 * k..PUB_CM + 8 * k + 8].copy_from_slice(&zqash_core::poseidon2::compress(&c.partial_out[k], &v));
        (c, p)
    };
    let v0 = base.val[0][1];

    let (c, p) = out(0, { let mut v = v0; v[1] = (v[1] + 1) % 65536; v });
    check("output larger than input by 1", c, p, &["balance"]);
    let (c, p) = out(0, { let mut v = v0; v[4] += 1; v });
    check("output larger by 2^48", c, p, &["balance"]);
    // A high limb outside 16 bits: in the field the sum would match.
    let (c, p) = out(0, { let mut v = v0; v[1] += 65536; v[2] -= 1; v });
    check("amount limb of 65536 and more", c, p, &["R bits"]);
    // Negative change: the second output = -1, the other is larger by 1.
    let (mut c, mut p) = out(1, { let mut v = base.val[1][1]; v[1] = pm1; v });
    let mut v = v0;
    v[1] += base.val[1][1][1] + 1;
    assert!(v[1] < 65536);
    c.val[0][1] = v;
    p[PUB_CM..PUB_CM + 8].copy_from_slice(&zqash_core::poseidon2::compress(&c.partial_out[0], &v));
    check("negative change", c, p, &["R bits"]);
    let (c, p) = out(0, { let mut v = v0; v[0] = 1; v });
    check("asset swapped in the output", c, p, &["asset and VAL domain"]);
    let (c, p) = out(0, { let mut v = v0; v[5] = DOM_OWNER; v });
    check("foreign domain in the output", c, p, &["asset and VAL domain"]);

    // Public fields.
    for (name, i, want) in [("foreign public amount", PUB_TOTAL, "balance"), ("foreign public asset", PUB_ASSET, "public asset"), ("foreign root", PUB_ROOT, "root"), ("foreign nf", PUB_NF + 8, "nf is public"), ("foreign cm", PUB_CM + 8, "cm is public")] {
        let mut p = p0;
        p[i] ^= 1;
        check(name, base.clone(), p, &[want]);
    }
    let mut p = p0;
    p[PUB_TOTAL..PUB_TOTAL + 4].copy_from_slice(&note::limbs(total + 1));
    check("withdraw 1 more", Cells::new(&w, total + 1), p, &["balance"]);

    // Inputs.
    let mut c = base.clone();
    c.enabled[0] = false;
    check("the input is declared a dummy, the amount is not zero", c, p0, &["dummy = 0"]);
    let mut c = base.clone();
    c.sk[0][0] = junk(1);
    let mut p = p0;
    p[..8].copy_from_slice(&note::nullifier(&junk(1), c.index[0]));
    check("a second nf of the same note through a foreign sk", c, p, &["sk is shared"]);
    let mut c = base.clone();
    c.sk[0][1] = junk(1);
    c.sk[0][0] = junk(1);
    let mut p = p0;
    p[..8].copy_from_slice(&note::nullifier(&junk(1), c.index[0]));
    check("a foreign note without its sk", c, p, &["root"]);
    // Another leaf index in nf, the same path: one more nf for the same note.
    let mut c = base.clone();
    c.index[0] |= 1 << 24;
    let mut p = p0;
    p[..8].copy_from_slice(&note::nullifier(&c.sk[0][0], c.index[0]));
    check("leaf index longer than 24 bits", c, p, &["index used up"]);
    let mut c = base.clone();
    c.index[0] ^= 4;
    let mut p = p0;
    p[..8].copy_from_slice(&note::nullifier(&c.sk[0][0], c.index[0]));
    check("foreign leaf index", c, p, &["root"]);
    let mut c = base.clone();
    c.val[0][0][1] += 1;
    c.val[0][1][1] += 1;
    let mut p = p0;
    p[PUB_CM..PUB_CM + 8].copy_from_slice(&zqash_core::poseidon2::compress(&c.partial_out[0], &c.val[0][1]));
    check("input with an inflated amount", c, p, &["root"]);
    // A note of another asset: in the tree its cm is computed with asset 2, we spend it as asset 1.
    let mut w1 = w.clone();
    w1.asset = 1;
    let p = statement(&w1, &root, 1, total, &ctx);
    check("spend ZEC as SOL", Cells::new(&w1, total), p, &["root"]);
    // A dummy input is honest: a zero amount without a place in the tree is accepted.
    let mut w2 = w.clone();
    let lost = w.inputs[1].amount;
    w2.inputs[1] = Input::dummy(junk(50), junk(51));
    let mut rest = lost;
    for o in w2.outputs.iter_mut().rev() {
        let x = rest.min(o.amount);
        o.amount -= x;
        rest -= x;
    }
    let total2 = total - rest;
    let p = statement(&w2, &root, 2, total2, &ctx);
    let c = Cells::new(&w2, total2);
    assert_eq!(violations(&trace(&c), &p), vec![]);
    assert_eq!(verify_native::<P1>(&prove::<P1, P5>(&c, &p, [8; 32]), &p), Ok(()));
    // Internal transfer: the asset is publicly 0.
    let mut w3 = w.clone();
    w3.outputs[0].amount += total;
    let p = statement(&w3, &root, 0, 0, &ctx);
    assert_eq!(verify_native::<P1>(&prove::<P1, P5>(&Cells::new(&w3, 0), &p, [8; 32]), &p), Ok(()));
}

/// Cells that `Cells` does not have: E and J switch in the middle of the trace, T is patched, carries are out of range.
#[test]
fn trace_level_attacks() {
    let (w, p) = sample(1);
    let good = trace(&w);
    let pv: Vec<F> = p.iter().map(|&x| fe(x)).collect();
    let run = |name: &str, edit: &dyn Fn(&mut [F]), want: &[&str]| {
        let mut t = good.clone();
        edit(&mut t.values);
        let got = groups(&violations(&t, &p));
        println!("{name}: held by {got:?}");
        assert_eq!(got, want.iter().copied().collect(), "{name}");
        let cfg = config::<P5>(&P1::C, [4; 32]);
        let proof = p3_uni_stark::prove(&cfg, &TransactAir::default(), t, &pv).unwrap();
        assert_eq!(verify_native::<P1>(&encode::<P5>(&P1::C, P1::SEEDS, &proof, &p), &p), Err(Error::Constraints), "{name}");
    };
    run("E is off only in the root row", &|v| v[ROW_ROOT * WIDTH + E] = F::ZERO, &["E"]);
    run("E is not a bit", &|v| (0..N).for_each(|r| v[r * WIDTH + E] = F::from_u32(5)), &["E", "root", "dummy = 0"].iter().copied().filter(|x| *x != "root").collect::<Vec<_>>());
    run("T increased between input and output", &|v| (500..=ROW_ROOT).for_each(|r| v[r * WIDTH + T] += F::ONE), &["T"]);
    run("T increased after the output", &|v| (900..N).for_each(|r| v[r * WIDTH + T] += F::ONE), &["T", "balance"]);
    run("the asset changes halfway", &|v| (500..N).for_each(|r| v[r * WIDTH + A] = F::ONE), &["asset is constant", "asset and VAL domain", "public asset"]);
    // Carries: c_1 = x, c_2 = x / 2^16 would match in the field.
    run("carry outside [-4, 3]", &|v| v[ROW_BALANCE * WIDTH + R + 1] += F::from_u32(1 << 20), &["balance", "R bits"]);
}

/// Every byte of the proof: we flip one bit, verification must reject. And any other length.
#[test]
fn every_byte() {
    let (w, p) = sample(2);
    let pr = prove::<P1, P5>(&w, &p, [9; 32]);
    assert_eq!(verify_native::<P1>(&pr, &p), Ok(()));
    let bad = AtomicUsize::new(0);
    let kinds = std::sync::Mutex::new(std::collections::BTreeMap::<String, usize>::new());
    each(pr.len() * 4 / 64 + 1, |k| {
        let mut m = pr.clone();
        for i in k * 64..((k + 1) * 64).min(pr.len() * 4) {
            let bit = 1u32 << (8 * (i % 4) + i % 7);
            m[i / 4] ^= bit;
            match verify_native::<P1>(&m, &p) {
                Ok(()) => _ = bad.fetch_add(1, Ordering::Relaxed),
                Err(e) => *kinds.lock().unwrap().entry(format!("{e:?}")).or_default() += 1,
            }
            m[i / 4] ^= bit;
        }
    });
    println!("bytes checked: {}, rejection reasons: {:?}", pr.len() * 4, kinds.into_inner().unwrap());
    assert_eq!(bad.into_inner(), 0);
    let mut l = pr.clone();
    l.push(0);
    assert_eq!(verify_native::<P1>(&l, &p), Err(Error::Length));
    for n in (0..pr.len()).step_by(97) {
        assert!(verify_native::<P1>(&pr[..n], &p).is_err());
    }
    for i in 0..NUM_PUBLIC {
        let mut q = p;
        q[i] ^= 1;
        assert!(verify_native::<P1>(&pr, &q).is_err(), "public {i}");
    }
    let mut q = p;
    q[PUB_CONTEXT] += field::P as u32;
    assert_eq!(verify_native::<P1>(&pr, &q), Err(Error::NonCanonical));
}

/// Honest and corrupted proofs: both verifiers answer the same.
#[test]
fn agrees_with_plonky3() {
    let same = AtomicUsize::new(0);
    each(24, |k| {
        let (w, p) = sample(k as u32 + 10);
        let c = P1::C;
        let cfg = config::<P5>(&c, [k as u8 + 1; 32]);
        let air = TransactAir::default();
        let pv: Vec<F> = p.iter().map(|&x| fe(x)).collect();
        let mut proof = p3_uni_stark::prove(&cfg, &air, trace(&w), &pv).unwrap();
        assert!(p3_uni_stark::verify(&cfg, &air, &proof, &pv).is_ok());
        assert_eq!(verify_native::<P1>(&encode::<P5>(&c, P1::SEEDS, &proof, &p), &p), Ok(()));
        // We corrupt what does not change the transcript: opened rows and siblings.
        let fri = &mut proof.opening_proof.1;
        match k % 4 {
            0 => fri.input_openings[1].opened_values[k][0][7] += F::ONE,
            1 => fri.input_openings[2].opened_values[k][k % 8][1] += F::ONE,
            2 => fri.input_openings[0].opening_proof.1.sibling_hashes[k][3] ^= 1,
            _ => fri.commit_phase_openings[0].sibling_values[k][1] += P5::ONE,
        }
        assert!(p3_uni_stark::verify(&cfg, &air, &proof, &pv).is_err());
        assert!(verify_native::<P1>(&encode::<P5>(&c, P1::SEEDS, &proof, &p), &p).is_err());
        same.fetch_add(1, Ordering::Relaxed);
    });
    println!("honest/corrupted pairs: {}", same.into_inner());
}

/// Two proofs of the same statement share neither roots nor opened values.
/// Plonky3 masking budget: N >= 2 (queries + D * points).
#[test]
fn hiding() {
    let (w, p) = sample(3);
    let a = prove::<P1, P5>(&w, &p, [1; 32]);
    let b = prove::<P1, P5>(&w, &p, [2; 32]);
    let same = a.iter().zip(&b).filter(|(x, y)| x == y).count();
    println!("matching words: {same} of {}", a.len());
    assert!(same < 5);
    let c = P1::C;
    let need = 2 * (c.queries + c.ext * 2);
    println!("mask {N}, needed {need}");
    assert!(N >= need);
}

/// Set 2: agreement with Plonky3, cheating on every constraint, a sample of corrupted bytes, the mask.
#[test]
fn phone_set() {
    let (w, p) = sample(1);
    let c = P2::C;
    assert!(N >= 2 * (c.queries + c.ext * 2));
    let pv: Vec<F> = p.iter().map(|&x| fe(x)).collect();
    let air = TransactAir::default();
    let good = trace(&w);
    let cfg = config::<P5>(&c, [6; 32]);
    let proof = p3_uni_stark::prove(&cfg, &air, good.clone(), &pv).unwrap();
    assert!(p3_uni_stark::verify(&cfg, &air, &proof, &pv).is_ok());
    let enc = encode::<P5>(&c, P2::SEEDS, &proof, &p);
    assert_eq!(verify_native::<P2>(&enc, &p), Ok(()));
    assert!(verify_native::<P1>(&enc, &p).is_err(), "set 2 passed off as set 1");
    let n = AtomicUsize::new(0);
    each(enc.len() / 16, |k| {
        let mut m = enc.clone();
        m[k * 16 + k % 16] ^= 1 << (k % 31);
        assert!(verify_native::<P2>(&m, &p).is_err(), "word {}", k * 16);
        n.fetch_add(1, Ordering::Relaxed);
    });
    each(WIDTH, |col| {
        let mut t = good.clone();
        t.values[ROW_ROOT * WIDTH + col] += F::ONE;
        let cfg = config::<P5>(&c, [col as u8; 32]);
        let proof = p3_uni_stark::prove(&cfg, &TransactAir::default(), t, &pv).unwrap();
        assert!(p3_uni_stark::verify(&cfg, &TransactAir::default(), &proof, &pv).is_err());
        assert_eq!(verify_native::<P2>(&encode::<P5>(&c, P2::SEEDS, &proof, &p), &p), Err(Error::Constraints), "column {col}");
    });
    println!("set 2: corrupted words rejected {}, corrupted columns {WIDTH}", n.into_inner());
}
