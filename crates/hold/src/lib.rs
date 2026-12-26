//! Proof of holding: `air` is the circuit, proving and verification are unmodified Plonky3 0.8.0 (SHA-256, hiding FRI), hashes only.
//! Solana never sees this proof. Our service checks it, and the program could not take it: another circuit, other public values.
pub mod air;
pub mod testkit;

use bincode::Options;
use p3_air::BaseAir;
use p3_commit::ExtensionMmcs;
use p3_dft::Radix2DitParallel;
use p3_field::PrimeCharacteristicRing;
use p3_field::coset::TwoAdicMultiplicativeCoset;
use p3_fri::FriParameters;
use p3_matrix::dense::RowMajorMatrix;
use p3_security::fri::FriRegime;
use p3_security::grinding::GrindingSites;
use p3_sha256::Sha256;
use p3_uni_stark::{AirLayout, OpeningShape, Proof, ProvenSecurity, StarkSecurityParams};
use rand::SeedableRng;
use rand::rngs::StdRng;
use zqash_core::field::P;
use zqash_prover::air::F;
use zqash_prover::{Challenger, Compress, Config, Hash, P5, Pcs, ValMmcs};

use air::{HoldAir, LOG_N, NUM_PUBLIC, Witness, trace};

/// Low blowup: the proof goes to our service, not to the chain, so its size matters less than the time of a phone.
pub const LOG_BLOWUP: usize = 4;
pub const QUERIES: usize = 50;
pub const POW: usize = 20;
/// Random codewords per matrix (the Plonky3 minimum: the extension degree).
const RANDOM: usize = 5;
const MAX_PROOF: u64 = 1 << 20;

fn fri<M>(mmcs: M) -> FriParameters<M> {
    FriParameters { log_blowup: LOG_BLOWUP, log_final_poly_len: 5, max_log_arity: 3, num_queries: QUERIES, batch_proof_of_work_bits: 0, commit_proof_of_work_bits: 0, query_proof_of_work_bits: POW, mmcs }
}
fn config(seed: [u8; 32]) -> Config<P5> {
    let mut root = StdRng::from_seed(seed);
    let val = ValMmcs::new(Hash::new(Sha256), Compress::new(Sha256), 0, StdRng::from_rng(&mut root));
    let pcs = Pcs::<P5>::new(Radix2DitParallel::default(), val.clone(), fri(ExtensionMmcs::new(val)), RANDOM, StdRng::from_rng(&mut root));
    Config::new(pcs, Challenger::from_hasher(b"zqash/hold/v1".to_vec(), Sha256))
}
fn codec() -> impl Options {
    bincode::DefaultOptions::new().with_fixint_encoding().with_limit(MAX_PROOF).reject_trailing_bytes()
}
fn values(p: &[u32; NUM_PUBLIC]) -> Vec<F> {
    p.iter().map(|&x| F::from_u32(x)).collect()
}

/// `seed`: 32 bytes from a cryptographic generator, new for every proof. The witness is not checked.
pub fn prove(w: &Witness, publics: &[u32; NUM_PUBLIC], seed: [u8; 32]) -> Vec<u8> {
    prove_trace(trace(w, publics), publics, seed)
}
pub fn prove_trace(t: RowMajorMatrix<F>, publics: &[u32; NUM_PUBLIC], seed: [u8; 32]) -> Vec<u8> {
    codec().serialize(&p3_uni_stark::prove(&config(seed), &HoldAir::default(), t, &values(publics)).expect("prove")).expect("encode")
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum Error {
    Format = 1,
    NonCanonical = 2,
    /// The prover chose another trace length.
    Length = 3,
    Proof = 4,
}
pub fn verify(proof: &[u8], publics: &[u32; NUM_PUBLIC]) -> Result<(), Error> {
    if publics.iter().any(|&x| x as u64 >= P) {
        return Err(Error::NonCanonical);
    }
    let p: Proof<Config<P5>> = codec().deserialize(proof).map_err(|_| Error::Format)?;
    // The verifier of Plonky3 takes the length of the trace from the proof. Ours is fixed: the rows have their meaning.
    if p.degree_bits != LOG_N + 1 {
        return Err(Error::Length);
    }
    // The generator of the config only makes salts of a prover.
    p3_uni_stark::verify(&config([0; 32]), &HoldAir::default(), &p, &values(publics)).map_err(|_| Error::Proof)
}

/// Proven bits by the calculation of Plonky3 itself: list decoding, unique decoding.
pub fn proven_bits() -> (usize, usize) {
    let air = HoldAir::default();
    let q = fri(());
    let r = FriRegime { log_blowup: q.log_blowup, num_queries: q.num_queries, log_final_poly_len: q.log_final_poly_len, max_log_arity: q.max_log_arity, commit_pow_bits: 0, query_pow_bits: q.query_proof_of_work_bits };
    let layout = AirLayout { main_width: air.width(), num_public_values: air.num_public_values(), num_periodic_columns: air.num_periodic_columns(), ..Default::default() };
    let dom = TwoAdicMultiplicativeCoset::new(F::ONE, LOG_N).unwrap();
    let sp = StarkSecurityParams::from_air::<F, P5, HoldAir>(r, &air, layout, dom, 154, 512, 2, OpeningShape::hiding(RANDOM), GrindingSites { out_of_domain: 0, batch_combination: 0, lookup_challenge: 0 });
    let b = ProvenSecurity::compute_from_proof(LOG_N + 1, &sp);
    (b.list_decoding_bits, b.unique_decoding_bits)
}
