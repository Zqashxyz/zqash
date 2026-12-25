//! Dark orders in LiteSVM (mainnet features, the real Token-2022): the target is the least the owner gets, whatever the filler does.
//! Builds: scripts/build-program.sh, scripts/build-program.sh mainnet.
mod coin;
use coin::*;
use sha2::{Digest as _, Sha256};
use solana_address::Address;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_signer::Signer;
use zqash_core::note::to_bytes;
use zqash_harness::chain::{Chain, Sent, tx_size};

const DAY: i64 = 86_400;
const LIMIT_RENT_SPACE: usize = 392;

fn sha(parts: &[&[u8]]) -> [u8; 32] {
    Sha256::digest(parts.concat()).into()
}
#[derive(Clone, Copy)]
struct Part {
    amount: u64,
    min_out: u64,
    note: Note,
}
/// Everything the owner knows about an order.
#[derive(Clone)]
struct Order {
    spend: Spend,
    address: Address,
    bump: u8,
    parts: Vec<Part>,
    refund: Note,
    secret: [u8; 32],
    deadline: i64,
}
#[derive(Clone, Copy)]
enum Pay {
    Exact(u64),
    Keep(u64),
}
fn part(amount: u64, min_out: u64) -> Part {
    Part { amount, min_out, note: Note::new(SOL, 0) }
}
fn ext(parts: &[Part], deadline: i64, refund: &Note, secret: &[u8; 32]) -> Vec<u8> {
    let mut b = vec![parts.len() as u8];
    b.extend(deadline.to_le_bytes());
    b.extend(to_bytes(&refund.partial()));
    b.extend(sha(&[b"zqash/cancel/v1", secret]));
    for i in 0..4 {
        match parts.get(i) {
            Some(p) => {
                b.extend(p.amount.to_le_bytes());
                b.extend(sha(&[b"zqash/target/v1", &p.min_out.to_le_bytes(), &to_bytes(&p.note.partial())]));
            }
            None => b.extend([0; 40]),
        }
    }
    b.extend([6; 96]);
    b
}
fn plan(e: &mut Env, c: &Coin, n: Note, parts: &[Part], life: i64) -> Order {
    let amount = parts.iter().map(|p| p.amount).sum();
    let (refund, secret, deadline) = (Note::new(c.number, 0), random32(), e.l.now() + life);
    let mut s = e.p.spend(&[n], &[Note::new(c.number, n.amount - amount)], 3, c.number, amount, 0, SYS, e.relayer.pubkey());
    s.params = e.set;
    s.ext = ext(parts, deadline, &refund, &secret);
    let (address, bump) = Address::find_program_address(&[b"bag_order", &to_bytes(&s.nf[0])], &e.p.id);
    Order { spend: s, address, bump, parts: parts.to_vec(), refund, secret, deadline }
}
fn open_ix(p: &Pool, o: &Order, c: &Coin, buffer: Address) -> Instruction {
    let s = &o.spend;
    let n = s.nf.map(|n| p.nf_address(&n));
    let acc = vec![w(p.pool), w(p.tree), w(buffer), ws(s.relayer), w(n[0].0), w(n[1].0), r(SYS), w(bag_of(p, &c.mint)), w(o.address)];
    let d: [&[u8]; 9] = [
        &[&[s.params][..], &s.asset.to_le_bytes(), &[n[0].1, n[1].1, o.bump]].concat(),
        &s.amount.to_le_bytes(),
        &s.seq.to_le_bytes(),
        &to_bytes(&s.nf[0]),
        &to_bytes(&s.nf[1]),
        &to_bytes(&s.cm[0]),
        &to_bytes(&s.cm[1]),
        &s.cts,
        &s.ext,
    ];
    ix(p.id, 19, &d, acc)
}
fn take_ix(p: &Pool, o: &Order, c: &Coin, who: Address, to: Address, i: u8) -> Instruction {
    ix(p.id, 20, &[&[i]], vec![w(o.address), ws(who), w(bag_of(p, &c.mint)), w(vault_of(p, &c.mint)), w(to), r(c.mint), r(p.pool), r(SYSVAR_IXS), r(c.token)])
}
fn settle_ix(p: &Pool, o: &Order, who: Address, payer: Address, t: &Part, pay: Pay) -> Instruction {
    let (mode, v) = match pay {
        Pay::Exact(v) => (0, v),
        Pay::Keep(v) => (1, v),
    };
    let acc = vec![w(o.address), ws(who), w(payer), w(p.vault(SOL)), r(SYS), w(p.pool), w(p.tree)];
    ix(p.id, 21, &[&t.min_out.to_le_bytes(), &to_bytes(&t.note.partial()), &[mode], &v.to_le_bytes()], acc)
}
fn close_ix(p: &Pool, o: &Order, c: &Coin, payer: Address, secret: Option<[u8; 32]>) -> Instruction {
    let s = secret.map_or(vec![], |s| s.to_vec());
    ix(p.id, 22, &[&s], vec![w(o.address), w(bag_of(p, &c.mint)), w(payer), w(p.pool), w(p.tree)])
}

struct Market {
    e: Env,
    c: Coin,
    filler: Keypair,
    /// Token account of the filler and the pocket of the exchange that buys the coin.
    hands: Address,
    exchange: Keypair,
}
impl Market {
    fn new(build: &str, set: u8) -> Self {
        let mut e = env(build, set);
        e.switch(3, FEE).unwrap();
        let c = e.pump();
        let [filler, exchange] = [0; 2].map(|_| e.l.fund(1000 * GOLD));
        let hands = e.account(&c.mint, c.token, &filler.pubkey(), 0);
        Self { e, c, filler, hands, exchange }
    }
    fn place(&mut self, amount: u64, parts: &[Part], life: i64) -> Order {
        let n = self.e.hide(&self.c, amount);
        let o = plan(&mut self.e, &self.c, n, parts, life);
        self.open(&o).expect("open");
        o
    }
    fn open(&mut self, o: &Order) -> Sent {
        let y = self.e.relayer.insecure_clone();
        let buf = upload(&mut self.e.l, self.e.p.id, &y, &o.spend.prove());
        let d = self.e.l.send(&[open_ix(&self.e.p, o, &self.c, buf)], &[&y])?;
        self.e.p.track(o.spend.cm[0], o.spend.cm[1]);
        Ok(d)
    }
    fn take(&self, o: &Order, i: u8) -> Instruction {
        take_ix(&self.e.p, o, &self.c, self.filler.pubkey(), self.hands, i)
    }
    fn settle(&self, o: &Order, i: usize, pay: Pay) -> Instruction {
        settle_ix(&self.e.p, o, self.filler.pubkey(), self.e.relayer.pubkey(), &o.parts[i], pay)
    }
    /// The exchange buys the coins for this much SOL.
    fn swap(&self, sol: u64) -> Instruction {
        transfer(self.exchange.pubkey(), self.filler.pubkey(), sol)
    }
    fn send(&mut self, ixs: &[Instruction]) -> Sent {
        let (f, x) = (self.filler.insecure_clone(), self.exchange.insecure_clone());
        let all = ixs.iter().any(|i| i.accounts.iter().any(|a| a.is_signer && a.pubkey == x.pubkey()));
        let both = [&f, &x];
        self.e.l.send(ixs, if all { &both } else { &both[..1] })
    }
    fn fill(&mut self, o: &Order, i: usize, price: u64, keep: u64) -> Sent {
        let ixs = [self.take(o, i as u8), self.swap(price), self.settle(o, i, Pay::Keep(keep))];
        self.send(&ixs)
    }
    /// The proceeds note of the owner after a fill.
    fn got(&mut self, o: &Order, i: usize, amount: u64) -> Note {
        let n = Note { amount, ..o.parts[i].note };
        let at = self.e.p.track(n.cm(), [0; 8]);
        n.at(at)
    }
    fn close(&mut self, o: &Order, secret: Option<[u8; 32]>) -> Sent {
        let x = close_ix(&self.e.p, o, &self.c, self.e.relayer.pubkey(), secret);
        self.send(&[x])
    }
    fn back(&mut self, o: &Order, amount: u64) -> Note {
        let n = Note { amount, ..o.refund };
        let at = self.e.p.track(n.cm(), [0; 8]);
        n.at(at)
    }
    fn is_open(&mut self, o: &Order) -> bool {
        self.e.l.data(&o.address).is_some()
    }
    fn owed(&mut self) -> u64 {
        let d = self.e.l.data(&self.e.p.pool).unwrap();
        u64::from_le_bytes(d[256 + 32..256 + 40].try_into().unwrap())
    }
    fn books(&mut self, coins: u64) {
        let (t, h) = (self.e.total(&self.c), self.e.held(&self.c));
        assert_eq!((t, h), (coins, coins), "coins in the vault");
        self.e.check_tree();
    }
}

fn honest(build: &str, set: u8) {
    let mut m = Market::new(build, set);
    let y = m.e.relayer.pubkey();
    let rich = m.e.l.balance(&y);
    // Half at one price, a quarter at another, the rest stays hidden.
    let o = m.place(100 * COIN, &[part(50 * COIN, 2 * GOLD), part(25 * COIN, 5 * GOLD)], 7 * DAY);
    m.books(100 * COIN);
    let d = m.e.l.data(&o.address).unwrap();
    assert_eq!(d.len(), LIMIT_RENT_SPACE);
    for p in &o.parts {
        assert!(!d.windows(8).any(|x| x == p.min_out.to_le_bytes()), "the price is not in the account");
    }
    // Days later the price is there.
    m.e.l.warp(3 * DAY);
    let owed = m.owed();
    let d = m.fill(&o, 0, 2 * GOLD + 123_456, 100_000).unwrap();
    println!("{build}: fill {} CU without the exchange", d.cu);
    let ev = event(&d.logs, 9);
    assert_eq!((ev[68], ev[69..77].to_vec(), ev[77..85].to_vec()), (0, (50 * COIN).to_le_bytes().to_vec(), (2 * GOLD + 23_456).to_le_bytes().to_vec()));
    let a = m.got(&o, 0, 2 * GOLD + 23_456);
    assert_eq!(m.owed(), owed + a.amount);
    m.books(50 * COIN);
    assert!(m.is_open(&o), "the second part waits");
    m.fill(&o, 1, 5 * GOLD + 100_000, 100_000).unwrap();
    let b = m.got(&o, 1, 5 * GOLD);
    m.books(25 * COIN);
    assert!(!m.is_open(&o));
    let spent = rich - m.e.l.balance(&y);
    assert!(spent < 4_000_000, "the rent of the order came back to the relayer, spent {spent}");
    // Both notes are real money of the owner.
    let to = m.e.l.fund(GOLD);
    let relayer = m.e.relayer.insecure_clone();
    let mut s = m.e.p.spend(&[a, b], &[], 1, SOL, a.amount + b.amount, 0, to.pubkey(), y);
    s.params = set;
    m.e.p.transact(&mut m.e.l, &relayer, &s, SYS).expect("spend the proceeds");
    assert_eq!(m.e.l.balance(&to.pubkey()), GOLD + a.amount + b.amount);
    m.e.check_tree();
}
#[test]
fn honest_paths() {
    honest("deploy", 1);
}
#[test]
fn honest_paths_mainnet_build() {
    honest("mainnet", 3);
}

#[test]
fn opening_fits_into_a_transaction() {
    let mut m = Market::new("mainnet", 3);
    let y = m.e.relayer.insecure_clone();
    let mut most = 0;
    for _ in 0..runs(12) {
        let n = m.e.hide(&m.c, 100 * COIN);
        let o = plan(&mut m.e, &m.c, n, &[part(COIN, 1), part(COIN, 2), part(COIN, 3), part(COIN, 4)], 7 * DAY);
        // Every address is funded by a stranger: the most expensive way.
        for a in [m.e.p.nf_address(&o.spend.nf[0]).0, m.e.p.nf_address(&o.spend.nf[1]).0, o.address] {
            m.e.l.send(&[transfer(y.pubkey(), a, 900_000)], &[&y]).unwrap();
        }
        let buf = upload(&mut m.e.l, m.e.p.id, &y, &o.spend.prove());
        let x = open_ix(&m.e.p, &o, &m.c, buf);
        assert!(tx_size(&[x.clone()], &[&y]) < 1200, "{}", tx_size(&[x.clone()], &[&y]));
        most = most.max(m.e.l.send(&[x], &[&y]).unwrap().cu);
        m.e.p.track(o.spend.cm[0], o.spend.cm[1]);
    }
    println!("opening an order of four parts, set 3, {} runs: up to {most} CU of 1400000", runs(12));
    assert!(most < 1_380_000);
}

/// The filler tries to pay less, in every way there is.
#[test]
fn never_below_the_target() {
    let mut m = Market::new("deploy", 1);
    let o = m.place(100 * COIN, &[part(50 * COIN, 2 * GOLD), part(50 * COIN, 5 * GOLD)], DAY);
    let other = m.place(100 * COIN, &[part(100 * COIN, GOLD)], DAY);
    let (f, y) = (m.filler.pubkey(), m.e.relayer.pubkey());
    let expect = |m: &mut Market, name: &str, ixs: &[Instruction], want: &[u32]| {
        let got = code(m.send(ixs));
        println!("rejected [{name}]: code {got:?}");
        assert!(got.is_some_and(|g| want.contains(&g)), "{name}: {got:?}");
        assert_eq!(token_amount(&mut m.e.l, &m.hands.clone()), 0, "{name}: no coins");
    };
    let (t, x) = (m.take(&o, 0), m.swap(GOLD));
    let s = m.settle(&o, 0, Pay::Exact(2 * GOLD - 1));
    expect(&mut m, "one lamport less", &[t.clone(), s], &[204]);
    let s = m.settle(&o, 0, Pay::Exact(0));
    expect(&mut m, "nothing", &[t.clone(), s], &[204]);
    let s = m.settle(&o, 0, Pay::Keep(0));
    expect(&mut m, "proceeds below the target", &[t.clone(), x.clone(), s], &[204]);
    let (big, s) = (m.swap(2 * GOLD), m.settle(&o, 0, Pay::Keep(1)));
    expect(&mut m, "a cut below the target", &[t.clone(), big.clone(), s], &[204]);
    // The filler names its own price or its own note.
    for (name, p) in [
        ("its own price", Part { min_out: GOLD, ..o.parts[0] }),
        ("price zero", Part { min_out: 0, ..o.parts[0] }),
        ("its own note", Part { note: Note::new(SOL, 0), ..o.parts[0] }),
        ("the target of the other part", o.parts[1]),
        ("the target of another order", other.parts[0]),
    ] {
        let s = settle_ix(&m.e.p, &o, f, y, &p, Pay::Exact(9 * GOLD));
        expect(&mut m, name, &[t.clone(), s], &[209]);
    }
    // The dearer part at the price of the cheaper one.
    let (t1, s) = (m.take(&o, 1), m.settle(&o, 0, Pay::Exact(2 * GOLD)));
    expect(&mut m, "the dearer part for the cheaper price", &[t1, s], &[209]);
    // Coins without a payment.
    expect(&mut m, "take alone", &[t.clone()], &[205]);
    let good = m.settle(&o, 0, Pay::Exact(2 * GOLD));
    expect(&mut m, "payment before the coins", &[good.clone(), t.clone()], &[201]);
    expect(&mut m, "payment alone", &[good.clone()], &[201]);
    let foreign = m.settle(&other, 0, Pay::Exact(GOLD));
    expect(&mut m, "payment for another order", &[t.clone(), foreign], &[205]);
    expect(&mut m, "two takes, one payment", &[t.clone(), t.clone(), good.clone()], &[201]);
    let t1 = m.take(&o, 1);
    expect(&mut m, "both parts, one payment", &[t.clone(), t1.clone(), good.clone()], &[201]);
    expect(&mut m, "the second part after the only payment", &[t.clone(), good.clone(), t1], &[205]);
    // One payment counted for two orders.
    let (a, b) = (m.take(&other, 0), m.swap(3 * GOLD - 1));
    let (s1, s2) = (m.settle(&o, 0, Pay::Exact(2 * GOLD)), m.settle(&other, 0, Pay::Keep(0)));
    expect(&mut m, "one payment for two orders", &[t.clone(), a, b, s1, s2], &[204]);
    // Close in the middle of a sale: the coins would be in two places.
    let c = close_ix(&m.e.p, &o, &m.c, y, Some(o.secret));
    expect(&mut m, "closed while the coins are out", &[t.clone(), c, good.clone()], &[201]);
    // Foreign accounts.
    let thief = m.e.l.fund(GOLD);
    let vault = vault_of(&m.e.p, &m.c.mint);
    for (name, i, a, want) in [("SOL to itself", 3, f, 100), ("rent to itself", 2, f, 100), ("rent to a stranger", 2, thief.pubkey(), 100)] {
        let mut s = good.clone();
        s.accounts[i].pubkey = a;
        expect(&mut m, name, &[t.clone(), s], &[want]);
    }
    let junk = m.e.pump();
    for (name, i, a, want) in [("another coin", 2, bag_of(&m.e.p, &junk.mint), 100), ("vault of another coin", 3, vault_of(&m.e.p, &junk.mint), 100), ("mint of another coin", 5, junk.mint, 110), ("the vault buys from itself", 4, vault, 100)] {
        let mut x = t.clone();
        x.accounts[i].pubkey = a;
        expect(&mut m, name, &[x, good.clone()], &[want]);
    }
    let mut x = t.clone();
    x.data[1] = 2;
    expect(&mut m, "a part that does not exist", &[x.clone(), good.clone()], &[209]);
    x.data[1] = 255;
    expect(&mut m, "part 255", &[x, good.clone()], &[209]);
    // An order written by hand by another program.
    let bytes = m.e.l.data(&o.address).unwrap();
    let fake = Keypair::new().pubkey();
    m.e.l.put(fake, TOKEN, bytes);
    let (mut a, mut b) = (t.clone(), good.clone());
    (a.accounts[0].pubkey, b.accounts[0].pubkey) = (fake, fake);
    expect(&mut m, "an order of another program", &[a, b], &[100]);
    m.books(200 * COIN);

    // After all of it the honest one passes, a replay does not.
    m.send(&[t.clone(), big, good.clone()]).expect("honest");
    m.got(&o, 0, 2 * GOLD);
    let hands = m.hands;
    m.e.l.put(hands, m.c.token, token_account(&m.c.mint, &f, 0));
    let r = code(m.send(&[t, good]));
    assert_eq!(r, Some(209), "the sold part once more");
    m.books(150 * COIN);
}

#[test]
fn cancel_deadline_and_race() {
    let mut m = Market::new("deploy", 1);
    let o = m.place(100 * COIN, &[part(60 * COIN, 2 * GOLD), part(40 * COIN, 5 * GOLD)], DAY);
    // Nobody but the owner, before the deadline.
    assert_eq!(code(m.close(&o, None)), Some(203), "a stranger, too early");
    let mut bad = o.secret;
    bad[0] ^= 1;
    assert_eq!(code(m.close(&o, Some(bad))), Some(105), "a wrong secret");
    assert_eq!(code(m.close(&o, Some(sha(&[b"zqash/cancel/v1", &o.secret])))), Some(105), "the hash instead of the secret");
    let mut x = close_ix(&m.e.p, &o, &m.c, m.filler.pubkey(), Some(o.secret));
    assert_eq!(code(m.send(&[x.clone()])), Some(100), "rent to a stranger");
    let junk = m.e.pump();
    x = close_ix(&m.e.p, &o, &junk, m.e.relayer.pubkey(), Some(o.secret));
    assert_eq!(code(m.send(&[x])), Some(100), "return in another coin");
    // The fill was faster: what is left comes back.
    m.fill(&o, 0, 2 * GOLD, 0).unwrap();
    m.got(&o, 0, 2 * GOLD);
    m.close(&o, Some(o.secret)).unwrap();
    let left = m.back(&o, 40 * COIN);
    m.books(40 * COIN);
    // The cancel was faster: the sale fails as a whole, the filler has lost nothing.
    let (sol, coins) = (m.e.l.balance(&m.filler.pubkey()), token_amount(&mut m.e.l, &m.hands.clone()));
    assert!(m.fill(&o, 1, 5 * GOLD, 0).is_err());
    assert!(m.close(&o, Some(o.secret)).is_err(), "cancelled twice");
    assert!(m.close(&o, None).is_err());
    assert_eq!((sol - 3 * 10_000 <= m.e.l.balance(&m.filler.pubkey()), token_amount(&mut m.e.l, &m.hands.clone())), (true, coins));
    // The returned note goes into a new order, and it runs out this time.
    let o = plan(&mut m.e, &m.c, left, &[part(40 * COIN, GOLD)], DAY);
    m.open(&o).unwrap();
    m.e.l.warp(DAY);
    assert_eq!(code(m.close(&o, None)), Some(203), "the last second is still for the filler");
    m.e.l.warp(1);
    assert_eq!(code(m.fill(&o, 0, 9 * GOLD, 0)), Some(202), "a sale after the deadline");
    m.close(&o, None).unwrap();
    let n = m.back(&o, 40 * COIN);
    m.books(40 * COIN);
    // The coins are the owner's again and can be taken out.
    let s = m.e.out(&m.c, n, 40 * COIN, 0);
    let c = m.c;
    m.e.go(&c, &s).unwrap();
    m.books(0);
}

/// Every public field of the opening, a replay, terms that must not pass.
#[test]
fn forged_opening() {
    let mut m = Market::new("deploy", 1);
    let n = m.e.hide(&m.c, 100 * COIN);
    m.e.hide(&m.c, 900 * COIN);
    let y = m.e.relayer.insecure_clone();
    let o = plan(&mut m.e, &m.c, n, &[part(50 * COIN, 2 * GOLD), part(50 * COIN, 5 * GOLD)], DAY);
    let proof = o.spend.prove();
    let buf = upload(&mut m.e.l, m.e.p.id, &y, &proof);
    let mine = part(50 * COIN, 1);
    let ok = [3, 5];
    // Offsets in the terms: count 0, deadline 1, refund 9, cancel 41, parts 73, ciphertext 233.
    let hash = |p: &Part| sha(&[b"zqash/target/v1", &p.min_out.to_le_bytes(), &to_bytes(&p.note.partial())]);
    let changes: [(&str, &dyn Fn(&mut Spend), &[u32]); 14] = [
        ("a lower target", &|s| s.ext[81..113].copy_from_slice(&hash(&mine)), &ok),
        ("the return to a stranger", &|s| s.ext[9..41].copy_from_slice(&to_bytes(&mine.note.partial())), &ok),
        ("a cancel secret of a stranger", &|s| s.ext[41] ^= 1, &ok),
        ("a longer life", &|s| s.ext[1] ^= 1, &ok),
        ("another ciphertext", &|s| s.ext[300] ^= 1, &ok),
        ("parts of other sizes", &|s| (s.ext[73] += 1, s.ext[113] -= 1).1, &ok),
        ("parts above the amount", &|s| s.ext[73] += 1, &[109]),
        ("more than was hidden", &|s| (s.amount += 1, s.ext[73] += 1).1, &ok),
        ("an empty part", &|s| s.ext[0] = 3, &[209]),
        ("no parts", &|s| s.ext[0] = 0, &[209]),
        ("five parts", &|s| s.ext[0] = 5, &[209]),
        ("a return note nobody can own", &|s| s.ext[9..41].fill(255), &[104]),
        ("another nullifier", &|s| s.nf[1][0] ^= 1, &ok),
        ("swapped change", &|s| s.cm[0] = Note::new(256, 1 << 40).cm(), &ok),
    ];
    for (name, f, want) in changes {
        let mut x = o.clone();
        f(&mut x.spend);
        let got = code(m.e.l.send(&[open_ix(&m.e.p, &x, &m.c, buf)], &[&y]));
        println!("rejected [{name}]: code {got:?}");
        assert!(got.is_some_and(|g| want.contains(&g)), "{name}: {got:?}");
    }
    // The proof of an order is not a proof of an exit, and the other way round.
    let to = m.e.account(&m.c.mint, m.c.token, &y.pubkey(), 0);
    let mut s = o.spend.clone();
    (s.action, s.recipient) = (1, to);
    assert!(ok.contains(&code(m.e.l.send(&[spend_ix(&m.e.p, &s, &m.c, buf)], &[&y])).unwrap()), "an order as an exit");
    let junk = m.e.pump();
    assert_eq!(code(m.e.l.send(&[open_ix(&m.e.p, &o, &junk, buf)], &[&y])), Some(110), "another coin");
    // Honest after all of it, then a replay and a second order for the same note.
    m.e.l.send(&[open_ix(&m.e.p, &o, &m.c, buf)], &[&y]).expect("honest");
    m.e.p.track(o.spend.cm[0], o.spend.cm[1]);
    let b = upload(&mut m.e.l, m.e.p.id, &y, &proof);
    assert_eq!(code(m.e.l.send(&[open_ix(&m.e.p, &o, &m.c, b)], &[&y])), Some(102), "replay");
    let again = plan(&mut m.e, &m.c, n, &[part(COIN, GOLD)], DAY);
    assert_eq!(code(m.open(&again)), Some(102), "a second order for the same coins");
    // After it is closed the same proof does not open it again.
    m.close(&o, Some(o.secret)).unwrap();
    m.back(&o, 100 * COIN);
    let b = upload(&mut m.e.l, m.e.p.id, &y, &proof);
    assert_eq!(code(m.e.l.send(&[open_ix(&m.e.p, &o, &m.c, b)], &[&y])), Some(102), "replay after the end");
    m.books(1000 * COIN);
}

#[test]
fn terms_switch_and_cap() {
    let mut m = Market::new("deploy", 1);
    let n = m.e.hide(&m.c, 100 * COIN);
    for (life, want) in [(7 * DAY + 601, 208), (0, 208), (-5, 208)] {
        let o = plan(&mut m.e, &m.c, n, &[part(COIN, GOLD)], life);
        assert_eq!(code(m.open(&o)), Some(want), "life {life}");
    }
    let admin = m.e.admin.insecure_clone();
    // Coins are open, orders are not: this is how the pool is right after the upgrade.
    m.e.switch(1, FEE).unwrap();
    let o = plan(&mut m.e, &m.c, n, &[part(COIN, GOLD), part(2 * COIN, 2 * GOLD), part(3 * COIN, 3 * GOLD)], DAY);
    assert_eq!(code(m.open(&o)), Some(107), "switched off");
    m.e.switch(2, FEE).unwrap();
    m.open(&o).expect("orders do not depend on the deposits of coins");
    // Everything is off and paused: what was started ends.
    m.e.switch(0, FEE).unwrap();
    m.e.l.send(&[ix(m.e.p.id, 2, &[&[1], &[0; 66]], vec![w(m.e.p.pool), rs(admin.pubkey())])], &[&admin]).unwrap();
    m.fill(&o, 0, GOLD, 0).expect("a sale during a pause");
    m.got(&o, 0, GOLD);
    // The pool is full: the order waits, nothing is lost, and it goes on when there is room.
    let cap = |m: &mut Market, v: u64| m.e.l.send(&[ix(m.e.p.id, 3, &[&[1], &v.to_le_bytes(), &1000u64.to_le_bytes()], vec![w(m.e.p.pool), rs(admin.pubkey())])], &[&admin]).unwrap();
    cap(&mut m, 2 * GOLD);
    assert_eq!(code(m.fill(&o, 1, 2 * GOLD, 0)), Some(108), "no room in the pool");
    cap(&mut m, 3 * GOLD);
    m.fill(&o, 1, 2 * GOLD, 0).expect("there is room");
    m.got(&o, 1, 2 * GOLD);
    assert_eq!(code(m.fill(&o, 2, 3 * GOLD, 0)), Some(108));
    m.close(&o, Some(o.secret)).expect("a cancel does not depend on the cap");
    m.back(&o, 3 * COIN);
    m.books(97 * COIN);
}

/// Somebody sends money and coins to every address of an order.
#[test]
fn griefing() {
    let mut m = Market::new("deploy", 1);
    let o = m.place(10 * COIN, &[part(5 * COIN, GOLD), part(5 * COIN, 2 * GOLD)], DAY);
    let thief = m.e.l.fund(10 * GOLD);
    m.e.l.send(&[transfer(thief.pubkey(), o.address, 777)], &[&thief]).unwrap();
    // Coins of a stranger in the hands of the filler and in the vault.
    let (hands, f, v) = (m.hands, m.filler.pubkey(), vault_of(&m.e.p, &m.c.mint));
    m.e.l.put(hands, m.c.token, token_account(&m.c.mint, &f, 3));
    let mut d = m.e.l.data(&v).unwrap();
    d[64..72].copy_from_slice(&(11 * COIN).to_le_bytes());
    m.e.l.put(v, m.c.token, d);
    m.fill(&o, 1, 2 * GOLD, 0).unwrap();
    m.got(&o, 1, 2 * GOLD);
    m.close(&o, Some(o.secret)).unwrap();
    m.back(&o, 5 * COIN);
    let (t, h) = (m.e.total(&m.c), m.e.held(&m.c));
    assert_eq!((t, h), (5 * COIN, 6 * COIN));
    m.e.check_tree();
}
