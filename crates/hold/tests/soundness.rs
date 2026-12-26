//! Attempts to deceive the proof of holding: every constraint, every cell, meaningful attacks, corrupted proofs.
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicUsize, Ordering};

use p3_field::{Field, PrimeCharacteristicRing};
use p3_matrix::dense::RowMajorMatrix;
use zqash_core::field::P;
use zqash_core::note;
use zqash_core::poseidon2::compress;
use zqash_hold::air::*;
use zqash_hold::testkit::*;
use zqash_hold::{Error, proven_bits, prove, prove_trace, verify};
use zqash_prover::air::F;
use zqash_prover::testkit::junk;

type Pv = [u32; NUM_PUBLIC];
fn fe(p: &Pv) -> Vec<F> {
    p.iter().map(|&x| F::from_u32(x)).collect()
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
fn names(bad: &[(usize, usize)]) -> BTreeSet<&'static str> {
    bad.iter().map(|&(_, i)| group(i)).collect()
}
fn broken(air: &HoldAir, t: &RowMajorMatrix<F>, r: usize, pv: &[F]) -> BTreeSet<usize> {
    [r, (r + N - 1) % N].iter().flat_map(|&q| row_constraints(air, t, q, pv).into_iter().enumerate().filter(|(_, x)| !x.is_zero()).map(|(i, _)| i).collect::<Vec<_>>()).collect()
}

#[test]
fn honest() {
    let s = sample(1);
    for least in [0, 1, s.all - 1, s.all, 0xffff, 0x1_0000] {
        let p = s.publics(least);
        assert_eq!(violations(&trace(&s.w, &p), &p), vec![], "least {least}");
    }
    let p = s.publics(s.all);
    let t = std::time::Instant::now();
    let proof = prove(&s.w, &p, [1; 32]);
    let (made, t) = (t.elapsed(), std::time::Instant::now());
    assert_eq!(verify(&proof, &p), Ok(()));
    println!("proof {} bytes, made in {made:?}, verified in {:?}, width {WIDTH}, constraints {NUM_CONSTRAINTS}", proof.len(), t.elapsed());
}

/// The same level as the withdrawal proof on mainnet: 110 and more proven bits.
#[test]
fn security_and_mask() {
    let (ldr, udr) = proven_bits();
    println!("proven bits: list decoding {ldr}, unique decoding {udr}");
    assert!(ldr.max(udr) >= 110);
    // Plonky3 masking budget, as for the withdrawal circuit.
    assert!(N >= 2 * (zqash_hold::QUERIES + 5 * 2));
    let s = sample(3);
    let p = s.publics(5);
    let (a, b) = (prove(&s.w, &p, [1; 32]), prove(&s.w, &p, [2; 32]));
    let same = a.chunks(4).zip(b.chunks(4)).filter(|(x, y)| x == y && x.iter().any(|v| *v != 0)).count();
    println!("equal words of two proofs of one statement: {same} of {}", a.len() / 4);
    assert!(same * 20 < a.len() / 4);
}

/// Every cell of the trace: when it is corrupted, at least one constraint breaks. And every constraint breaks at least once.
#[test]
fn every_cell_is_bound() {
    let s = sample(1);
    let p = s.publics(s.all - 12345);
    let (air, pv, t) = (HoldAir::default(), fe(&p), trace(&s.w, &p));
    let free = std::sync::Mutex::new(vec![]);
    let hit = std::sync::Mutex::new(vec![false; NUM_CONSTRAINTS]);
    each(N, |r| {
        let mut t = t.clone();
        let mut seen = BTreeSet::new();
        for col in 0..WIDTH {
            let at = r * WIDTH + col;
            let old = t.values[at];
            t.values[at] = old + F::from_u32(12345);
            let bad = broken(&air, &t, r, &pv);
            t.values[at] = old;
            if bad.is_empty() {
                free.lock().unwrap().push((r, col));
            }
            seen.extend(bad);
        }
        let mut h = hit.lock().unwrap();
        seen.into_iter().for_each(|i| h[i] = true);
    });
    println!("cells {}, constraints {NUM_CONSTRAINTS}", N * WIDTH);
    assert_eq!(free.into_inner().unwrap(), vec![], "unconstrained cells");
    let silent: Vec<_> = hit.into_inner().unwrap().iter().enumerate().filter(|(_, x)| !**x).map(|(i, _)| group(i)).collect();
    assert!(silent.is_empty(), "never fired: {silent:?}");
}

/// A proof is built on a trace where constraint i is broken, for every i.
/// The transcript and the grinding are honest: only the constraint can reject it.
#[test]
fn cheating_prover_each_constraint() {
    let s = sample(1);
    let p = s.publics(s.all - 12345);
    let (air, pv, good) = (HoldAir::default(), fe(&p), trace(&s.w, &p));
    let mut best: Vec<Option<(usize, usize, usize)>> = vec![None; NUM_CONSTRAINTS];
    let rows: BTreeSet<usize> = [0, ROW_NF, ROW_TAG, end(2), ROW_VAL, ROW_OVER, ROW_BALANCE, end(4), ROW_ROOT, end(29), ROW_SPENT].iter().flat_map(|&r| [r, r + 1]).chain([5, 29]).collect();
    for &r in &rows {
        for col in 0..WIDTH {
            let mut t = good.clone();
            t.values[r * WIDTH + col] += F::from_u32(777);
            let bad = broken(&air, &t, r, &pv);
            for &i in &bad {
                if best[i].is_none_or(|b| b.2 > bad.len()) {
                    best[i] = Some((r, col, bad.len()));
                }
            }
        }
    }
    println!("broken alone: {} of {NUM_CONSTRAINTS}", best.iter().flatten().filter(|b| b.2 == 1).count());
    let done = AtomicUsize::new(0);
    each(NUM_CONSTRAINTS, |i| {
        let (r, col, _) = best[i].unwrap_or_else(|| panic!("no cell for constraint {i}, {}", group(i)));
        let mut t = good.clone();
        t.values[r * WIDTH + col] += F::from_u32(777);
        assert_eq!(verify(&prove_trace(t, &p, [i as u8; 32]), &p), Err(Error::Proof), "constraint {i}, {}", group(i));
        done.fetch_add(1, Ordering::Relaxed);
    });
    println!("rejected {} of {NUM_CONSTRAINTS}", done.into_inner());
}

/// The trace is edited by hand. We see which constraints hold it, and the verifier has to reject the proof.
fn run(name: &str, w: &Witness, p: &Pv, edit: &dyn Fn(&mut [F]), want: &[&str]) {
    let mut t = trace(w, p);
    edit(&mut t.values);
    let got = names(&violations(&t, p));
    println!("{name}: held by {got:?}");
    assert_eq!(got, want.iter().copied().collect(), "{name}");
    assert_eq!(verify(&prove_trace(t, p, [5; 32]), p), Err(Error::Proof), "{name}");
}
fn check(name: &str, w: &Witness, p: &Pv, want: &[&str]) {
    run(name, w, p, &|_| {}, want);
}

#[test]
fn attacks_on_the_amount() {
    let s = sample(1);
    check("one more than there is", &s.w, &s.publics(s.all + 1), &["balance"]);
    check("2^48 more", &s.w, &s.publics(s.all + (1 << 48)), &["balance"]);
    check("the largest threshold", &s.w, &s.publics(u64::MAX), &["balance"]);
    let mut w = s.w.clone();
    w.inputs[0].amount += 1;
    check("a note with an inflated amount", &w, &s.publics(s.all + 1), &["root"]);
    let mut w = s.w.clone();
    w.inputs[3].amount = 1000;
    check("a note that is not in the tree", &w, &s.publics(s.all + 1000), &["root"]);
    run("an empty lane with an amount", &w, &s.publics(s.all + 1000), &|v| (0..N).for_each(|r| v[r * WIDTH + 3 * LANE + E] = F::ZERO), &["dummy = 0"]);
    let mut p = s.publics(s.all);
    p[PUB_ASSET] = 257;
    check("a note of another coin", &s.w, &p, &["root"]);
    // Tricks with the field.
    let exact = trace(&s.w, &s.publics(s.all)).values;
    run("a negative surplus", &s.w, &s.publics(s.all + 1), &|v| {
        v.copy_from_slice(&exact);
        (0..N).for_each(|r| v[r * WIDTH + U] = -F::ONE);
        v[ROW_OVER * WIDTH + R] = -F::ONE;
    }, &["R bits"]);
    let p = s.publics(s.all);
    run("a carry out of range", &s.w, &p, &|v| v[ROW_BALANCE * WIDTH + LANE + R + 1] += F::from_u32(1 << 16), &["R bits", "balance"]);
    run("the sum is changed after the notes", &s.w, &p, &|v| (ROW_VAL + 1..N).for_each(|r| v[r * WIDTH + T] += F::ONE), &["T is held", "balance"]);
    run("the sum is wrong everywhere", &s.w, &p, &|v| (0..N).for_each(|r| v[r * WIDTH + T] += F::ONE), &["T = sum", "balance"]);
    run("a lane is on only for the amount", &s.w, &p, &|v| (ROW_VAL + 1..N).for_each(|r| v[r * WIDTH + E] = F::ZERO), &["E"]);
    run("a lane is on by five", &s.w, &p, &|v| (0..N).for_each(|r| v[r * WIDTH + E] = F::from_u32(5)), &["E", "dummy = 0"]);
}

#[test]
fn attacks_with_a_spent_note() {
    let s = sample(1);
    let mut now = sample(1);
    now.spent.add(&s.w.inputs[1].nullifier());
    for (k, i) in now.w.inputs.iter_mut().enumerate() {
        i.spent = now.spent.path(s.w.inputs[k].nullifier()[0]);
    }
    let p = now.publics(s.all);
    check("a spent note", &now.w, &p, &["spent root"]);
    check("the paths of an old tree of spent notes", &s.w, &p, &["spent root"]);
    // A proof that was honest before the spend does not pass with the new root.
    let before = s.publics(s.all);
    let proof = prove(&s.w, &before, [7; 32]);
    assert_eq!(verify(&proof, &before), Ok(()));
    assert_eq!(verify(&proof, &p), Err(Error::Proof));
    // Without the spent note the rest is fine under the same roots.
    let mut rest = now.w.clone();
    let (sk, rho) = (junk(901), junk(902));
    rest.inputs[1] = Input { sk, rho, amount: 0, index: 0, path: [[0; 8]; 24], spent: now.spent.path(note::nullifier(&sk, 0)[0]) };
    let mut p1 = now.publics(s.all - AMOUNTS[1]);
    p1[PUB_TAG + 8..][..8].copy_from_slice(&rest.inputs[1].tag(1, 7));
    assert_eq!(verify(&prove(&rest, &p1, [4; 32]), &p1), Ok(()));
    // The second tree is walked from an empty leaf of somebody else.
    let foreign = trace(&rest, &p);
    let walk = |v: &mut [F]| {
        for r in ROW_ROOT + 1..N {
            v[r * WIDTH + LANE..][..E].copy_from_slice(&foreign.values[r * WIDTH + LANE..][..E]);
        }
    };
    run("an empty leaf of somebody else", &now.w, &p, &walk, &["first bit of spent"]);
    run("nf[0] of somebody else", &now.w, &p, &|v| {
        walk(v);
        (0..N).for_each(|r| v[r * WIDTH + LANE + X] = foreign.values[r * WIDTH + LANE + X]);
    }, &["nf[0] = nf"]);
}

#[test]
fn attacks_on_the_tag() {
    let s = sample(1);
    let all = s.publics(s.all);
    let mut w = s.w.clone();
    w.inputs[0].sk = junk(1);
    w.inputs[0].spent = s.spent.path(w.inputs[0].nullifier()[0]);
    let mut p = all;
    p[PUB_TAG..][..8].copy_from_slice(&w.inputs[0].tag(1, 7));
    check("a foreign note", &w, &p, &["root"]);
    let mut p = all;
    p[PUB_TAG] ^= 1;
    check("another tag", &s.w, &p, &["tag is public"]);
    // The slot of the tag is computed for something else: one more tag for the same note.
    let swap = |change: &dyn Fn(&mut Input), rows: usize| {
        let mut w = s.w.clone();
        change(&mut w.inputs[0]);
        let mut p = all;
        p[PUB_TAG..][..8].copy_from_slice(&w.inputs[0].tag(1, 7));
        let t = trace(&w, &p);
        (p, move |v: &mut [F]| {
            for r in 32..64 {
                v[r * WIDTH..][..rows].copy_from_slice(&t.values[r * WIDTH..][..rows]);
            }
        })
    };
    let (p, edit) = swap(&|x| x.sk = junk(1), E);
    run("a tag from another secret", &s.w, &p, &edit, &["sk of the owner", "sk of the tag"]);
    let (p, edit) = swap(&|x| x.index ^= 2, J);
    run("a tag with another index", &s.w, &p, &edit, &["tag domain"]);
    let (p, edit) = swap(&|x| x.index ^= 2, E);
    run("the index changes for the tag only", &s.w, &p, &edit, &["index is held", "tag domain"]);
    let mut w = s.w.clone();
    w.inputs[0].index |= 1 << 24;
    w.inputs[0].spent = s.spent.path(w.inputs[0].nullifier()[0]);
    let mut p = all;
    p[PUB_TAG..][..8].copy_from_slice(&w.inputs[0].tag(1, 7));
    check("an index longer than 24 bits", &w, &p, &["index used up"]);
    let good = trace(&s.w, &all);
    for (name, i, want) in [("another period", PUB_PERIOD, "tag domain"), ("another purpose", PUB_PURPOSE, "tag domain"), ("another root", PUB_ROOT, "root"), ("another spent root", PUB_SPENT, "spent root")] {
        let mut p = all;
        p[i] ^= 1;
        run(name, &s.w, &p, &|v| v.copy_from_slice(&good.values), &[want]);
    }
    // One note in two lanes: the proof is honest about each lane, and both tags are the same. The service refuses equal tags.
    let mut w = s.w.clone();
    w.inputs[3] = w.inputs[0].clone();
    let mut p = s.publics(s.all + AMOUNTS[0]);
    p[PUB_TAG + 24..][..8].copy_from_slice(&w.inputs[3].tag(1, 7));
    assert_eq!(verify(&prove(&w, &p, [8; 32]), &p), Ok(()));
    assert_eq!(p[PUB_TAG..][..8], p[PUB_TAG + 24..][..8]);
}

/// A field element below 2^31 - P has two 31-bit forms. The tree marks both, so a spent note has no second place.
#[test]
fn two_forms_of_one_place() {
    let first = |x: u32| places(&[x, 0, 0, 0, 0, 0, 0, 0]);
    let edge = ((1u64 << 31) - P) as u32;
    assert_eq!(first(5), vec![5, 5 + P as u32]);
    assert_eq!(first(edge - 1).len(), 2);
    assert_eq!(first(edge), vec![edge]);
    assert_eq!(first((P - 1) as u32), vec![(P - 1) as u32]);
    // A note whose nf[0] is small. We walk to the other form by hand.
    let mut s = sample(1);
    let (sk, rho) = (0..).map(|i| (junk(50_000 + i), junk(7))).find(|(sk, _)| note::nullifier(sk, s.tree.next)[0] < edge).unwrap();
    let index = s.tree.push(note::commitment(&note::partial(&note::owner(&sk), &rho), ASSET, 1000), junk(3));
    let place = note::nullifier(&sk, index)[0];
    let other = place + P as u32;
    let cheat = |s: &Sample| {
        let mut w = s.w.clone();
        for i in w.inputs.iter_mut().take(3) {
            i.spent = s.spent.path(i.nullifier()[0]);
            i.path = s.tree.path(i.index);
        }
        w.inputs[3] = Input { sk, rho, amount: 1000, index, path: s.tree.path(index), spent: s.spent.path(place) };
        let mut p = s.publics(s.all + 1000);
        p[PUB_TAG + 24..][..8].copy_from_slice(&w.inputs[3].tag(1, 7));
        let mut t = trace(&w, &p);
        let mut write = |slot: usize, a: &[u32; 8], b: &[u32; 8], j: u32| {
            let (l, r) = (a.map(F::from_u32), b.map(F::from_u32));
            for (row, x) in compression(&l, &r).iter().enumerate() {
                let o = &mut t.values[(slot * 32 + row) * WIDTH + 3 * LANE..][..E];
                o[S..S + 16].copy_from_slice(x);
                o[FF..FF + 8].copy_from_slice(&l);
                o[J] = F::from_u32(j);
            }
            compress(a, b)
        };
        let (path, mut own) = (s.spent.path(other), [0u32; 8]);
        for l in 0..SPENT_DEPTH {
            let j = other >> (l + 1);
            own = if (other >> l) & 1 == 1 { write(29 + l, &path[l], &own, j) } else { write(29 + l, &own, &path[l], j) };
        }
        for slot in 60..64 {
            own = write(slot, &own, &[0; 8], 0);
        }
        (names(&violations(&t, &p)), verify(&prove_trace(t, &p, [6; 32]), &p))
    };
    // This is why both are marked: with one place only a spent note passes.
    s.spent.mark(place);
    assert_eq!(cheat(&s), (BTreeSet::new(), Ok(())));
    s.spent.mark(other);
    assert_eq!(cheat(&s), (["spent root"].into(), Err(Error::Proof)));
}

#[test]
fn corrupted_proofs() {
    let s = sample(2);
    let p = s.publics(s.all);
    let proof = prove(&s.w, &p, [9; 32]);
    let n = AtomicUsize::new(0);
    each(proof.len() / 64, |k| {
        let mut m = proof.clone();
        m[k * 64 + k % 64] ^= 1 << (k % 8);
        // A panic is a refusal too: in the browser and in the service it is a wasm trap.
        assert!(std::panic::catch_unwind(|| verify(&m, &p)).map_or(true, |r| r.is_err()), "byte {}", k * 64 + k % 64);
        n.fetch_add(1, Ordering::Relaxed);
    });
    each(NUM_PUBLIC, |i| {
        let mut q = p;
        q[i] ^= 1;
        assert_eq!(verify(&proof, &q), Err(Error::Proof), "public {i}");
        q[i] = p[i] + P as u32;
        assert_eq!(verify(&proof, &q), Err(Error::NonCanonical));
    });
    assert_eq!(verify(&[proof.as_slice(), &[0]].concat(), &p), Err(Error::Format));
    for l in (0..proof.len()).step_by(4099) {
        assert!(verify(&proof[..l], &p).is_err());
    }
    println!("corrupted bytes rejected {}, public values {NUM_PUBLIC}", n.into_inner());
}

/// The verifier must not take the length of the trace from the prover: rows of a longer trace mean something else.
#[test]
fn another_length() {
    let s = sample(1);
    let p = s.publics(s.all);
    let one = trace(&s.w, &p).values;
    let proof = prove_trace(RowMajorMatrix::new([one.clone(), one].concat(), WIDTH), &p, [1; 32]);
    assert_eq!(verify(&proof, &p), Err(Error::Length));
}
