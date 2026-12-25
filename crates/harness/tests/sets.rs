//! Which proof sets each program build accepts (LiteSVM, mainnet features) and the full path with set 3.
//! Builds: scripts/build-program.sh, scripts/build-program.sh set3, scripts/build-program.sh mainnet.
use solana_address::Address;
use solana_keypair::Keypair;
use solana_signer::Signer;
use zqash_core::note::to_bytes;
use zqash_harness::chain::{Chain, Local, Sent};
use zqash_harness::client::*;
use zqash_harness::so;

const GOLD: u64 = 1_000_000_000;
const LIMIT: u64 = 1_400_000;

struct Env {
    l: Local,
    user: Keypair,
    relayer: Keypair,
    p: Pool,
    zec: Address,
    user_zec: Address,
    relayer_zec: Address,
}
fn env(build: &str) -> Env {
    let id = Keypair::new().pubkey();
    let mut l = Local::new(&so(build), id);
    let [admin, user, relayer] = [0; 3].map(|_| l.fund(1000 * GOLD));
    let (mut p, _) = Pool::create(&mut l, id, &admin, &Config::default()).expect("init");
    let zec = Keypair::new().pubkey();
    l.put(zec, TOKEN, mint_account(1 << 60, 8));
    p.add_asset(&mut l, &admin, zec, 1 << 50).expect("asset");
    let mut tok = |who: &Keypair, n| {
        let a = Keypair::new().pubkey();
        l.put(a, TOKEN, token_account(&zec, &who.pubkey(), n));
        a
    };
    let (user_zec, relayer_zec) = (tok(&user, 1 << 50), tok(&relayer, 0));
    Env { l, user, relayer, p, zec, user_zec, relayer_zec }
}
impl Env {
    fn put(&mut self, asset: u32, amount: u64) -> Note {
        let source = (asset == ZEC).then_some(self.user_zec);
        self.p.deposit(&mut self.l, &self.user, source, asset, amount).expect("deposit").0
    }
    fn go(&mut self, s: &Spend) -> Sent {
        self.p.transact(&mut self.l, &self.relayer, s, self.relayer_zec)
    }
    /// Exit of 1 SOL with an honest proof of set `set`.
    fn exit(&mut self, n: Note, set: u8) -> (Address, Sent) {
        let to = Keypair::new().pubkey();
        let mut s = self.p.spend(&[n], &[Note::new(SOL, n.amount - GOLD)], 1, SOL, GOLD, 0, to, self.relayer.pubkey());
        s.params = set;
        (to, self.go(&s))
    }
}

/// A build accepts exactly its own sets. A rejection does not spend the note: the same deposit then exits with an accepted set.
fn accepts(build: &str, good: &[u8]) {
    let mut e = env(build);
    for set in [1, 2, 3] {
        let n = e.put(SOL, 3 * GOLD);
        let (to, r) = e.exit(n, set);
        if good.contains(&set) {
            assert!(r.unwrap().cu < LIMIT);
            assert_eq!(e.l.balance(&to), GOLD);
            continue;
        }
        assert_eq!(r.unwrap_err().code, Some(112), "{build}: set {set}");
        assert_eq!(e.l.balance(&to), 0);
        let (to, r) = e.exit(n, good[0]);
        r.expect("the note is intact");
        assert_eq!(e.l.balance(&to), GOLD);
    }
    // Numbers that no working build has. The proof can be anything: verification is never reached.
    let n = e.put(SOL, 3 * GOLD);
    for set in [0, 4, 101, 104, 255] {
        assert_eq!(e.exit(n, set).1.unwrap_err().code, Some(112), "{build}: set {set}");
    }
}
#[test]
fn devnet_build_takes_sets_1_and_2() {
    accepts("deploy", &[1, 2]);
}
#[test]
fn set3_build_takes_all_three() {
    accepts("set3", &[1, 2, 3]);
}
#[test]
fn mainnet_build_takes_only_set_3() {
    accepts("mainnet", &[3]);
}

/// All operations with set 3: deposit, internal transfer, issue, return, SOL and ZEC withdrawal, an order and its refund.
fn every_operation(build: &str) {
    let mut e = env(build);
    let me = e.relayer.pubkey();
    let cu = |name: &str, r: Sent| {
        let cu = r.unwrap_or_else(|f| panic!("{name}: {} {:?}", f.text, f.logs)).cu;
        println!("{build}, set 3, {name}: {cu} CU, margin {:.1}%", 100.0 - cu as f64 * 100.0 / LIMIT as f64);
        assert!(cu < LIMIT);
    };
    let (n, d) = e.p.deposit(&mut e.l, &e.user, None, SOL, 5 * GOLD).expect("deposit");
    cu("SOL deposit", Ok(d));

    let mut s = e.p.spend(&[n], &[Note::new(SOL, 4 * GOLD), Note::new(SOL, GOLD)], 0, 0, 0, 0, SYS, me);
    s.params = 3;
    let at = e.p.notes.next;
    let r = e.go(&s);
    cu("internal transfer", r);
    assert_eq!(e.p.notes.next, at + 2);

    // Issue to a fresh wallet, then the whole balance back into the pool.
    let fresh = Keypair::new();
    let n = e.put(SOL, 3 * GOLD);
    let mut s = e.p.spend(&[n], &[Note::new(SOL, 2 * GOLD - 1_000_000)], 1, SOL, GOLD, 1_000_000, fresh.pubkey(), me);
    s.params = 3;
    let r = e.go(&s);
    cu("wallet issue", r);
    assert_eq!(e.l.balance(&fresh.pubkey()), GOLD);
    let (back, d) = e.p.deposit(&mut e.l, &fresh, None, SOL, GOLD - 5000).expect("send back");
    cu("return from the wallet", Ok(d));
    assert_eq!(e.l.balance(&fresh.pubkey()), 0);

    let to = Keypair::new().pubkey();
    let mut s = e.p.spend(&[back], &[], 1, SOL, back.amount, 0, to, me);
    s.params = 3;
    let r = e.go(&s);
    cu("SOL withdrawal", r);
    assert_eq!(e.l.balance(&to), GOLD - 5000);

    // ZEC: withdrawal in the token.
    let z = e.put(ZEC, 3_00000000);
    let to = Keypair::new().pubkey();
    e.l.put(to, TOKEN, token_account(&e.zec, &Keypair::new().pubkey(), 0));
    let mut s = e.p.spend(&[z], &[Note::new(ZEC, 2_00000000 - 1000)], 1, ZEC, 1_00000000, 1000, to, me);
    s.params = 3;
    let r = e.go(&s);
    cu("ZEC withdrawal", r);
    assert_eq!(token_amount(&mut e.l, &to), 1_00000000);

    // ZEC: the order is open, the deadline passed, the tokens came back as a note.
    let z = e.put(ZEC, 3_00000000);
    let mut s = e.p.spend(&[z], &[Note::new(ZEC, 2_00000000 - 1000)], 2, ZEC, 1_00000000, 1000, SYS, me);
    s.params = 3;
    let refund = Note::new(ZEC, 1_00000000);
    let half = to_bytes(&refund.partial());
    s.ext = [&[1u8][..], &s.amount.to_le_bytes(), &1u64.to_le_bytes(), &(e.l.now() + 60).to_le_bytes(), &half, &half, &[3; 144]].concat();
    let done = e.go(&s);
    cu("issue from ZEC, order", done);
    let id = e.p.id;
    let order = Address::find_program_address(&[b"order", &to_bytes(&s.nf[0])], &id);
    let token = Address::find_program_address(&[b"order_token", order.0.as_ref()], &id).0;
    assert_eq!(token_amount(&mut e.l, &token), 1_00000000);
    e.l.warp(61);
    let x = ix(id, 13, &[&[order.1]], vec![w(order.0), w(token), w(e.p.vault(ZEC)), w(me), zqash_harness::client::r(TOKEN), w(e.p.pool), w(e.p.tree)]);
    let done = e.l.send(&[x], &[&e.relayer]);
    cu("order refund", done);
    let at = e.p.track(refund.cm(), [0; 8]);

    // The refunded note can be spent, the off-chain root matched.
    let to = Keypair::new().pubkey();
    e.l.put(to, TOKEN, token_account(&e.zec, &Keypair::new().pubkey(), 0));
    let mut s = e.p.spend(&[refund.at(at)], &[], 1, ZEC, 1_00000000, 0, to, me);
    s.params = 3;
    let r = e.go(&s);
    cu("withdrawal of the refunded ZEC", r);
    assert_eq!(token_amount(&mut e.l, &to), 1_00000000);
}
#[test]
fn every_operation_with_set_3() {
    every_operation("set3");
    every_operation("mainnet");
}
