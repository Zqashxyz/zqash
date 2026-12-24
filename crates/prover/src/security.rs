//! Security bits: the calculation of Plonky3 0.8.0 itself (`p3-security`) and an independent estimate by BCHKS25.
use p3_air::BaseAir;
use p3_field::coset::TwoAdicMultiplicativeCoset;
use p3_field::{ExtensionField, PrimeCharacteristicRing};
use p3_security::fri::FriRegime;
use p3_security::grinding::GrindingSites;
use p3_uni_stark::{AirLayout, ConjecturedSecurity, OpeningShape, ProvenSecurity, StarkSecurityParams};

use crate::air::{F, TransactAir};
use zqash_core::params::{LOG_N, Params};

#[derive(Debug, Clone, Copy)]
pub struct Bits {
    /// Proven, list decoding up to the Johnson bound.
    pub proven_ldr: usize,
    /// Proven, unique decoding.
    pub proven_udr: usize,
    /// "Random words" conjecture (ePrint 2025/2010).
    pub conjectured: usize,
    /// Candidate by BCHKS25, theorem 4.2 (formula taken from SECURITY.md of the starkraft project).
    pub bchks25: f64,
    pub constraints: usize,
    pub degree: usize,
    pub chunks: usize,
    pub batched: usize,
}

pub fn bits<E: ExtensionField<F>>(p: &Params) -> Bits {
    let air = TransactAir::default();
    let fri = FriRegime {
        log_blowup: p.log_blowup,
        num_queries: p.queries,
        log_final_poly_len: p.log_final,
        max_log_arity: p.max_log_arity,
        commit_pow_bits: p.pow_commit,
        query_pow_bits: p.pow_query,
    };
    let layout = AirLayout {
        main_width: air.width(),
        num_public_values: air.num_public_values(),
        num_periodic_columns: air.num_periodic_columns(),
        ..Default::default()
    };
    let dom = TwoAdicMultiplicativeCoset::new(F::ONE, LOG_N).unwrap();
    // log2(p) = 30.988, rounded down.
    let field = (30.988 * p.ext as f64).floor() as usize;
    let sp = StarkSecurityParams::from_air::<F, E, TransactAir>(
        fri,
        &air,
        layout,
        dom,
        field,
        // Hash strength is not the limit here: SHA-256 is counted separately in the report.
        512,
        2,
        OpeningShape::hiding(p.rnd()),
        GrindingSites { out_of_domain: 0, batch_combination: p.pow_batch, lookup_challenge: 0 },
    );
    let pr = ProvenSecurity::compute_from_proof(LOG_N + 1, &sp);
    Bits {
        proven_ldr: pr.list_decoding_bits,
        proven_udr: pr.unique_decoding_bits,
        conjectured: ConjecturedSecurity::compute_from_params(&sp, LOG_N + 1).security_bits,
        bchks25: bchks25(p, sp.num_batched_functions, sp.num_constraints, field as f64),
        constraints: sp.num_constraints,
        degree: sp.air_max_constraint_degree,
        chunks: sp.num_quotient_chunks,
        batched: sp.num_batched_functions,
    }
}

/// Minimum over rounds, maximum over multiplicity m: ALI, DEEP, batching, folding, queries.
fn bchks25(p: &Params, batched: usize, constraints: usize, field: f64) -> f64 {
    let rho = 2f64.powi(-(p.log_blowup as i32));
    let k = 2f64.powi(LOG_N as i32 + 1);
    let n = k / rho;
    let mut best = 0f64;
    for m in 1..200 {
        let m = m as f64;
        let mh = m + 0.5;
        let list = mh / rho.sqrt();
        let gamma = 1.0 - rho.sqrt() * (1.0 + 1.0 / (2.0 * m));
        if gamma <= 0.0 {
            continue;
        }
        let per_degree = (2.0 * mh.powi(5) + 3.0 * mh * gamma * rho) / (3.0 * rho.powf(1.5)) * n + mh / rho.sqrt();
        let batch = field + p.pow_batch as f64 - ((batched - 1) as f64 * per_degree).log2();
        let fold = field + p.pow_commit as f64 - (((1usize << p.max_log_arity) - 1) as f64 * per_degree).log2();
        let ali = field - (list * constraints as f64).log2();
        let deep = field - (list * list / 2.0 * (4.0 * k)).log2();
        let query = p.pow_query as f64 - p.queries as f64 * (1.0 - gamma).log2();
        best = best.max(batch.min(fold).min(ali).min(deep).min(query));
    }
    best
}
