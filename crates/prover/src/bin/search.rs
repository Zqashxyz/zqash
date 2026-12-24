//! Minimum number of queries for a target of proven bits (both by Plonky3 and by BCHKS25), hashes not counted.
use p3_field::{ExtensionField, extension::BinomialExtensionField};
use zqash_core::params::Params;
use zqash_prover::air::F;
use zqash_prover::security::bits;
use zqash_prover::P5;

fn row<E: ExtensionField<F>>(ext: usize, log_blowup: usize, target: usize) {
    let find = (10..130).find_map(|queries| {
        let p = Params { id: 0, ext, log_blowup, queries, max_log_arity: 3, log_final: 5, pow_batch: 0, pow_commit: 0, pow_query: 20 };
        let b = bits::<E>(&p);
        (b.proven_ldr >= target && b.bchks25 >= target as f64).then_some((queries, b))
    });
    match find {
        Some((q, b)) => println!("{ext},{log_blowup},{target},{q},{},{:.1}", b.proven_ldr, b.bchks25),
        None => println!("{ext},{log_blowup},{target},not reachable,,"),
    }
}
fn main() {
    println!("ext,log_blowup,target,queries,Plonky3,BCHKS25");
    for target in [100, 110, 112, 114, 116, 120, 128, 160] {
        for lb in [4, 5, 6] {
            row::<P5>(5, lb, target);
            row::<BinomialExtensionField<F, 8>>(8, lb, target);
        }
    }
}
