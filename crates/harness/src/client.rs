//! Program client: addresses, instructions, statement, proof (SPEC.md).
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_signer::Signer;
use zqash_core::Native;
use zqash_core::air::NUM_PUBLIC;
use zqash_core::note::{self, CT_LEN, Context, Digest, to_bytes};
use zqash_core::params::{P1, P2, P3, Set};
use p3_field::{BasedVectorSpace, ExtensionField, TwoAdicField};
use zqash_prover::P5;
use zqash_prover::air::F;
use zqash_prover::air::{Cells, Input, Output, Witness};
use zqash_prover::testkit::Tree;

use crate::chain::{CHUNK, Chain, Done, Failed, Sent};

pub const SYS: Address = Address::new_from_array([0; 32]);
pub const TOKEN: Address = Address::from_str_const("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const SYSVAR_IXS: Address = Address::from_str_const("Sysvar1nstructions1111111111111111111111111");
pub const SOL: u32 = 1;
pub const ZEC: u32 = 2;
pub const TREE_HEAD: usize = 832;

pub fn w(a: Address) -> AccountMeta {
    AccountMeta::new(a, false)
}
pub fn ws(a: Address) -> AccountMeta {
    AccountMeta::new(a, true)
}
pub fn r(a: Address) -> AccountMeta {
    AccountMeta::new_readonly(a, false)
}
pub fn rs(a: Address) -> AccountMeta {
    AccountMeta::new_readonly(a, true)
}
pub fn ix(id: Address, tag: u8, data: &[&[u8]], acc: Vec<AccountMeta>) -> Instruction {
    Instruction { program_id: id, accounts: acc, data: [&[tag], &data.concat()[..]].concat() }
}
pub fn create(from: Address, to: Address, lamports: u64, space: u64, owner: Address) -> Instruction {
    let data = [&0u32.to_le_bytes()[..], &lamports.to_le_bytes(), &space.to_le_bytes(), owner.as_ref()].concat();
    Instruction { program_id: SYS, accounts: vec![ws(from), ws(to)], data }
}
pub fn transfer(from: Address, to: Address, lamports: u64) -> Instruction {
    let data = [&2u32.to_le_bytes()[..], &lamports.to_le_bytes()].concat();
    Instruction { program_id: SYS, accounts: vec![ws(from), w(to)], data }
}

/// 32 random bytes from the OS (secrets and prover masks).
pub fn random32() -> [u8; 32] {
    use std::io::Read;
    let mut b = [0; 32];
    std::fs::File::open("/dev/urandom").unwrap().read_exact(&mut b).unwrap();
    b
}
pub fn random_digest() -> Digest {
    loop {
        let mut b = random32();
        b.chunks_mut(4).for_each(|c| c[3] &= 0x7f);
        if let Some(d) = note::digest(&b) {
            return d;
        }
    }
}

/// A note known to its owner.
#[derive(Clone, Copy, Debug)]
pub struct Note {
    pub sk: Digest,
    pub rho: Digest,
    pub asset: u32,
    pub amount: u64,
    pub index: u32,
}
impl Note {
    pub fn new(asset: u32, amount: u64) -> Self {
        Self { sk: random_digest(), rho: random_digest(), asset, amount, index: u32::MAX }
    }
    pub fn partial(&self) -> Digest {
        note::partial(&note::owner(&self.sk), &self.rho)
    }
    pub fn cm(&self) -> Digest {
        note::commitment(&self.partial(), self.asset, self.amount)
    }
    pub fn at(self, index: u32) -> Self {
        Self { index, ..self }
    }
}

/// Pool addresses and the off-chain tree.
pub struct Pool {
    pub id: Address,
    pub pool: Address,
    pub tree: Address,
    pub cluster: [u8; 32],
    pub mints: Vec<Address>,
    pub notes: Tree,
    pub seq: u64,
}
pub struct Config {
    pub pool_id: u16,
    pub cap: u64,
    pub min_deposit: u64,
    pub fee_bps: u16,
    pub fee_signer: Address,
    pub treasury: Address,
    pub roots: usize,
}
impl Default for Config {
    fn default() -> Self {
        Self { pool_id: 0, cap: 1_000_000_000_000, min_deposit: 1000, fee_bps: 0, fee_signer: SYS, treasury: SYS, roots: 512 }
    }
}
pub fn pool_address(id: &Address, creator: &Address, pool_id: u16) -> Address {
    Address::find_program_address(&[b"pool", creator.as_ref(), &pool_id.to_le_bytes()], id).0
}
pub fn init_ix(id: Address, creator: Address, tree: Address, cluster: &[u8; 32], c: &Config) -> Instruction {
    let pool = pool_address(&id, &creator, c.pool_id);
    let vault = Address::find_program_address(&[b"vault", pool.as_ref(), &[SOL as u8]], &id).0;
    let d: [&[u8]; 7] = [&c.pool_id.to_le_bytes(), cluster, &c.cap.to_le_bytes(), &c.min_deposit.to_le_bytes(), &c.fee_bps.to_le_bytes(), c.fee_signer.as_ref(), c.treasury.as_ref()];
    ix(id, 0, &d, vec![w(pool), w(tree), w(vault), ws(creator), r(SYS)])
}
impl Pool {
    pub fn create(l: &mut dyn Chain, id: Address, creator: &Keypair, c: &Config) -> Result<(Self, Done), Failed> {
        let cluster = l.genesis();
        let tree = Keypair::new();
        let space = TREE_HEAD + 32 * c.roots;
        let rent = l.rent(space);
        let me = creator.pubkey();
        let done = l.send(&[create(me, tree.pubkey(), rent, space as u64, id), init_ix(id, me, tree.pubkey(), &cluster, c)], &[creator, &tree])?;
        let pool = pool_address(&id, &me, c.pool_id);
        Ok((Self { id, pool, tree: tree.pubkey(), cluster, mints: vec![SYS], notes: Tree::default(), seq: 0 }, done))
    }
    pub fn vault(&self, asset: u32) -> Address {
        Address::find_program_address(&[b"vault", self.pool.as_ref(), &[asset as u8]], &self.id).0
    }
    pub fn nf_address(&self, nf: &Digest) -> (Address, u8) {
        Address::find_program_address(&[b"nf", self.pool.as_ref(), &to_bytes(nf)], &self.id)
    }
    pub fn add_asset(&mut self, l: &mut dyn Chain, admin: &Keypair, mint: Address, cap: u64) -> Sent {
        let v = self.vault(self.mints.len() as u32 + 1);
        let r = l.send(
            &[ix(self.id, 1, &[&cap.to_le_bytes(), &1u64.to_le_bytes()], vec![w(self.pool), w(v), r(mint), ws(admin.pubkey()), r(SYS), r(TOKEN)])],
            &[admin],
        )?;
        self.mints.push(mint);
        Ok(r)
    }
    pub fn deposit_ix(&self, who: Address, source: Option<Address>, fee_signer: Option<Address>, n: &Note, fee: u64) -> Instruction {
        let mut acc = vec![w(self.pool), w(self.tree), ws(who), w(self.vault(n.asset)), fee_signer.map_or(r(SYS), rs), r(if source.is_some() { TOKEN } else { SYS })];
        acc.extend(source.map(w));
        ix(self.id, 7, &[&[n.asset as u8], &n.amount.to_le_bytes(), &fee.to_le_bytes(), &to_bytes(&n.partial()), &[7; CT_LEN]], acc)
    }
    pub fn track(&mut self, a: Digest, b: Digest) -> u32 {
        self.seq += 1;
        self.notes.push(a, b)
    }
    pub fn deposit(&mut self, l: &mut dyn Chain, who: &Keypair, source: Option<Address>, asset: u32, amount: u64) -> Result<(Note, Done), Failed> {
        let n = Note::new(asset, amount);
        let done = l.send(&[self.deposit_ix(who.pubkey(), source, None, &n, 0)], &[who])?;
        let i = self.track(n.cm(), [0; 8]);
        Ok((n.at(i), done))
    }
    pub fn input(&self, n: &Note) -> Input {
        if n.amount == 0 {
            return Input::dummy(n.sk, n.rho);
        }
        Input { sk: n.sk, rho: n.rho, amount: n.amount, index: n.index, path: self.notes.path(n.index) }
    }
    /// Statement for a spend: up to two inputs, change and transfer are hidden.
    pub fn spend(&self, inputs: &[Note], outputs: &[Note], action: u8, asset: u32, amount: u64, fee: u64, recipient: Address, relayer: Address) -> Spend {
        let pad = |v: &[Note]| -> [Note; 2] { core::array::from_fn(|i| v.get(i).copied().unwrap_or_else(|| Note::new(inputs[0].asset, 0))) };
        let (i, o) = (pad(inputs), pad(outputs));
        let witness = Witness { asset: inputs[0].asset, inputs: [self.input(&i[0]), self.input(&i[1])], outputs: o.map(|n| Output { partial: n.partial(), amount: n.amount }) };
        Spend {
            id: self.id,
            pool: self.pool,
            cluster: self.cluster,
            params: 1,
            action,
            asset,
            amount,
            fee,
            seq: self.seq,
            root: self.notes.root(),
            nf: witness.inputs.each_ref().map(|i| i.nullifier()),
            cm: o.map(|n| n.cm()),
            recipient,
            relayer,
            cts: vec![9; 2 * CT_LEN],
            ext: vec![],
            witness,
        }
    }
    pub fn transact_ix(&self, s: &Spend, buffer: Address, fee_token: Address) -> Instruction {
        let n = s.nf.map(|n| self.nf_address(&n));
        let mut acc = vec![w(self.pool), w(self.tree), w(buffer), ws(s.relayer), w(n[0].0), w(n[1].0), r(SYS)];
        if s.amount.saturating_add(s.fee) > 0 {
            acc.push(w(self.vault(s.asset)));
            if s.asset != SOL {
                acc.extend([w(fee_token), r(TOKEN)]);
            }
        }
        let mut ext = vec![];
        if s.action == 1 {
            acc.push(w(s.recipient));
        }
        if s.action == 2 {
            let (o, b1) = Address::find_program_address(&[b"order", &to_bytes(&s.nf[0])], &self.id);
            let (t, b2) = Address::find_program_address(&[b"order_token", o.as_ref()], &self.id);
            acc.extend([w(o), w(t), r(self.mints[s.asset as usize - 1])]);
            ext = [&[b1, b2][..], &s.ext].concat();
        }
        let d: [&[u8]; 10] = [
            &[s.params, s.action, s.asset as u8, n[0].1, n[1].1],
            &s.amount.to_le_bytes(),
            &s.fee.to_le_bytes(),
            &s.seq.to_le_bytes(),
            &to_bytes(&s.nf[0]),
            &to_bytes(&s.nf[1]),
            &to_bytes(&s.cm[0]),
            &to_bytes(&s.cm[1]),
            &s.cts,
            &ext,
        ];
        ix(self.id, 14, &d, acc)
    }
    /// Uploads the proof and spends. On success adds the outputs to the off-chain tree.
    pub fn transact(&mut self, l: &mut dyn Chain, relayer: &Keypair, s: &Spend, fee_token: Address) -> Sent {
        let buf = upload(l, self.id, relayer, &s.prove());
        let done = l.send(&[self.transact_ix(s, buf, fee_token)], &[relayer])?;
        self.track(s.cm[0], s.cm[1]);
        Ok(done)
    }
}

/// Statement and witness. Fields are open: attack tests corrupt them one by one.
#[derive(Clone, Debug)]
pub struct Spend {
    pub id: Address,
    pub pool: Address,
    pub cluster: [u8; 32],
    pub params: u8,
    pub action: u8,
    pub asset: u32,
    pub amount: u64,
    pub fee: u64,
    pub seq: u64,
    pub root: Digest,
    pub nf: [Digest; 2],
    pub cm: [Digest; 2],
    pub recipient: Address,
    pub relayer: Address,
    pub cts: Vec<u8>,
    pub ext: Vec<u8>,
    pub witness: Witness,
}
impl Spend {
    pub fn publics(&self) -> [u32; NUM_PUBLIC] {
        let c = Context {
            program: self.id.as_array(),
            pool: self.pool.as_array(),
            cluster: &self.cluster,
            params: self.params,
            action: self.action,
            asset: self.asset,
            amount: self.amount,
            fee: self.fee,
            recipient: self.recipient.as_array(),
            relayer: self.relayer.as_array(),
            cts: &self.cts,
            ext: &self.ext,
        };
        note::publics([&self.nf[0], &self.nf[1]], &self.root, [&self.cm[0], &self.cm[1]], self.asset, self.amount.wrapping_add(self.fee), &c.hash::<Native>())
    }
    pub fn cells(&self) -> Cells {
        Cells::new(&self.witness, self.amount.wrapping_add(self.fee))
    }
    pub fn prove(&self) -> Vec<u8> {
        match self.params {
            2 => self.prove_set::<P2>(),
            3 => self.prove_set::<P3>(),
            _ => self.prove_set::<P1>(),
        }
    }
    pub fn prove_set<T: Set>(&self) -> Vec<u8> {
        self.prove_with::<T, P5>()
    }
    pub fn prove_with<T: Set, X: ExtensionField<F> + TwoAdicField + BasedVectorSpace<F>>(&self) -> Vec<u8> {
        words(&zqash_prover::prove::<T, X>(&self.cells(), &self.publics(), random32()))
    }
}
pub fn words(v: &[u32]) -> Vec<u8> {
    v.iter().flat_map(|x| x.to_le_bytes()).collect()
}

pub fn write_ix(id: Address, buf: Address, authority: Address, at: usize, bytes: &[u8]) -> Instruction {
    ix(id, 9, &[&(at as u32).to_le_bytes(), bytes], vec![w(buf), rs(authority)])
}
/// Creates the buffer and writes the proof. Number of transactions: 1 + ceil(bytes / CHUNK).
pub fn upload(l: &mut dyn Chain, id: Address, relayer: &Keypair, proof: &[u8]) -> Address {
    let buf = Keypair::new();
    let size = proof.len() + 64;
    let rent = l.rent(size);
    let (b, me) = (buf.pubkey(), relayer.pubkey());
    l.send(&[create(me, b, rent, size as u64, id), ix(id, 8, &[], vec![w(b), rs(me)])], &[relayer, &buf]).expect("buffer");
    let txs = proof.chunks(CHUNK).enumerate().map(|(i, c)| vec![write_ix(id, b, me, i * CHUNK, c)]).collect();
    l.send_many(txs, relayer);
    b
}

/// Raw SPL token account (for LiteSVM).
pub fn token_account(mint: &Address, owner: &Address, amount: u64) -> Vec<u8> {
    let mut d = vec![0u8; 165];
    d[..32].copy_from_slice(mint.as_ref());
    d[32..64].copy_from_slice(owner.as_ref());
    d[64..72].copy_from_slice(&amount.to_le_bytes());
    d[108] = 1;
    d
}
pub fn mint_account(supply: u64, decimals: u8) -> Vec<u8> {
    let mut d = vec![0u8; 82];
    d[36..44].copy_from_slice(&supply.to_le_bytes());
    d[44] = decimals;
    d[45] = 1;
    d
}
pub fn token_amount(l: &mut dyn Chain, a: &Address) -> u64 {
    u64::from_le_bytes(l.data(a).expect("token account")[64..72].try_into().unwrap())
}
