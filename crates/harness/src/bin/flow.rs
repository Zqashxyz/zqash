//! Full path on a real node: deposit, internal transfer, exit to an empty address, rejections.
//!   flow <rpc-url> <program-id> <key folder> <pool number> <cluster> [report.json]
//! The folder needs <cluster>-deployer.json. <cluster>-user.json and <cluster>-relayer.json are created by the tool, the rest goes back to the payer at the end.
use std::path::Path;
use std::time::Instant;

use serde_json::json;
use solana_address::Address;
use solana_keypair::Keypair;
use solana_signer::Signer;
use zqash_harness::chain::{Chain, Rpc, Sent};
use zqash_harness::client::*;

fn key(dir: &Path, name: &str) -> Keypair {
    use std::os::unix::fs::OpenOptionsExt;
    let p = dir.join(format!("{name}.json"));
    if !p.exists() {
        let k = Keypair::new();
        let f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&p).unwrap();
        serde_json::to_writer(f, &k.to_bytes().to_vec()).unwrap();
        return k;
    }
    let v: Vec<u8> = serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
    Keypair::try_from(&v[..]).unwrap()
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let id = Address::new_from_array(bs58::decode(&a[2]).into_vec().unwrap().try_into().unwrap());
    let dir = Path::new(&a[3]);
    let payer = key(dir, &format!("{}-deployer", a[5]));
    let (user, relayer) = (key(dir, &format!("{}-user", a[5])), key(dir, &format!("{}-relayer", a[5])));
    let mut l = Rpc::new(&a[1], payer.insecure_clone());
    let mut log = vec![];
    let start = l.balance(&payer.pubkey());
    let mut note = |name: &str, r: Sent| {
        let (sig, cu, code) = match &r {
            Ok(d) => (d.sig.clone(), d.cu, None),
            Err(e) => (e.text.rsplit(' ').next().unwrap().to_string(), e.cu, e.code),
        };
        println!("{name}: {} {cu} CU {sig}", code.map_or("passed".into(), |c| format!("REJECTED code {c}")));
        log.push(json!({"step": name, "tx": sig, "cu": cu, "error": code}));
        r
    };
    let c = Config { pool_id: a[4].parse().unwrap(), cap: 50_000_000_000, min_deposit: 1_000_000, treasury: payer.pubkey(), ..Default::default() };
    let (mut p, d) = Pool::create(&mut l, id, &payer, &c).expect("init");
    note("create pool", Ok(d)).unwrap();
    println!("program {id}\npool {}\ntree {}\nSOL vault {}", p.pool, p.tree, p.vault(SOL));
    let buffer_rent = l.rent(85_000);
    for (k, need) in [(&user, 210_000_000), (&relayer, buffer_rent + 20_000_000)] {
        let have = l.balance(&k.pubkey());
        if have < need {
            l.send(&[transfer(payer.pubkey(), k.pubkey(), need - have)], &[&payer]).expect("fund");
        }
    }

    // Deposit.
    let (n, d) = p.deposit(&mut l, &user, None, SOL, 200_000_000).expect("deposit");
    note("deposit 0.2 SOL", Ok(d)).unwrap();

    // Internal transfer.
    let (x, y) = (Note::new(SOL, 150_000_000), Note::new(SOL, 50_000_000));
    let s = p.spend(&[n], &[x, y], 0, 0, 0, 0, SYS, relayer.pubkey());
    let at = p.notes.next;
    let r = p.transact(&mut l, &relayer, &s, SYS);
    note("internal transfer", r).expect("transfer");
    let (x, y) = (x.at(at), y.at(at + 1));

    // Exit to an empty address, two inputs, the change stays hidden.
    let to = Keypair::new().pubkey();
    assert_eq!(l.balance(&to), 0);
    let change = Note::new(SOL, 200_000_000 - 100_000_000 - 1_000_000);
    let s = p.spend(&[x, y], &[change], 1, SOL, 100_000_000, 1_000_000, to, relayer.pubkey());
    let t = Instant::now();
    let proof = s.prove();
    println!("proof: {} bytes, {:?} on this machine", proof.len(), t.elapsed());
    let before = l.balance(&relayer.pubkey());
    let buf = upload(&mut l, id, &relayer, &proof);
    let deposit = l.balance(&buf);
    println!("upload: {} tx, buffer rent deposit {deposit}", 1 + proof.len().div_ceil(zqash_harness::chain::CHUNK));
    // Before the honest exit: a swapped recipient with the same proof.
    let mut bad = s.clone();
    bad.recipient = Keypair::new().pubkey();
    let r = l.send(&[p.transact_ix(&bad, buf, SYS)], &[&relayer]);
    assert!(note("wrong recipient", r).is_err());
    let r = l.send(&[write_ix(id, buf, relayer.pubkey(), 30_000, &[proof[30_000] ^ 1])], &[&relayer]);
    r.expect("write");
    let r = l.send(&[p.transact_ix(&s, buf, SYS)], &[&relayer]);
    assert!(note("forged proof (1 bit)", r).is_err());
    l.send(&[write_ix(id, buf, relayer.pubkey(), 30_000, &[proof[30_000]])], &[&relayer]).expect("write");
    let r = l.send(&[p.transact_ix(&s, buf, SYS)], &[&relayer]);
    note("exit of 0.1 SOL to an empty address", r).expect("withdraw");
    let at = p.track(s.cm[0], s.cm[1]);
    let change = change.at(at);
    assert_eq!(l.balance(&to), 100_000_000);
    println!("recipient {to}: 0.1 SOL\nrelayer for the exit: {:+} lamports (including two rejections)", l.balance(&relayer.pubkey()) as i64 - before as i64);

    // Replay: the same proof and a new honest one for the same note.
    let buf = upload(&mut l, id, &relayer, &proof);
    let r = l.send(&[p.transact_ix(&s, buf, SYS)], &[&relayer]);
    assert_eq!(note("replay of the same spend", r).unwrap_err().code, Some(102));
    l.send(&[ix(id, 10, &[], vec![w(buf), ws(relayer.pubkey())])], &[&relayer]).expect("close");
    let s = p.spend(&[x], &[], 1, SOL, 150_000_000, 0, to, relayer.pubkey());
    let buf = upload(&mut l, id, &relayer, &s.prove());
    let r = l.send(&[p.transact_ix(&s, buf, SYS)], &[&relayer]);
    assert_eq!(note("new proof for a spent note", r).unwrap_err().code, Some(102));
    l.send(&[ix(id, 10, &[], vec![w(buf), ws(relayer.pubkey())])], &[&relayer]).expect("close");

    // Everything hidden goes back, then the leftovers.
    let mut s = p.spend(&[change], &[], 1, SOL, change.amount, 0, payer.pubkey(), relayer.pubkey());
    s.params = 2;
    let r = p.transact(&mut l, &relayer, &s, SYS);
    note("withdraw all the change, set 2 (phone)", r).expect("rest");
    for k in [&user, &relayer] {
        let b = l.balance(&k.pubkey());
        l.send(&[transfer(k.pubkey(), payer.pubkey(), b - 5000)], &[k]).expect("sweep");
    }
    let end = l.balance(&payer.pubkey());
    println!("payer balance changed by {} lamports (0.1 SOL at the recipient, rent of the pool and nullifiers, fees)", end as i64 - start as i64);
    if let Some(out) = a.get(6) {
        let j = json!({"program": id.to_string(), "pool": p.pool.to_string(), "tree": p.tree.to_string(), "sol_vault": p.vault(SOL).to_string(), "recipient": to.to_string(), "genesis": bs58::encode(p.cluster).into_string(), "steps": log});
        std::fs::write(out, serde_json::to_string_pretty(&j).unwrap()).unwrap();
    }
}
