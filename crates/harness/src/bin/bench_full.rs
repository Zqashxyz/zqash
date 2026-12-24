//! Full exit transaction by set: verification, tree, nullifier, payout, closing the buffer (LiteSVM, mainnet features).
//! Plus the most expensive path: a ZEC exit that opens an order, both nullifiers funded beforehand by a stranger.
//! Degree 8 sets get a 256 KB heap, the others the usual 32 KB. The CU limit is lifted to see the price of sets that do not fit in 1.4M: they are marked.
//! Needs the bench build of the program.   cargo run --release --features bench-sets --bin bench_full -- [repeats]
use p3_field::{BasedVectorSpace, ExtensionField, TwoAdicField};
use solana_keypair::Keypair;
use solana_signer::Signer;
use zqash_core::note::to_bytes;
use zqash_core::params::{P1, P2, P3, Set};
use zqash_harness::chain::{CHUNK, Chain, Local};
use zqash_harness::client::*;
use zqash_harness::so;
use zqash_prover::P5;
use zqash_prover::air::F;

fn run<T: Set, X: ExtensionField<F> + TwoAdicField + BasedVectorSpace<F>>(name: &str, reps: usize) {
    let id = Keypair::new().pubkey();
    let mut l = Local::new(&so("bench"), id);
    l.svm = l.svm.with_compute_budget(solana_compute_budget::compute_budget::ComputeBudget { compute_unit_limit: 20_000_000, heap_size: if T::C.ext == 8 { 262_144 } else { 32_768 }, ..solana_compute_budget::compute_budget::ComputeBudget::new_with_defaults(false) });
    l.svm.add_program_from_file(id, so("bench")).unwrap();
    let me = l.fund(100_000_000_000);
    let (mut p, _) = Pool::create(&mut l, id, &me, &Config::default()).expect("init");
    let (mut cu, mut len) = (vec![], vec![]);
    for _ in 0..reps {
        let a = p.deposit(&mut l, &me, None, SOL, 2_000_000_000).expect("deposit").0;
        let b = p.deposit(&mut l, &me, None, SOL, 1_000_000_000).expect("deposit").0;
        let mut s = p.spend(&[a, b], &[Note::new(SOL, 1_995_000_000)], 1, SOL, 1_000_000_000, 5_000_000, Keypair::new().pubkey(), me.pubkey());
        s.params = T::C.id;
        let proof = s.prove_with::<T, X>();
        len.push(proof.len());
        let buf = upload(&mut l, id, &me, &proof);
        match l.send(&[p.transact_ix(&s, buf, SYS)], &[&me]) {
            Ok(d) => {
                cu.push(d.cu);
                p.track(s.cm[0], s.cm[1]);
            }
            Err(e) => return println!("{name}: bytes {}, FAILED: code {:?}, {} CU, {}\n{:?}", len[0], e.code, e.cu, e.text, e.logs),
        }
    }
    // Order.
    let (zec, src, fee_token) = (Keypair::new().pubkey(), Keypair::new().pubkey(), Keypair::new().pubkey());
    l.put(zec, TOKEN, mint_account(1 << 60, 8));
    l.put(src, TOKEN, token_account(&zec, &me.pubkey(), 1 << 50));
    l.put(fee_token, TOKEN, token_account(&zec, &me.pubkey(), 0));
    p.add_asset(&mut l, &me, zec, 1 << 50).expect("asset");
    let mut ord = vec![];
    for _ in 0..reps {
        let a = p.deposit(&mut l, &me, Some(src), ZEC, 2_000_000_000).expect("deposit").0;
        let b = p.deposit(&mut l, &me, Some(src), ZEC, 1_000_000_000).expect("deposit").0;
        let mut s = p.spend(&[a, b], &[Note::new(ZEC, 1_999_999_000)], 2, ZEC, 1_000_000_000, 1000, SYS, me.pubkey());
        s.params = T::C.id;
        let back = to_bytes(&Note::new(ZEC, 1).partial());
        s.ext = [&[1u8][..], &s.amount.to_le_bytes(), &1u64.to_le_bytes(), &(l.now() + 60).to_le_bytes(), &back, &back, &[3; 144]].concat();
        for nf in s.nf {
            let a = p.nf_address(&nf).0;
            l.send(&[transfer(me.pubkey(), a, 1_000_000)], &[&me]).unwrap();
        }
        let buf = upload(&mut l, id, &me, &s.prove_with::<T, X>());
        ord.push(l.send(&[p.transact_ix(&s, buf, fee_token)], &[&me]).expect("order").cu);
        p.track(s.cm[0], s.cm[1]);
    }
    let (lo, hi) = (*len.iter().min().unwrap(), *len.iter().max().unwrap());
    let r = |v: &[u64]| format!("{}..{}", v.iter().min().unwrap(), v.iter().max().unwrap());
    let fits = if ord.iter().chain(&cu).all(|c| *c < 1_400_000) { "in 1 tx" } else { "does NOT fit in 1.4M" };
    println!("{name}: bytes {lo}..{hi}, exit {} CU, order {} CU, {fits}, tx per operation {}", r(&cu), r(&ord), 2 + hi.div_ceil(CHUNK));
}
fn main() {
    let reps = std::env::args().nth(1).map_or(5, |x| x.parse().unwrap());
    run::<P1, P5>("P1", reps);
    run::<P2, P5>("P2", reps);
    run::<P3, P5>("P3", reps);
    #[cfg(feature = "bench-sets")]
    {
        use zqash_core::params::*;
        use zqash_prover::P8;
        run::<L4, P5>("L4", reps);
        run::<L5M110, P5>("L5M110", reps);
        run::<L4M110, P5>("L4M110", reps);
        run::<Q128, P8>("Q128", reps);
        run::<Q160, P8>("Q160", reps);
    }
}
