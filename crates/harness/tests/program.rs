//! The whole program in LiteSVM (mainnet features): honest paths and attacks. Build: scripts/build-program.sh.
use solana_address::Address;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_signer::Signer;
use zqash_core::air::DEPTH;
use zqash_core::note::{CT_LEN, commitment, to_bytes};
use zqash_harness::chain::{Chain, Local, Sent, tx_size};
use zqash_harness::client::*;
use zqash_harness::so;
use zqash_prover::testkit::Tree;

const GOLD: u64 = 1_000_000_000;

struct Env {
    l: Local,
    admin: Keypair,
    user: Keypair,
    relayer: Keypair,
    p: Pool,
    zec: Address,
    user_zec: Address,
    relayer_zec: Address,
}
fn env_with(c: Config) -> Env {
    let id = Keypair::new().pubkey();
    let mut l = Local::new(&so("deploy"), id);
    let [admin, user, relayer] = [0; 3].map(|_| l.fund(1000 * GOLD));
    let (mut p, _) = Pool::create(&mut l, id, &admin, &c).expect("init");
    let zec = Keypair::new().pubkey();
    l.put(zec, TOKEN, mint_account(1 << 60, 8));
    p.add_asset(&mut l, &admin, zec, 1 << 50).expect("asset");
    let mut tok = |who: &Keypair, n| {
        let a = Keypair::new().pubkey();
        l.put(a, TOKEN, token_account(&zec, &who.pubkey(), n));
        a
    };
    let (user_zec, relayer_zec) = (tok(&user, 1 << 50), tok(&relayer, 0));
    Env { l, admin, user, relayer, p, zec, user_zec, relayer_zec }
}
fn env() -> Env {
    env_with(Config::default())
}
impl Env {
    fn sol(&mut self, amount: u64) -> Note {
        self.p.deposit(&mut self.l, &self.user, None, SOL, amount).expect("deposit").0
    }
    fn zec(&mut self, amount: u64) -> Note {
        self.p.deposit(&mut self.l, &self.user, Some(self.user_zec), ZEC, amount).expect("deposit").0
    }
    /// A normal SOL exit with change.
    fn exit(&mut self, n: Note, amount: u64, fee: u64) -> Spend {
        let change = Note::new(n.asset, n.amount - amount - fee);
        let to = Keypair::new().pubkey();
        self.p.spend(&[n], &[change], 1, n.asset, amount, fee, to, self.relayer.pubkey())
    }
    fn go(&mut self, s: &Spend) -> Sent {
        self.p.transact(&mut self.l, &self.relayer, s, self.relayer_zec)
    }
    fn total(&mut self, asset: u32) -> u64 {
        let d = self.l.data(&self.p.pool).unwrap();
        let at = 256 + 96 * (asset as usize - 1) + 32;
        u64::from_le_bytes(d[at..at + 8].try_into().unwrap())
    }
    /// The root, leaf index and root number on chain equal the off-chain tree.
    fn check_tree(&mut self) {
        let d = self.l.data(&self.p.tree).unwrap();
        let u = |at: usize| u64::from_le_bytes(d[at..at + 8].try_into().unwrap());
        assert_eq!((u(40), u(48)), (self.p.notes.next as u64, self.p.seq));
        let at = TREE_HEAD + 32 * (self.p.seq % u(56)) as usize;
        assert_eq!(d[at..at + 32], to_bytes(&self.p.notes.root()));
    }
}
fn code(r: Sent) -> Option<u32> {
    match r {
        Ok(d) => panic!("passed: {}", d.sig),
        Err(e) => {
            if e.code.is_none() {
                println!("    no code: {}", e.text);
            }
            e.code
        }
    }
}
fn event(logs: &[String], kind: u8) -> Vec<u8> {
    use base64::Engine;
    logs.iter()
        .filter_map(|l| base64::engine::general_purpose::STANDARD.decode(l.strip_prefix("Program data: ")?).ok())
        .find(|b| b[..4] == [b'Z', b'Q', b'1', kind])
        .expect("event")
}

#[test]
fn honest_paths() {
    let mut e = env();
    let a = e.sol(5 * GOLD);
    let b = e.sol(2 * GOLD);
    let before = e.l.balance(&e.relayer.pubkey());

    // Internal transfer: 5 + 2 into 6.5 + 0.5, asset and amount are not visible from outside.
    let (x, y) = (Note::new(SOL, 6_500_000_000), Note::new(SOL, 500_000_000));
    let s = e.p.spend(&[a, b], &[x, y], 0, 0, 0, 0, SYS, e.relayer.pubkey());
    let i = e.p.notes.next;
    let d = e.go(&s).unwrap();
    println!("internal transfer: {} CU", d.cu);
    let ev = event(&d.logs, 2);
    assert_eq!(ev[84], 0);
    assert_eq!(ev[85], 0, "asset is hidden");
    let (x, y) = (x.at(i), y.at(i + 1));
    e.check_tree();

    // Exit to an empty address.
    let s = e.exit(x, 3 * GOLD, 5_000_000);
    let change = s.witness.outputs[0].amount;
    let d = e.go(&s).unwrap();
    println!("SOL exit: {} CU", d.cu);
    assert_eq!(e.l.balance(&s.recipient), 3 * GOLD);
    assert_eq!(e.total(SOL), 7 * GOLD - 3 * GOLD - 5_000_000);
    assert_eq!(change, 3_495_000_000);
    e.check_tree();
    // The relayer spent only the rent of four nullifiers and the network fees.
    let spent = before + 5_000_000 - e.l.balance(&e.relayer.pubkey());
    println!("relayer for two operations: {spent} lamports, of them rent {}", 4 * e.l.rent(0));

    // Set 2 (phone): same path, another proof.
    let m = e.sol(2 * GOLD);
    let mut s = e.exit(m, GOLD, 5_000_000);
    s.params = 2;
    let d = e.go(&s).unwrap();
    println!("SOL exit, set 2: {} CU", d.cu);
    assert_eq!(e.l.balance(&s.recipient), GOLD);
    e.check_tree();

    // Everything to the end, one input, no change and no fee. No relayer needed: the owner sends it.
    let s = e.p.spend(&[y], &[], 1, SOL, y.amount, 0, Keypair::new().pubkey(), e.user.pubkey());
    e.p.transact(&mut e.l, &e.user, &s, SYS).unwrap();
    assert_eq!(e.l.balance(&s.recipient), y.amount);

    // ZEC.
    let z = e.zec(3_00000000);
    let mut s = e.exit(z, 1_00000000, 1000);
    let to = Keypair::new().pubkey();
    let mint = e.zec;
    e.l.put(to, TOKEN, token_account(&mint, &Keypair::new().pubkey(), 0));
    s.recipient = to;
    let d = e.go(&s).unwrap();
    println!("ZEC exit: {} CU", d.cu);
    assert_eq!(token_amount(&mut e.l, &to), 1_00000000);
    assert_eq!(token_amount(&mut e.l, &e.relayer_zec), 1000);
    assert_eq!(e.total(ZEC), 3_00000000 - 1_00000000 - 1000);
    e.check_tree();
    println!("exit tx size: {} bytes", tx_size(&[e.p.transact_ix(&s, to, to)], &[&e.relayer]));
}

#[test]
fn deposits() {
    let mut e = env();
    let n = Note::new(SOL, GOLD);
    let who = e.l.fund(GOLD + 5000);
    let d = e.l.send(&[e.p.deposit_ix(who.pubkey(), None, None, &n, 0)], &[&who]).unwrap();
    println!("deposit: {} CU", d.cu);
    // The wallet deposited everything down to zero.
    assert_eq!(e.l.balance(&who.pubkey()), 0);
    let i = e.p.track(n.cm(), [0; 8]);
    let ev = event(&d.logs, 1);
    assert_eq!(ev[36..44], (i as u64).to_le_bytes());
    assert_eq!(ev[133..165], to_bytes(&n.cm()));
    e.check_tree();
    // 700 deposits in a row: roots match, the root ring went past 512.
    let mut cu = vec![];
    for k in 0..700 {
        let (_, d) = e.p.deposit(&mut e.l, &e.user, None, SOL, 1000 + k).unwrap();
        cu.push(d.cu);
        e.check_tree();
    }
    println!("700 deposits: {:?}..{:?} CU", cu.iter().min().unwrap(), cu.iter().max().unwrap());

    let user = e.user.insecure_clone();
    let dep = |e: &mut Env, n: Note, fee: u64| e.l.send(&[e.p.deposit_ix(user.pubkey(), None, None, &n, fee)], &[&user]);
    assert_eq!(code(dep(&mut e, Note::new(SOL, 999), 0)), Some(109), "below the minimum");
    assert_eq!(code(dep(&mut e, Note::new(SOL, 0), 0)), Some(109), "zero");
    assert_eq!(code(dep(&mut e, Note::new(SOL, u64::MAX), 1)), Some(109), "overflow");
    assert_eq!(code(dep(&mut e, Note::new(SOL, 1_000_000_000_000), 0)), Some(108), "pool cap");
    // Non-canonical partial.
    let mut ix = e.p.deposit_ix(user.pubkey(), None, None, &Note::new(SOL, GOLD), 0);
    ix.data[18..22].copy_from_slice(&(zqash_core::field::P as u32).to_le_bytes());
    assert_eq!(code(e.l.send(&[ix], &[&user])), Some(104));
    // An asset that does not exist; a vault of another asset.
    let mut ix = e.p.deposit_ix(user.pubkey(), None, None, &Note::new(SOL, GOLD), 0);
    ix.data[1] = 3;
    assert_eq!(code(e.l.send(&[ix.clone()], &[&user])), Some(110));
    ix.data[1] = ZEC as u8;
    assert_eq!(code(e.l.send(&[ix], &[&user])), Some(100), "SOL vault passed off as ZEC");
    // Deposit "ZEC" with a foreign token.
    let fake = Keypair::new().pubkey();
    e.l.put(fake, TOKEN, mint_account(1 << 60, 8));
    let src = Keypair::new().pubkey();
    e.l.put(src, TOKEN, token_account(&fake, &user.pubkey(), 1 << 40));
    let ix = e.p.deposit_ix(user.pubkey(), Some(src), None, &Note::new(ZEC, GOLD), 0);
    assert!(e.l.send(&[ix], &[&user]).is_err(), "another mint");
    // Foreign vault, foreign tree, no depositor signature.
    let mut ix = e.p.deposit_ix(user.pubkey(), None, None, &Note::new(SOL, GOLD), 0);
    ix.accounts[3].pubkey = Keypair::new().pubkey();
    assert_eq!(code(e.l.send(&[ix], &[&user])), Some(100));
    let mut ix = e.p.deposit_ix(user.pubkey(), None, None, &Note::new(SOL, GOLD), 0);
    ix.accounts[1].pubkey = Keypair::new().pubkey();
    assert_eq!(code(e.l.send(&[ix], &[&user])), Some(100));
    let mut ix = e.p.deposit_ix(e.admin.pubkey(), None, None, &Note::new(SOL, GOLD), 0);
    ix.accounts[2].is_signer = false;
    assert_eq!(code(e.l.send(&[ix], &[&user])), Some(105));
    e.check_tree();
}

/// Every public field: a foreign value with the same proof.
#[test]
fn stolen_or_changed_proof() {
    let mut e = env();
    let n = e.sol(5 * GOLD);
    e.sol(3 * GOLD);
    let s = e.exit(n, 2 * GOLD, 5_000_000);
    let proof = s.prove();
    let relayer = e.relayer.insecure_clone();
    let buf = upload(&mut e.l, e.p.id, &relayer, &proof);
    let rz = e.relayer_zec;
    let ok = [3, 5]; // another statement: other challenges, grinding or constraints fail
    let reject = |e: &mut Env, name: &str, ix: Instruction, by: &Keypair, want: &[u32]| {
        let c = code(e.l.send(&[ix], &[by]));
        println!("rejected [{name}]: code {c:?}");
        assert!(c.is_some_and(|c| want.contains(&c)), "{name}: {c:?}");
    };
    let t = s.clone();
    let with = |f: &dyn Fn(&mut Spend)| {
        let mut x = t.clone();
        f(&mut x);
        x
    };
    let base = e.p.transact_ix(&s, buf, rz);
    let x = e.p.transact_ix(&with(&|s| s.recipient = Keypair::new().pubkey()), buf, rz);
    reject(&mut e, "wrong recipient", x, &relayer, &ok);
    let x = e.p.transact_ix(&with(&|s| s.amount += 1), buf, rz);
    reject(&mut e, "larger amount", x, &relayer, &ok);
    let x = e.p.transact_ix(&with(&|s| { s.amount -= 1_000_000; s.fee += 1_000_000 }), buf, rz);
    reject(&mut e, "larger fee at the expense of the recipient", x, &relayer, &ok);
    let x = e.p.transact_ix(&with(&|s| { s.amount = u64::MAX; s.fee = 2 }), buf, rz);
    reject(&mut e, "amount plus fee over 2^64", x, &relayer, &[109]);
    let x = e.p.transact_ix(&with(&|s| s.seq -= 1), buf, rz);
    reject(&mut e, "another valid root", x, &relayer, &ok);
    let x = e.p.transact_ix(&with(&|s| s.seq += 1), buf, rz);
    reject(&mut e, "root from the future", x, &relayer, &[101]);
    for k in 0..2 {
        let x = e.p.transact_ix(&with(&|s| s.nf[k][0] ^= 1), buf, rz);
        reject(&mut e, "another nullifier", x, &relayer, &ok);
        let x = e.p.transact_ix(&with(&|s| s.cm[k] = Note::new(SOL, 100 * GOLD).cm()), buf, rz);
        reject(&mut e, "swapped output", x, &relayer, &ok);
    }
    let x = e.p.transact_ix(&with(&|s| s.nf[1] = s.nf[0]), buf, rz);
    reject(&mut e, "equal nullifiers", x, &relayer, &[113]);
    let x = e.p.transact_ix(&with(&|s| s.cts[100] ^= 1), buf, rz);
    reject(&mut e, "swapped ciphertext", x, &relayer, &ok);
    let x = e.p.transact_ix(&with(&|s| s.params = 3), buf, rz);
    reject(&mut e, "unknown parameter set", x, &relayer, &[112]);
    let x = e.p.transact_ix(&with(&|s| s.params = 2), buf, rz);
    reject(&mut e, "set 1 proof passed off as set 2", x, &relayer, &(1..=12).collect::<Vec<_>>());
    // Non-canonical nullifier: same field elements, other bytes, another PDA.
    let mut x = base.clone();
    let v = u32::from_le_bytes(x.data[30..34].try_into().unwrap()) as u64 + zqash_core::field::P;
    if v < 1 << 32 {
        x.data[30..34].copy_from_slice(&(v as u32).to_le_bytes());
        reject(&mut e, "non-canonical nullifier", x, &relayer, &[104]);
    }
    let mut x = base.clone();
    x.data[86..90].copy_from_slice(&[0xff; 4]);
    reject(&mut e, "non-canonical data", x, &relayer, &[104]);

    // Asset swap: withdraw the same amount of ZEC.
    e.zec(9 * GOLD);
    let mut z = with(&|s| s.asset = ZEC);
    z.recipient = e.user_zec;
    let x = e.p.transact_ix(&z, buf, rz);
    reject(&mut e, "SOL proof used for ZEC", x, &relayer, &ok);

    // Foreign relayer: a copy of the proof and a foreign buffer.
    let thief = e.l.fund(10 * GOLD);
    let copy = upload(&mut e.l, e.p.id, &thief, &proof);
    let x = e.p.transact_ix(&with(&|s| s.relayer = thief.pubkey()), copy, rz);
    reject(&mut e, "foreign relayer with a copy of the proof", x, &thief, &ok);
    let x = e.p.transact_ix(&with(&|s| s.relayer = thief.pubkey()), buf, rz);
    reject(&mut e, "foreign relayer on our buffer", x, &thief, &[105]);
    let x = write_ix(e.p.id, buf, thief.pubkey(), 0, &[1; 8]);
    reject(&mut e, "write to a foreign buffer", x, &thief, &[105]);
    let x = ix(e.p.id, 10, &[], vec![w(buf), ws(thief.pubkey())]);
    reject(&mut e, "close a foreign buffer", x, &thief, &[105]);
    let x = ix(e.p.id, 8, &[], vec![w(buf), rs(thief.pubkey())]);
    reject(&mut e, "reopen a foreign buffer", x, &thief, &[111]);

    // Another pool of the same program: the same tree, other PDAs.
    let user = e.user.insecure_clone();
    let c = Config { pool_id: 7, ..Default::default() };
    let (mut p2, _) = Pool::create(&mut e.l, e.p.id, &user, &c).unwrap();
    for i in 0..2 {
        // The same leaves: same partial, same amount.
        let mut ix = p2.deposit_ix(user.pubkey(), None, None, &Note::new(SOL, if i == 0 { 5 * GOLD } else { 3 * GOLD }), 0);
        if i == 0 {
            ix.data[18..50].copy_from_slice(&to_bytes(&n.partial()));
        }
        e.l.send(&[ix], &[&user]).unwrap();
    }
    p2.notes = Tree::default();
    p2.notes.push(n.cm(), [0; 8]);
    p2.seq = 1;
    let mut s2 = s.clone();
    s2.seq = 1;
    let proof1 = { let mut a = s.clone(); a.seq = 1; a.root = p2.notes.root(); a.witness.inputs[0].path = p2.notes.path(0); a.prove() };
    let b2 = upload(&mut e.l, e.p.id, &relayer, &proof1);
    let x = p2.transact_ix(&s2, b2, rz);
    reject(&mut e, "another pool with the same root", x, &relayer, &ok);

    // A flipped bit in every section of the proof.
    let c = <zqash_core::params::P1 as zqash_core::params::Set>::C;
    let ood = (2 * (zqash_core::air::WIDTH + c.rnd()) + 9 * (c.ext + c.rnd())) * c.ext * 4;
    let fin = 96 + ood + 32 * c.layers();
    let leaves = fin + (20 << c.log_final) + 4;
    let parts = [
        ("trace root", 5),
        ("quotient root", 40),
        ("random root", 70),
        ("values at z", 96 + ood / 2),
        ("FRI root", 96 + ood + 10),
        ("final polynomial", fin + 50),
        ("grinding", leaves - 4),
        ("leaves", leaves + 100),
        ("tree paths", proof.len() / 2),
        ("FRI layers", proof.len() * 9 / 10),
        ("last byte", proof.len() - 1),
    ];
    for (name, at) in parts {
        let put = |v: u8| write_ix(t.id, buf, relayer.pubkey(), at, &[v]);
        e.l.send(&[put(proof[at] ^ 1)], &[&relayer]).unwrap();
        reject(&mut e, &format!("flipped bit, {name}"), base.clone(), &relayer, &(1..=12).collect::<Vec<_>>());
        e.l.send(&[put(proof[at])], &[&relayer]).unwrap();
    }

    // Swapped accounts.
    let swap = |i: usize, a: Address| {
        let mut x = base.clone();
        x.accounts[i].pubkey = a;
        x
    };
    let other = Keypair::new().pubkey();
    for (name, i, a, want) in [
        ("foreign pool", 0, p2.pool, vec![100]),
        ("foreign tree", 1, p2.tree, vec![100]),
        ("pool instead of the tree", 1, e.p.pool, vec![100]),
        ("empty buffer", 2, other, vec![100]),
        ("tree instead of the buffer", 2, e.p.tree, vec![100]),
        ("foreign vault", 7, p2.vault(SOL), vec![100]),
        ("ZEC vault", 7, e.p.vault(ZEC), vec![100]),
    ] {
        reject(&mut e, name, swap(i, a), &relayer, &want);
    }
    for i in [4, 5] {
        assert!(e.l.send(&[swap(i, other)], &[&relayer]).is_err(), "nullifier at a foreign address");
    }
    assert!(e.l.send(&[swap(4, base.accounts[5].pubkey)], &[&relayer]).is_err(), "nullifier 1 in place of 2");
    let mut x = base.clone();
    x.data.push(0);
    assert!(e.l.send(&[x], &[&relayer]).is_err(), "extra byte");

    // An honest spend passes after all the attacks, a replay does not.
    let before = e.l.balance(&s.recipient);
    e.l.send(&[base.clone()], &[&relayer]).expect("honest exit");
    e.p.track(s.cm[0], s.cm[1]);
    assert_eq!(e.l.balance(&s.recipient) - before, 2 * GOLD);
    let b3 = upload(&mut e.l, e.p.id, &relayer, &proof);
    let x = e.p.transact_ix(&s, b3, rz);
    reject(&mut e, "replay of the same spend", x, &relayer, &[102]);
    let again = e.exit(n, GOLD, 0);
    let c = code(e.go(&again));
    println!("rejected [new honest proof for a spent note]: code {c:?}");
    assert_eq!(c, Some(102));
    // A spent note in the second position.
    let m = e.sol(GOLD);
    let two = e.p.spend(&[m, n], &[Note::new(SOL, 5 * GOLD)], 1, SOL, GOLD, 0, other, relayer.pubkey());
    assert_eq!(code(e.go(&two)), Some(102));
    // One note on both inputs.
    let two = e.p.spend(&[m, m], &[Note::new(SOL, GOLD)], 1, SOL, GOLD, 0, other, relayer.pubkey());
    assert_eq!(code(e.go(&two)), Some(113));
    e.check_tree();
}

/// A proof for another network or another program.
#[test]
fn other_cluster_and_program() {
    let mut e = env();
    let n = e.sol(5 * GOLD);
    for k in 0..3 {
        let mut s = e.exit(n, GOLD, 0);
        match k {
            0 => s.cluster = [43; 32],
            1 => s.id = Keypair::new().pubkey(),
            _ => s.pool = Keypair::new().pubkey(),
        }
        let buf = upload(&mut e.l, e.p.id, &e.relayer, &s.prove());
        let c = code(e.l.send(&[e.p.transact_ix(&s, buf, SYS)], &[&e.relayer]));
        assert!([Some(3), Some(5)].contains(&c), "{k}: {c:?}");
    }
}

/// Printing money: the cheater builds the proof himself, with the right context.
#[test]
fn minting() {
    let mut e = env();
    let n = e.sol(GOLD);
    e.sol(50 * GOLD);
    // Output larger than input.
    let mut s = e.exit(n, GOLD, 0);
    s.amount = 40 * GOLD;
    assert_eq!(code(e.go(&s)), Some(5), "withdraw more than was deposited");
    let mut s = e.p.spend(&[n], &[Note::new(SOL, 30 * GOLD)], 0, 0, 0, 0, SYS, e.relayer.pubkey());
    s.cts[0] = 1;
    assert_eq!(code(e.go(&s)), Some(5), "print a note for oneself");
    // Both inputs are dummies.
    let s = e.p.spend(&[Note::new(SOL, 0)], &[Note::new(SOL, 30 * GOLD)], 0, 0, 0, 0, SYS, e.relayer.pubkey());
    assert_eq!(code(e.go(&s)), Some(5), "a note out of nothing");
    // There is a public amount, but the asset is declared hidden.
    let mut s = e.p.spend(&[n], &[], 0, 0, 0, GOLD, SYS, e.relayer.pubkey());
    assert_eq!(code(e.go(&s)), Some(109));
    s.asset = SOL;
    e.go(&s).expect("the whole note went to the fee: the owner decided so");
}

#[test]
fn old_root() {
    let mut e = env_with(Config { roots: 16, ..Default::default() });
    let n = e.sol(GOLD);
    let s = e.exit(n, GOLD / 2, 0);
    let buf = upload(&mut e.l, e.p.id, &e.relayer, &s.prove());
    for _ in 0..15 {
        e.sol(2000);
    }
    // The root is still the last one in the ring: passes. Checked on a copy of the state.
    let ix = e.p.transact_ix(&s, buf, SYS);
    let saved = e.l.svm.clone();
    e.l.send(&[ix.clone()], &[&e.relayer]).expect("the 16th root from the end is still valid");
    e.l.svm = saved;
    e.sol(2000);
    assert_eq!(code(e.l.send(&[ix], &[&e.relayer])), Some(101), "the root was pushed out");
    // The money is not lost: a new proof against a fresh root.
    let s = e.exit(n, GOLD / 2, 0);
    e.go(&s).unwrap();
}

#[test]
fn admin_and_pause() {
    let mut e = env_with(Config { fee_bps: 50, ..Default::default() });
    let (id, pool) = (e.p.id, e.p.pool);
    let admin = e.admin.insecure_clone();
    let thief = e.l.fund(100 * GOLD);
    let user = e.user.insecure_clone();
    let signer = e.l.fund(GOLD);
    let treasury = Keypair::new().pubkey();
    let conf = |paused: u8, bps: u16, who: &Keypair| ix(id, 2, &[&[paused], &bps.to_le_bytes(), signer.pubkey().as_ref(), treasury.as_ref()], vec![w(pool), rs(who.pubkey())]);

    // Fee: a lower one is not allowed, with the fee_signer signature it is.
    e.l.send(&[conf(0, 50, &admin)], &[&admin]).unwrap();
    let n = Note::new(SOL, 10 * GOLD);
    let c = code(e.l.send(&[e.p.deposit_ix(user.pubkey(), None, None, &n, 10 * GOLD / 200 - 1)], &[&user]));
    assert_eq!(c, Some(103));
    e.l.send(&[e.p.deposit_ix(user.pubkey(), None, None, &n, 10 * GOLD / 200)], &[&user]).unwrap();
    let n = n.at(e.p.track(n.cm(), [0; 8]));
    let m = Note::new(SOL, 10 * GOLD);
    assert_eq!(code(e.l.send(&[e.p.deposit_ix(user.pubkey(), None, Some(thief.pubkey()), &m, 0)], &[&user, &thief])), Some(103), "foreign discount");
    e.l.send(&[e.p.deposit_ix(user.pubkey(), None, Some(signer.pubkey()), &m, 0)], &[&user, &signer]).unwrap();
    e.p.track(m.cm(), [0; 8]);

    // A stranger controls nothing.
    let fees = |dest: Address, who: &Keypair, v: Address| ix(id, 6, &[&[SOL as u8]], vec![w(pool), w(v), w(dest), rs(who.pubkey()), r(SYS)]);
    let v = e.p.vault(SOL);
    for (name, x) in [
        ("settings", conf(1, 0, &thief)),
        ("limits", ix(id, 3, &[&[SOL as u8], &[0; 16]], vec![w(pool), rs(thief.pubkey())])),
        ("admin", ix(id, 4, &[thief.pubkey().as_ref()], vec![w(pool), rs(thief.pubkey())])),
        ("accept admin", ix(id, 5, &[], vec![w(pool), rs(thief.pubkey())])),
        ("fees", fees(treasury, &thief, v)),
    ] {
        assert_eq!(code(e.l.send(&[x], &[&thief])), Some(105), "{name}");
    }
    let mut x = conf(1, 0, &admin);
    x.accounts[1].is_signer = false;
    assert_eq!(code(e.l.send(&[x], &[&thief])), Some(105), "admin without a signature");
    assert_eq!(code(e.l.send(&[conf(0, 101, &admin)], &[&admin])), Some(103), "fee above 1%");
    let new = Keypair::new().pubkey();
    e.l.put(new, TOKEN, mint_account(1, 0));
    let vault3 = e.p.vault(3);
    let add = |who: &Keypair, mint: Address, v: Address| ix(id, 1, &[&[0; 16]], vec![w(pool), w(v), r(mint), ws(who.pubkey()), r(SYS), r(TOKEN)]);
    assert_eq!(code(e.l.send(&[add(&thief, new, vault3)], &[&thief])), Some(105), "a stranger adds an asset");
    assert_eq!(code(e.l.send(&[add(&admin, e.zec, vault3)], &[&admin])), Some(111), "the same asset twice");
    e.l.put(new, SYS, mint_account(1, 0));
    assert_eq!(code(e.l.send(&[add(&admin, new, vault3)], &[&admin])), Some(110), "mint not from SPL Token");

    // Repeated initialization.
    let cfg = Config::default();
    let again = init_ix(id, admin.pubkey(), e.p.tree, &[42; 32], &cfg);
    assert_eq!(code(e.l.send(&[again], &[&admin])), Some(111));
    let steal_tree = init_ix(id, thief.pubkey(), e.p.tree, &[42; 32], &cfg);
    assert_eq!(code(e.l.send(&[steal_tree], &[&thief])), Some(111), "foreign tree in a new pool");
    let mut x = init_ix(id, thief.pubkey(), Keypair::new().pubkey(), &[42; 32], &cfg);
    x.accounts[0].pubkey = pool_address(&id, &admin.pubkey(), 1);
    assert_eq!(code(e.l.send(&[x], &[&thief])), Some(100), "take over the pool address of its owner");

    // Fees go only to the treasury and never exceed what was collected.
    assert_eq!(code(e.l.send(&[fees(thief.pubkey(), &admin, v)], &[&admin])), Some(100));
    e.l.send(&[fees(treasury, &admin, v)], &[&admin]).unwrap();
    assert_eq!(e.l.balance(&treasury), 10 * GOLD / 200);
    e.l.send(&[fees(treasury, &admin, v)], &[&admin]).unwrap();
    assert_eq!(e.l.balance(&treasury), 10 * GOLD / 200, "nothing left the second time");
    assert_eq!(e.total(SOL), 20 * GOLD);

    // Pause and a zero cap: deposits are blocked, withdrawals work.
    e.l.send(&[conf(1, 0, &admin)], &[&admin]).unwrap();
    e.l.send(&[ix(id, 3, &[&[SOL as u8], &[0; 16]], vec![w(pool), rs(admin.pubkey())])], &[&admin]).unwrap();
    assert_eq!(code(e.l.send(&[e.p.deposit_ix(user.pubkey(), None, None, &m, 0)], &[&user])), Some(107));
    let s = e.exit(n, GOLD, 0);
    e.go(&s).expect("withdrawal while paused");
    // Transfer of admin rights in two steps.
    let heir = e.l.fund(GOLD);
    e.l.send(&[ix(id, 4, &[heir.pubkey().as_ref()], vec![w(pool), rs(admin.pubkey())])], &[&admin]).unwrap();
    e.l.send(&[ix(id, 5, &[], vec![w(pool), rs(heir.pubkey())])], &[&heir]).unwrap();
    assert_eq!(code(e.l.send(&[conf(0, 0, &admin)], &[&admin])), Some(105), "old admin");
    e.l.send(&[conf(0, 0, &heir)], &[&heir]).unwrap();
}

/// Anyone can send lamports to a future nullifier address. This does not block the spend.
#[test]
fn griefing() {
    let mut e = env();
    let n = e.sol(5 * GOLD);
    let s = e.exit(n, GOLD, 0);
    let user = e.user.insecure_clone();
    for (k, lamports) in [(0, 1_000_000), (1, 5_000_000)] {
        let a = e.p.nf_address(&s.nf[k]).0;
        e.l.send(&[transfer(user.pubkey(), a, lamports)], &[&user]).unwrap();
    }
    // Extra money in the vault breaks nothing.
    let v = e.p.vault(SOL);
    e.l.send(&[transfer(user.pubkey(), v, 12_345_678)], &[&user]).unwrap();
    e.go(&s).expect("funded nullifier");
    assert_eq!(code(e.go(&s)), Some(102));
    // Recipient = vault: a rejection, not a loss.
    let x = Note { index: e.p.notes.next - 2, ..n };
    let _ = x;
    let m = e.sol(GOLD);
    let mut s = e.exit(m, GOLD / 2, 0);
    s.recipient = v;
    assert_eq!(code(e.go(&s)), Some(100));
    // Cancel: the owner closes the buffer, the rent deposit is back.
    let before = e.l.balance(&e.relayer.pubkey());
    let buf = upload(&mut e.l, e.p.id, &e.relayer, &[1; 100]);
    e.l.send(&[ix(e.p.id, 10, &[], vec![w(buf), ws(e.relayer.pubkey())])], &[&e.relayer]).unwrap();
    let lost = before - e.l.balance(&e.relayer.pubkey());
    println!("open and close a buffer: {lost} lamports (network fees only)");
    assert!(lost <= 25_000);
}

fn terms(kind: u8, amount: u64, min_out: u64, deadline: i64, recipient: [u8; 32], refund: [u8; 32]) -> Vec<u8> {
    let mut v = [&[kind][..], &amount.to_le_bytes(), &min_out.to_le_bytes(), &deadline.to_le_bytes(), &recipient, &refund].concat();
    assert_eq!(v.len(), 89);
    v.extend_from_slice(&[3; 2 * CT_LEN]);
    v
}
struct Order {
    order: Address,
    token: Address,
    bump: u8,
    nf: [u8; 32],
}
impl Env {
    fn open(&mut self, n: Note, t: Vec<u8>, amount: u64) -> (Order, Sent) {
        let mut s = self.p.spend(&[n], &[Note::new(ZEC, n.amount - amount - 1000)], 2, ZEC, amount, 1000, SYS, self.relayer.pubkey());
        s.ext = t;
        let nf = to_bytes(&s.nf[0]);
        let (order, bump) = Address::find_program_address(&[b"order", &nf], &self.p.id);
        let token = Address::find_program_address(&[b"order_token", order.as_ref()], &self.p.id).0;
        let r = self.go(&s);
        (Order { order, token, bump, nf }, r)
    }
    fn refund_ix(&self, o: &Order) -> Instruction {
        ix(self.p.id, 13, &[&[o.bump]], vec![w(o.order), w(o.token), w(self.p.vault(ZEC)), w(self.relayer.pubkey()), r(TOKEN), w(self.p.pool), w(self.p.tree)])
    }
    fn fill_ixs(&self, o: &Order, filler: &Keypair, token: Address, to: Address, pay: u64) -> Vec<Instruction> {
        let f = filler.pubkey();
        let rent = self.relayer.pubkey();
        vec![
            ix(self.p.id, 11, &[&[o.bump]], vec![w(o.order), ws(f), w(o.token), w(token), w(rent), r(SYSVAR_IXS), r(TOKEN)]),
            ix(self.p.id, 12, &[&[0], &pay.to_le_bytes()], vec![w(o.order), ws(f), w(to), w(rent), w(self.p.vault(SOL)), r(SYS), w(self.p.pool), w(self.p.tree)]),
        ]
    }
}

#[test]
fn swap_orders() {
    let mut e = env();
    let filler = e.l.fund(100 * GOLD);
    let ft = Keypair::new().pubkey();
    let mint = e.zec;
    e.l.put(ft, TOKEN, token_account(&mint, &filler.pubkey(), 0));
    let now = e.l.now();
    let amount = 2_00000000;
    let back = Note::new(ZEC, amount);

    // Swap to an address.
    let z = e.zec(5_00000000);
    let fresh = Keypair::new().pubkey();
    let (o, s) = e.open(z, terms(0, amount, 25 * GOLD, now + 60, fresh.to_bytes(), to_bytes(&back.partial())), amount);
    println!("exit with an order: {} CU", s.unwrap().cu);
    assert_eq!(e.total(ZEC), 5_00000000 - amount - 1000);
    let f = filler.insecure_clone();
    assert_eq!(code(e.l.send(&e.fill_ixs(&o, &f, ft, fresh, 25 * GOLD - 1), &[&f])), Some(204), "below the minimum");
    assert_eq!(code(e.l.send(&e.fill_ixs(&o, &f, ft, f.pubkey(), 25 * GOLD), &[&f])), Some(207), "wrong recipient");
    assert_eq!(code(e.l.send(&e.fill_ixs(&o, &f, ft, fresh, 25 * GOLD)[..1], &[&f])), Some(205), "took it and did not pay");
    assert_eq!(code(e.l.send(&[e.refund_ix(&o)], &[&f])), Some(203), "refund before the deadline");
    let d = e.l.send(&e.fill_ixs(&o, &f, ft, fresh, 26 * GOLD), &[&f]).unwrap();
    println!("order fill: {} CU", d.cu);
    assert_eq!(e.l.balance(&fresh), 26 * GOLD);
    assert_eq!(token_amount(&mut e.l, &ft), amount);
    assert_eq!(event(&d.logs, 3)[36..68], o.nf);
    assert!(e.l.send(&e.fill_ixs(&o, &f, ft, fresh, 26 * GOLD), &[&f]).is_err(), "fill twice");

    // Swap into a hidden SOL note: the program computes its amount.
    let z = e.zec(5_00000000);
    let mine = Note::new(SOL, 27 * GOLD);
    let (o, s) = e.open(z, terms(1, amount, 25 * GOLD, now + 60, to_bytes(&mine.partial()), to_bytes(&back.partial())), amount);
    s.unwrap();
    let sv = e.p.vault(SOL);
    // Vault of another pool instead of ours.
    let (p2, _) = Pool::create(&mut e.l, e.p.id, &f, &Config::default()).unwrap();
    let mut bad = e.fill_ixs(&o, &f, ft, p2.vault(SOL), 27 * GOLD);
    bad[1].accounts[4].pubkey = p2.vault(SOL);
    bad[1].accounts[6].pubkey = p2.pool;
    bad[1].accounts[7].pubkey = p2.tree;
    assert_eq!(code(e.l.send(&bad, &[&f])), Some(100), "note into the tree of a foreign pool");
    let total = e.total(SOL);
    let d = e.l.send(&e.fill_ixs(&o, &f, ft, sv, 27 * GOLD), &[&f]).unwrap();
    println!("fill into a note: {} CU", d.cu);
    let mine = mine.at(e.p.track(mine.cm(), [0; 8]));
    e.check_tree();
    assert_eq!(e.total(SOL), total + 27 * GOLD);
    let s = e.exit(mine, 26 * GOLD, 0);
    e.go(&s).expect("spend the note from the swap");

    // Deadline passed: refund as a note, while paused and with a zero cap.
    let z = e.zec(5_00000000);
    let (o, s) = e.open(z, terms(0, amount, 25 * GOLD, now + 60, fresh.to_bytes(), to_bytes(&back.partial())), amount);
    s.unwrap();
    let a = e.admin.insecure_clone();
    e.l.send(&[ix(e.p.id, 2, &[&[1], &[0; 66]], vec![w(e.p.pool), rs(a.pubkey())]), ix(e.p.id, 3, &[&[ZEC as u8], &[0; 16]], vec![w(e.p.pool), rs(a.pubkey())])], &[&a]).unwrap();
    e.l.warp(61);
    assert_eq!(code(e.l.send(&e.fill_ixs(&o, &f, ft, fresh, 26 * GOLD), &[&f])), Some(202), "fill after the deadline");
    let mut bad = e.refund_ix(&o);
    bad.accounts[5].pubkey = p2.pool;
    bad.accounts[6].pubkey = p2.tree;
    assert_eq!(code(e.l.send(&[bad], &[&f])), Some(100), "refund into a foreign pool");
    // Junk in the order token account does not get in the way.
    let total = e.total(ZEC);
    let d = e.l.send(&[e.refund_ix(&o)], &[&f]).unwrap();
    println!("order refund: {} CU", d.cu);
    let cm = commitment(&back.partial(), ZEC, amount);
    let back = back.at(e.p.track(cm, [0; 8]));
    e.check_tree();
    assert_eq!(e.total(ZEC), total + amount);
    assert!(e.l.send(&[e.refund_ix(&o)], &[&f]).is_err(), "refund twice");
    let mut s = e.exit(back, amount, 0);
    s.recipient = e.user_zec;
    e.go(&s).expect("spend the refunded note");

    // Terms that would make a refund impossible.
    let now = e.l.now();
    let good = to_bytes(&back.partial());
    let z = {
        e.l.send(&[ix(e.p.id, 2, &[&[0], &[0; 66]], vec![w(e.p.pool), rs(a.pubkey())]), ix(e.p.id, 3, &[&[ZEC as u8], &(1u64 << 50).to_le_bytes(), &[0; 8]], vec![w(e.p.pool), rs(a.pubkey())])], &[&a]).unwrap();
        e.zec(5_00000000)
    };
    for (name, t, want) in [
        ("non-canonical refund", terms(0, amount, 1, now + 60, fresh.to_bytes(), [0xff; 32]), 104),
        ("non-canonical note", terms(1, amount, 1, now + 60, [0xff; 32], good), 104),
        ("wrong order amount", terms(0, amount + 1, 1, now + 60, fresh.to_bytes(), good), 109),
        ("deadline has passed", terms(0, amount, 1, now - 1, fresh.to_bytes(), good), 208),
        ("deadline over an hour away", terms(0, amount, 1, now + 3700, fresh.to_bytes(), good), 208),
    ] {
        assert_eq!(code(e.open(z, t, amount).1), Some(want), "{name}");
    }
    // Foreign terms with the same proof.
    let mut s = e.p.spend(&[z], &[Note::new(ZEC, 3_00000000)], 2, ZEC, amount, 0, SYS, e.relayer.pubkey());
    s.ext = terms(0, amount, 25 * GOLD, now + 60, fresh.to_bytes(), good);
    let buf = upload(&mut e.l, e.p.id, &e.relayer, &s.prove());
    for (name, t) in [
        ("minimum", terms(0, amount, 1, now + 60, fresh.to_bytes(), good)),
        ("deadline", terms(0, amount, 25 * GOLD, now + 61, fresh.to_bytes(), good)),
        ("recipient", terms(0, amount, 25 * GOLD, now + 60, f.pubkey().to_bytes(), good)),
        ("refund", terms(0, amount, 25 * GOLD, now + 60, fresh.to_bytes(), to_bytes(&Note::new(ZEC, 1).partial()))),
    ] {
        let mut x = s.clone();
        x.ext = t;
        let rz = e.relayer_zec;
        let c = code(e.l.send(&[e.p.transact_ix(&x, buf, rz)], &[&e.relayer]));
        assert!([Some(3), Some(5)].contains(&c), "{name}: {c:?}");
    }
}

/// The tree is almost full: deposits are blocked, spends work, the very end is rejected cleanly.
#[test]
fn full_tree() {
    let mut e = env();
    let set = |e: &mut Env, next: u64| {
        let mut a = e.l.svm.get_account(&e.p.tree).unwrap();
        a.data[40..48].copy_from_slice(&next.to_le_bytes());
        e.l.svm.set_account(e.p.tree, a).unwrap();
    };
    let n = e.sol(5 * GOLD);
    let s = e.exit(n, GOLD, 0);
    let user = e.user.insecure_clone();
    set(&mut e, 3 << (DEPTH - 2));
    let m = Note::new(SOL, GOLD);
    assert_eq!(code(e.l.send(&[e.p.deposit_ix(user.pubkey(), None, None, &m, 0)], &[&user])), Some(106));
    let buf = upload(&mut e.l, e.p.id, &e.relayer, &s.prove());
    let ix = e.p.transact_ix(&s, buf, SYS);
    set(&mut e, 1 << DEPTH);
    assert_eq!(code(e.l.send(&[ix.clone()], &[&e.relayer])), Some(106));
    set(&mut e, (1 << DEPTH) - 2);
    e.l.send(&[ix], &[&e.relayer]).expect("last pair of leaves");
}
