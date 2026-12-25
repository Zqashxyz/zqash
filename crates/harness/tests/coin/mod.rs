//! A pool with coins in LiteSVM: common to the tests of bags and orders.
#![allow(dead_code)]
use solana_address::Address;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_signer::Signer;
use zqash_core::note::{CT_LEN, to_bytes};
use zqash_harness::chain::{Chain, Local, Sent};
pub use zqash_harness::client::*;
use zqash_harness::so;

pub const GOLD: u64 = 1_000_000_000;
pub const COIN: u64 = 1_000_000;
pub const FEE: u32 = 1_000_000;
pub const TOKEN_2022: Address = Address::from_str_const("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
pub const ATA: Address = Address::from_str_const("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

/// A Token-2022 mint with these extensions.
pub fn mint22(ext: &[(u16, usize)]) -> Vec<u8> {
    let mut d = mint_account(1 << 60, 6);
    if ext.is_empty() {
        return d;
    }
    d.resize(165, 0);
    d.push(1);
    for (kind, len) in ext {
        d.extend_from_slice(&kind.to_le_bytes());
        d.extend_from_slice(&(*len as u16).to_le_bytes());
        d.resize(d.len() + len, 0);
    }
    d
}
/// What pump.fun makes: MetadataPointer and TokenMetadata.
pub const PUMP: &[(u16, usize)] = &[(18, 64), (19, 163)];

pub struct Env {
    pub l: Local,
    pub admin: Keypair,
    pub user: Keypair,
    pub relayer: Keypair,
    pub p: Pool,
    pub set: u8,
}
#[derive(Clone, Copy)]
pub struct Coin {
    pub mint: Address,
    pub token: Address,
    pub number: u32,
    pub mine: Address,
    pub relayer: Address,
}
pub fn env(build: &str, set: u8) -> Env {
    let id = Keypair::new().pubkey();
    let mut l = Local::new(&so(build), id);
    let [admin, user, relayer] = [0; 3].map(|_| l.fund(1000 * GOLD));
    let (p, _) = Pool::create(&mut l, id, &admin, &Config::default()).expect("init");
    let mut e = Env { l, admin, user, relayer, p, set };
    e.switch(1, FEE).unwrap();
    e
}
pub fn bag_of(p: &Pool, mint: &Address) -> Address {
    Address::find_program_address(&[b"bag", p.pool.as_ref(), mint.as_ref()], &p.id).0
}
pub fn vault_of(p: &Pool, mint: &Address) -> Address {
    Address::find_program_address(&[b"bag_vault", bag_of(p, mint).as_ref()], &p.id).0
}
pub fn configure_ix(p: &Pool, who: Address, open: u8, fee: u32) -> Instruction {
    ix(p.id, 15, &[&[open], &fee.to_le_bytes()], vec![w(p.pool), rs(who)])
}
pub fn add_ix(p: &Pool, mint: Address, token: Address, payer: Address) -> Instruction {
    ix(p.id, 16, &[&[6]], vec![w(p.pool), w(bag_of(p, &mint)), w(vault_of(p, &mint)), r(mint), ws(payer), r(SYS), r(token)])
}
pub fn deposit_ix(p: &Pool, who: Address, c: &Coin, n: &Note) -> Instruction {
    let acc = vec![w(p.pool), w(p.tree), ws(who), w(bag_of(p, &c.mint)), w(vault_of(p, &c.mint)), w(c.mine), r(c.mint), w(p.vault(SOL)), r(SYS), r(c.token)];
    ix(p.id, 17, &[&n.amount.to_le_bytes(), &to_bytes(&n.partial()), &[7; CT_LEN]], acc)
}
pub fn spend_ix(p: &Pool, s: &Spend, c: &Coin, buffer: Address) -> Instruction {
    let n = s.nf.map(|n| p.nf_address(&n));
    let mut acc = vec![w(p.pool), w(p.tree), w(buffer), ws(s.relayer), w(n[0].0), w(n[1].0), r(SYS), w(bag_of(p, &c.mint)), w(vault_of(p, &c.mint)), r(c.mint), r(c.token), w(s.recipient)];
    if s.fee > 0 {
        acc.push(w(c.relayer));
    }
    let d: [&[u8]; 12] = [
        &[s.params, s.action],
        &s.asset.to_le_bytes(),
        &[n[0].1, n[1].1],
        &s.amount.to_le_bytes(),
        &s.fee.to_le_bytes(),
        &s.seq.to_le_bytes(),
        &to_bytes(&s.nf[0]),
        &to_bytes(&s.nf[1]),
        &to_bytes(&s.cm[0]),
        &to_bytes(&s.cm[1]),
        &s.cts,
        &[],
    ];
    ix(p.id, 18, &d, acc)
}
pub fn code(r: Sent) -> Option<u32> {
    match r {
        Ok(d) => panic!("passed: {}", d.sig),
        Err(e) => e.code,
    }
}
pub fn event(logs: &[String], kind: u8) -> Vec<u8> {
    use base64::Engine;
    logs.iter()
        .filter_map(|l| base64::engine::general_purpose::STANDARD.decode(l.strip_prefix("Program data: ")?).ok())
        .find(|b| b[..4] == [b'Z', b'Q', b'1', kind])
        .expect("event")
}
impl Env {
    pub fn switch(&mut self, open: u8, fee: u32) -> Sent {
        let a = self.admin.insecure_clone();
        self.l.send(&[configure_ix(&self.p, a.pubkey(), open, fee)], &[&a])
    }
    pub fn mint(&mut self, token: Address, data: Vec<u8>) -> Address {
        let m = Keypair::new().pubkey();
        self.l.put(m, token, data);
        m
    }
    pub fn account(&mut self, mint: &Address, token: Address, owner: &Address, amount: u64) -> Address {
        let a = Keypair::new().pubkey();
        self.l.put(a, token, token_account(mint, owner, amount));
        a
    }
    pub fn coin(&mut self, token: Address, data: Vec<u8>) -> Coin {
        let mint = self.mint(token, data);
        let user = self.user.insecure_clone();
        let d = self.l.send(&[add_ix(&self.p, mint, token, user.pubkey())], &[&user]).expect("add");
        let ev = event(&d.logs, 5);
        assert_eq!(ev[42..74], *mint.as_ref());
        let number = u32::from_le_bytes(ev[36..40].try_into().unwrap());
        let (u, y) = (user.pubkey(), self.relayer.pubkey());
        Coin { mint, token, number, mine: self.account(&mint, token, &u, 1 << 50), relayer: self.account(&mint, token, &y, 0) }
    }
    pub fn pump(&mut self) -> Coin {
        self.coin(TOKEN_2022, mint22(PUMP))
    }
    pub fn hide(&mut self, c: &Coin, amount: u64) -> Note {
        let n = Note::new(c.number, amount);
        let user = self.user.insecure_clone();
        self.l.send(&[deposit_ix(&self.p, user.pubkey(), c, &n)], &[&user]).expect("deposit");
        let i = self.p.track(n.cm(), [0; 8]);
        n.at(i)
    }
    /// Taking out with change, to a new token account.
    pub fn out(&mut self, c: &Coin, n: Note, amount: u64, fee: u64) -> Spend {
        let owner = Keypair::new().pubkey();
        let to = self.account(&c.mint, c.token, &owner, 0);
        let mut s = self.p.spend(&[n], &[Note::new(n.asset, n.amount.saturating_sub(amount + fee))], 1, c.number, amount, fee, to, self.relayer.pubkey());
        s.params = self.set;
        s
    }
    pub fn go(&mut self, c: &Coin, s: &Spend) -> Sent {
        let y = self.relayer.insecure_clone();
        let buf = upload(&mut self.l, self.p.id, &y, &s.prove());
        let done = self.l.send(&[spend_ix(&self.p, s, c, buf)], &[&y])?;
        self.p.track(s.cm[0], s.cm[1]);
        Ok(done)
    }
    pub fn total(&mut self, c: &Coin) -> u64 {
        let d = self.l.data(&bag_of(&self.p, &c.mint)).unwrap();
        u64::from_le_bytes(d[72..80].try_into().unwrap())
    }
    pub fn held(&mut self, c: &Coin) -> u64 {
        token_amount(&mut self.l, &vault_of(&self.p, &c.mint))
    }
    pub fn check_tree(&mut self) {
        let d = self.l.data(&self.p.tree).unwrap();
        let u = |at: usize| u64::from_le_bytes(d[at..at + 8].try_into().unwrap());
        assert_eq!((u(40), u(48)), (self.p.notes.next as u64, self.p.seq));
        let at = TREE_HEAD + 32 * (self.p.seq % u(56)) as usize;
        assert_eq!(d[at..at + 32], to_bytes(&self.p.notes.root()));
    }
}

/// ZQASH_RUNS: more runs for a careful measurement of CU.
pub fn runs(usual: usize) -> usize {
    std::env::var("ZQASH_RUNS").ok().and_then(|n| n.parse().ok()).unwrap_or(usual)
}
