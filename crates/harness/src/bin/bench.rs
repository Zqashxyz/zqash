//! Verification CU by set (LiteSVM with the mainnet feature set, 1.4M limit). Needs the bench and profile builds.
//!   cargo run --release --features bench-sets --bin bench -- [repeats]
use solana_keypair::Keypair;
use solana_signer::Signer;
use zqash_core::params::Set;
use zqash_harness::chain::{Chain, Local};
use zqash_harness::client::{ix, r, random32, words};
use zqash_harness::so;
use zqash_prover::testkit::sample;
use zqash_prover::{P5, prove};

fn run<T: Set>(name: &str, reps: usize) {
    let c = T::C;
    let id = Keypair::new().pubkey();
    for build in ["bench", "profile"] {
        let (mut cu, mut len, mut parts) = (vec![], vec![], vec![[0u64; 6]; 0]);
        for k in 0..reps {
            let mut l = Local::new(&so(build), id);
            if build == "profile" {
                // Needs the sol_log_compute_units syscall, mainnet has it too.
                l.svm = l.svm.with_mainnet_features();
            }
            let payer = l.fund(10_000_000_000);
            let (w, p) = sample(k as u32 + 1);
            let proof = words(&prove::<T, P5>(&w, &p, random32()));
            let buf = Keypair::new().pubkey();
            let mut d = vec![0u8; 64];
            d.extend_from_slice(&proof);
            l.put(buf, id, d);
            match l.send(&[ix(id, 200, &[&[c.id], &words(&p)], vec![r(buf)])], &[&payer]) {
                Ok(m) => {
                    cu.push(m.cu);
                    // Labels in the order of Host::cu() calls: t0..t6, per FRI layer ta, tb, tc, then t7 and the end.
                    let v: Vec<u64> = m.logs.iter().filter_map(|x| x.strip_prefix("Program consumption: ")?.split(' ').next()?.parse().ok()).collect();
                    if !v.is_empty() {
                        let ls = c.layers();
                        let d = |i: usize| v[i] - v[i + 1] - 100;
                        let (mut merkle, mut fri) = (d(5), d(7 + 3 * ls));
                        for l in 0..ls {
                            fri += d(7 + 3 * l);
                            merkle += d(8 + 3 * l);
                        }
                        parts.push([d(0), d(2), d(1) + d(3), d(4), merkle, fri]);
                    }
                }
                Err(e) => println!("  {name} ERROR {:?} {}", e.code, e.text),
            }
            len.push(proof.len());
        }
        if build == "bench" {
            println!("{name}: bytes {:?}..{:?}, CU {:?}..{:?}", len.iter().min().unwrap(), len.iter().max().unwrap(), cu.iter().min(), cu.iter().max());
        } else if !parts.is_empty() {
            let a: Vec<u64> = (0..6).map(|i| parts.iter().map(|p| p[i]).sum::<u64>() / parts.len() as u64).collect();
            println!("  transcript {} | constraints {} | DEEP {} | leaves {} | Merkle {} | FRI {}", a[0], a[1], a[2], a[3], a[4], a[5]);
        }
    }
}
fn main() {
    let reps = std::env::args().nth(1).map_or(3, |x| x.parse().unwrap());
    use zqash_core::params::*;
    run::<P1>("P1", reps);
    run::<P2>("P2", reps);
    run::<P3>("P3", reps);
    #[cfg(feature = "bench-sets")]
    {
        run::<L4>("L4", reps);
    }
}
