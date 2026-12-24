//! For every set: bits, time, size, our verifier against stock Plonky3.
use zqash_core::params::Set;
use zqash_prover::testkit::sample;
use p3_field::{BasedVectorSpace, ExtensionField, TwoAdicField};
use zqash_prover::air::F;
use zqash_prover::{P5, config, encode, prove_raw, security, verify_native};

fn run<T: Set, X: ExtensionField<F> + TwoAdicField + BasedVectorSpace<F>>(name: &str) {
    let c = T::C;
    println!("{name} {c:?}\n  {:?}", security::bits::<X>(&c));
    let (w, p) = sample(7);
    let t = std::time::Instant::now();
    let proof = prove_raw(&config::<X>(&c, [7; 32]), &Default::default(), &w, &p);
    let dt = t.elapsed();
    let pv: Vec<_> = p.iter().map(|&x| zqash_prover::field(x)).collect();
    let stock = p3_uni_stark::verify(&config::<X>(&c, [7; 32]), &zqash_prover::air::TransactAir::default(), &proof, &pv);
    let enc = encode::<X>(&c, T::SEEDS, &proof, &p);
    println!("  plonky3: {}, own verifier: {:?}, bytes {}, prover {dt:?}", stock.is_ok(), verify_native::<T>(&enc, &p), enc.len() * 4);
}
fn main() {
    let (w, p) = sample(7);
    let bad = zqash_prover::testkit::violations(&zqash_prover::air::trace(&w), &p);
    println!("violated in the honest trace: {:?}", &bad[..bad.len().min(20)]);
    use zqash_core::params::*;
    run::<P1, P5>("P1");
    run::<P2, P5>("P2");
    run::<P3, P5>("P3");
    #[cfg(feature = "bench-sets")]
    {
        run::<L4, P5>("L4");
        run::<L5M110, P5>("L5M110");
        run::<L4M110, P5>("L4M110");
        run::<Q128, zqash_prover::P8>("Q128");
        run::<Q160, zqash_prover::P8>("Q160");
    }
}
