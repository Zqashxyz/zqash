//! Zqash prover: unmodified Plonky3 0.8.0, SHA-256, hiding FRI.
pub mod air;
pub mod security;
pub mod testkit;

use std::collections::HashMap;

use p3_challenger::{CanObserve, HashChallenger, SerializingChallenger32};
use p3_commit::ExtensionMmcs;
use p3_dft::Radix2DitParallel;
use p3_field::extension::{BinomialExtensionField, QuinticTrinomialExtensionField};
use p3_field::{BasedVectorSpace, ExtensionField, PrimeCharacteristicRing, PrimeField32, TwoAdicField};
use p3_fri::{FriParameters, FriShape, HidingFriPcs, PcsShape, fold_schedule};
use p3_merkle_tree::MerkleTreeHidingMmcs;
use p3_sha256::Sha256;
use p3_symmetric::{CompressionFunctionFromHasher, SerializingHasher};
use p3_uni_stark::{Proof, StarkConfig, StarkShape};
use rand::SeedableRng;
use rand::rngs::StdRng;

use air::{Cells, F, TransactAir};
use zqash_core::Native;
use zqash_core::air::{CHUNKS, NUM_PUBLIC, WIDTH};
use zqash_core::params::{LOG_N, Params, SALT, Set};
use zqash_core::verifier::Profile;

pub type Hash = SerializingHasher<Sha256>;
pub type Compress = CompressionFunctionFromHasher<Sha256, 2, 32>;
pub type ValMmcs = MerkleTreeHidingMmcs<F, u8, Hash, Compress, StdRng, 2, 32, SALT>;
pub type ChMmcs<E> = ExtensionMmcs<F, E, ValMmcs>;
pub type Challenger = SerializingChallenger32<F, HashChallenger<u8, Sha256, 32>>;
pub type Pcs<E> = HidingFriPcs<F, Radix2DitParallel<F>, ValMmcs, ChMmcs<E>, StdRng>;
pub type Config<E> = StarkConfig<Pcs<E>, E, Challenger>;
pub type P5 = QuinticTrinomialExtensionField<F>;
/// Degree 8, for measurements only.
pub type P8 = BinomialExtensionField<F, 8>;

pub fn fri_params<M>(p: &Params, mmcs: M) -> FriParameters<M> {
    FriParameters {
        log_blowup: p.log_blowup,
        log_final_poly_len: p.log_final,
        max_log_arity: p.max_log_arity,
        num_queries: p.queries,
        batch_proof_of_work_bits: p.pow_batch,
        commit_proof_of_work_bits: p.pow_commit,
        query_proof_of_work_bits: p.pow_query,
        mmcs,
    }
}
pub fn config<E>(p: &Params, seed: [u8; 32]) -> Config<E>
where
    E: ExtensionField<F> + TwoAdicField,
{
    let mut root = StdRng::from_seed(seed);
    let val = ValMmcs::new(Hash::new(Sha256), Compress::new(Sha256), 0, StdRng::from_rng(&mut root));
    let fri = fri_params(p, ChMmcs::<E>::new(val.clone()));
    let pcs = Pcs::<E>::new(Radix2DitParallel::default(), val, fri, p.rnd(), StdRng::from_rng(&mut root));
    Config::new(pcs, Challenger::from_hasher(vec![], Sha256))
}

pub fn field(x: u32) -> F {
    F::from_u32(x)
}

/// Proof in the `zqash_core::verifier` format. The witness is not checked (needed for tests that cheat).
/// `seed`: 32 bytes from a cryptographic generator, new for every proof.
pub fn prove<T: Set, X>(w: &Cells, publics: &[u32; NUM_PUBLIC], seed: [u8; 32]) -> Vec<u32>
where
    X: ExtensionField<F> + TwoAdicField + BasedVectorSpace<F>,
{
    let p = T::C;
    encode::<X>(&p, T::SEEDS, &prove_raw(&config::<X>(&p, seed), &TransactAir::default(), w, publics), publics)
}
pub fn prove_raw<X>(cfg: &Config<X>, air: &TransactAir, w: &Cells, publics: &[u32; NUM_PUBLIC]) -> Proof<Config<X>>
where
    X: ExtensionField<F> + TwoAdicField + BasedVectorSpace<F>,
{
    let pv: Vec<F> = publics.iter().map(|&x| F::from_u32(x)).collect();
    p3_uni_stark::prove(cfg, air, air::trace(w), &pv).expect("prove")
}
pub fn verify_native<T: Set>(proof: &[u32], publics: &[u32; NUM_PUBLIC]) -> Result<(), zqash_core::verifier::Error> {
    zqash_core::verifier::verify::<T, Native>(proof, publics, &mut Profile::default())
}

fn put(out: &mut Vec<u32>, v: &[F]) {
    out.extend(v.iter().map(|x| x.to_unique_u32()));
}
fn put_e<E: BasedVectorSpace<F>>(out: &mut Vec<u32>, v: &[E]) {
    for x in v {
        put(out, x.as_basis_coefficients_slice());
    }
}
fn put_h(out: &mut Vec<u32>, h: &[u8; 32]) {
    out.extend(h.chunks(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())));
}

pub fn encode<E>(p: &Params, seeds: &[&[u8]; 3], proof: &Proof<Config<E>>, publics: &[u32; NUM_PUBLIC]) -> Vec<u32>
where
    E: ExtensionField<F> + TwoAdicField + BasedVectorSpace<F>,
{
    let mut o = Vec::new();
    let c = &proof.commitments;
    put_h(&mut o, &c.trace.roots()[0]);
    put_h(&mut o, &c.quotient_chunks.roots()[0]);
    put_h(&mut o, &c.random.as_ref().unwrap().roots()[0]);
    let v = &proof.opened_values;
    let (rv, fri) = &proof.opening_proof;
    put_e(&mut o, v.random.as_ref().unwrap());
    put_e(&mut o, &rv[0][0][0]);
    put_e(&mut o, &v.trace_local);
    put_e(&mut o, &rv[1][0][0]);
    put_e(&mut o, v.trace_next.as_ref().unwrap());
    put_e(&mut o, &rv[1][0][1]);
    for (i, q) in v.quotient_chunks.iter().enumerate() {
        put_e(&mut o, q);
        put_e(&mut o, &rv[2][i][0]);
    }
    if p.pow_batch > 0 {
        put(&mut o, &[fri.batch_pow_witness]);
    }
    for (l, r) in fri.commit_phase_commits.iter().enumerate() {
        put_h(&mut o, &r.roots()[0]);
        if p.pow_commit > 0 {
            put(&mut o, &[fri.commit_pow_witnesses[l]]);
        }
    }
    put_e(&mut o, &fri.final_poly);
    if p.pow_query > 0 {
        put(&mut o, &[fri.query_pow_witness]);
    }
    // Query indices are recovered with the same transcript.
    let idx = query_indices(p, seeds, &o, publics);
    let mut uniq: HashMap<u32, usize> = HashMap::new();
    for (q, &i) in idx.iter().enumerate() {
        uniq.entry(i).or_insert(q);
    }
    let mut sorted: Vec<u32> = uniq.keys().copied().collect();
    sorted.sort_unstable();
    for i in &sorted {
        let q = uniq[i];
        for b in &fri.input_openings {
            for (row, salt) in b.opened_values[q].iter().zip(&b.opening_proof.0[q]) {
                put(&mut o, row);
                put(&mut o, salt);
            }
        }
    }
    for b in &fri.input_openings {
        for h in &b.opening_proof.1.sibling_hashes {
            put_h(&mut o, h);
        }
    }
    let mut shift = 0;
    for (l, step) in fri.commit_phase_openings.iter().enumerate() {
        shift += p.arity(l);
        let mut last = None;
        for i in &sorted {
            if last == Some(i >> shift) {
                continue;
            }
            last = Some(i >> shift);
            let q = uniq[i];
            put_e(&mut o, &step.sibling_values[q]);
            put(&mut o, &step.opening_proof.0[q][0]);
        }
        for h in &step.opening_proof.1.sibling_hashes {
            put_h(&mut o, h);
        }
    }
    o
}

fn query_indices(p: &Params, s: &[&[u8]; 3], prefix: &[u32], publics: &[u32; NUM_PUBLIC]) -> Vec<u32> {
    use zqash_core::transcript::Transcript;
    use zqash_core::verifier::bytes;
    let mut t = Transcript::<Native>::new();
    t.observe(s[0]);
    t.observe(bytes(&prefix[..8]));
    let pm: Vec<u32> = publics.iter().map(|&x| F::from_u32(x).to_unique_u32()).collect();
    t.observe(bytes(&pm));
    let ext = |t: &mut Transcript<Native>| (0..p.ext).for_each(|_| { t.base(); });
    ext(&mut t);
    t.observe(bytes(&prefix[8..24]));
    ext(&mut t);
    let (sw, tw) = (p.ext + p.rnd(), WIDTH + p.rnd());
    let mut at = 24 + ((CHUNKS + 1) * sw + 2 * tw) * p.ext;
    t.observe(s[1]);
    t.observe(bytes(&prefix[24..at]));
    if p.pow_batch > 0 {
        assert!(t.check_pow(p.pow_batch, bytes(&prefix[at..at + 1])));
        at += 1;
    }
    ext(&mut t);
    t.observe(s[2]);
    for _ in 0..p.layers() {
        t.observe(bytes(&prefix[at..at + 8]));
        at += 8;
        if p.pow_commit > 0 {
            assert!(t.check_pow(p.pow_commit, bytes(&prefix[at..at + 1])));
            at += 1;
        }
        ext(&mut t);
    }
    let n = p.ext << p.log_final;
    t.observe(bytes(&prefix[at..at + n]));
    if p.pow_query > 0 {
        assert!(t.check_pow(p.pow_query, bytes(&prefix[at + n..at + n + 1])), "query pow");
    }
    (0..p.queries).map(|_| t.bits(p.log_h())).collect()
}

#[derive(Default)]
struct Rec(Vec<F>);
impl CanObserve<F> for Rec {
    fn observe(&mut self, v: F) {
        self.0.push(v);
    }
}
/// Constant transcript prefixes (Plonky3 domain separators) for a parameter set.
pub fn seeds<E: ExtensionField<F>>(p: &Params) -> [Vec<u8>; 3] {
    let by = |r: Rec| r.0.iter().flat_map(|x| x.to_unique_u32().to_le_bytes()).collect::<Vec<u8>>();
    let air = TransactAir::default();
    let mut a = Rec::default();
    StarkShape::new::<F, TransactAir>(&air, 0, LOG_N + 1, LOG_N, CHUNKS, true, 0).domain_separator::<F, E>().seed(&mut a);
    let (sw, tw) = (p.ext + p.rnd(), WIDTH + p.rnd());
    let mut b = Rec::default();
    PcsShape { claimed_evaluation_counts: vec![vec![vec![sw]], vec![vec![tw, tw]], vec![vec![sw]; CHUNKS]], batch_pow_bits: p.pow_batch }
        .domain_separator::<F, E>()
        .seed(&mut b);
    let arities = fold_schedule(&[p.log_h()], p.log_blowup + p.log_final, p.max_log_arity);
    assert_eq!(arities, (0..p.layers()).map(|l| p.arity(l)).collect::<Vec<_>>());
    let mut c = Rec::default();
    FriShape::with_schedule(&fri_params(p, ()), arities, p.log_h()).domain_separator::<F, E>().seed(&mut c);
    [by(a), by(b), by(c)]
}
