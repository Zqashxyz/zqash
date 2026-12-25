//! Program accounts (SPEC.md, section 7).
use crate::host::Sbf;
use crate::{ensure, err, *};
use core::mem::size_of;
use pinocchio::{
    cpi::{Seed, Signer},
    sysvars::{rent::Rent, Sysvar},
    AccountView, Address, ProgramResult,
};
use pinocchio_system::instructions::{Allocate, Assign, CreateAccount, Transfer};
use zqash_core::air::DEPTH;
use zqash_core::generated::ZEROS;
use zqash_core::note::Digest;
use zqash_core::poseidon2::compress;
use zqash_core::Host;

pub const POOL_SEED: &[u8] = b"pool";
pub const VAULT_SEED: &[u8] = b"vault";
pub const NF_SEED: &[u8] = b"nf";
pub const SOL: u8 = 1;
/// New coins and deposits of coins.
pub const OPEN_BAGS: u8 = 1;
/// New orders.
pub const OPEN_ORDERS: u8 = 2;
pub const MAX_ASSETS: usize = 8;
pub const MAX_FEE_BPS: u16 = 100;
/// No deposits are accepted beyond this leaf: the space is left for spends and refunds.
pub const DEPOSIT_LEAVES: u64 = 3 << (DEPTH - 2);

const POOL_MAGIC: [u8; 8] = *b"ZQPOOL01";
const TREE_MAGIC: [u8; 8] = *b"ZQTREE01";
const BUF_MAGIC: [u8; 8] = *b"ZQPROOF1";

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Asset {
    pub mint: [u8; 32],
    /// How much the pool owes to note owners.
    pub total: u64,
    pub cap: u64,
    pub min_deposit: u64,
    pub fees: u64,
    pub vault_bump: u8,
    pub decimals: u8,
    _reserved: [u8; 30],
}
#[repr(C)]
pub struct Pool {
    magic: [u8; 8],
    pub creator: [u8; 32],
    pub admin: [u8; 32],
    pub pending_admin: [u8; 32],
    pub fee_signer: [u8; 32],
    pub treasury: [u8; 32],
    pub cluster: [u8; 32],
    pub tree: [u8; 32],
    pub id: [u8; 2],
    pub fee_bps: u16,
    pub bump: u8,
    pub paused: u8,
    pub assets: u8,
    _pad: u8,
    /// How many coins were added (bags.rs).
    pub bags: u32,
    /// Flat fee for hiding a coin, lamports.
    pub bag_fee: u32,
    /// Bits OPEN_BAGS and OPEN_ORDERS. Without them nothing new starts, what was started always ends.
    pub open: u8,
    _reserved: [u8; 7],
    pub asset: [Asset; MAX_ASSETS],
}
const _: () = assert!(size_of::<Pool>() == 1024 && size_of::<Asset>() == 96);

pub fn pool_mut<'a>(a: &'a mut AccountView, id: &Address) -> Result<&'a mut Pool, ProgramError> {
    ensure(a.owned_by(id) && a.data_len() == size_of::<Pool>(), E_ACCOUNT)?;
    // SAFETY: owner and length are checked, account data is aligned to 8, fields accept any bits.
    // The reference does not outlive `a` and does not survive a CPI.
    let p = unsafe { &mut *(a.borrow_unchecked_mut().as_mut_ptr() as *mut Pool) };
    ensure(p.magic == POOL_MAGIC, E_ACCOUNT)?;
    Ok(p)
}
impl Pool {
    pub fn asset(&mut self, asset: u8) -> Result<&mut Asset, ProgramError> {
        ensure(asset >= 1 && asset <= self.assets, E_ASSET)?;
        Ok(&mut self.asset[asset as usize - 1])
    }
    /// The asset whose vault lies at this address.
    pub fn asset_of_vault(&self, id: &Address, pool: &Address, vault: &[u8; 32]) -> Result<u8, ProgramError> {
        for a in 1..=self.assets {
            if &vault_address(id, pool, a, self.asset[a as usize - 1].vault_bump) == vault {
                return Ok(a);
            }
        }
        Err(err(E_ACCOUNT))
    }
    pub fn only_admin(&self, a: &AccountView) -> ProgramResult {
        ensure(a.is_signer() && a.address().as_array() == &self.admin, E_AUTH)
    }
    /// Creates a Pool in an empty account.
    pub fn init<'a>(a: &'a mut AccountView, id: &Address) -> Result<&'a mut Pool, ProgramError> {
        ensure(a.owned_by(id) && a.data_len() == size_of::<Pool>(), E_ACCOUNT)?;
        // SAFETY: as in pool_mut.
        let p = unsafe { &mut *(a.borrow_unchecked_mut().as_mut_ptr() as *mut Pool) };
        ensure(p.magic == [0; 8], E_EXISTS)?;
        p.magic = POOL_MAGIC;
        Ok(p)
    }
}
/// Vault address. The bump was found at creation, so a hash is enough.
pub fn vault_address(id: &Address, pool: &Address, asset: u8, bump: u8) -> [u8; 32] {
    derived(&[VAULT_SEED, pool.as_ref(), &[asset], &[bump], id.as_ref()])
}
/// The address of seeds, a known bump and a program.
#[inline(always)]
pub fn derived<const N: usize>(parts: &[&[u8]; N]) -> [u8; 32] {
    let mut all = [&b"ProgramDerivedAddress"[..]; 6];
    all[..N].copy_from_slice(parts);
    let mut out = [0; 32];
    Sbf::sha256(&all[..N + 1], &mut out);
    out
}
pub fn find_pda(seeds: &[&[u8]], id: &Address) -> Result<([u8; 32], u8), ProgramError> {
    let (mut out, mut bump) = ([0u8; 32], 0u8);
    #[cfg(target_os = "solana")]
    // SAFETY: slices and output buffers are alive, lengths are passed.
    let r = unsafe {
        pinocchio::syscalls::sol_try_find_program_address(seeds.as_ptr() as *const u8, seeds.len() as u64, id.as_ref().as_ptr(), out.as_mut_ptr(), &mut bump)
    };
    #[cfg(not(target_os = "solana"))]
    let r = {
        let _ = (seeds, id, &mut out, &mut bump);
        1u64
    };
    ensure(r == 0, E_ACCOUNT)?;
    Ok((out, bump))
}

#[repr(C)]
pub struct Tree {
    magic: [u8; 8],
    pub pool: [u8; 32],
    pub next: u64,
    pub seq: u64,
    pub capacity: u64,
    filled: [Digest; DEPTH],
}
const TREE_HEAD: usize = size_of::<Tree>();
const _: () = assert!(TREE_HEAD == 832);

/// Position of the added pair of leaves.
pub struct Placed {
    pub index: u64,
    pub seq: u64,
    pub root: Digest,
}
pub struct TreeRef<'a> {
    pub head: &'a mut Tree,
    roots: &'a mut [Digest],
}
fn tree_parts<'a>(a: &'a mut AccountView, id: &Address) -> Result<TreeRef<'a>, ProgramError> {
    let len = a.data_len();
    ensure(a.owned_by(id) && len >= TREE_HEAD + 16 * 32 && (len - TREE_HEAD) % 32 == 0, E_ACCOUNT)?;
    let p = unsafe { a.borrow_unchecked_mut() }.as_mut_ptr();
    // SAFETY: owner and length are checked, the parts do not overlap, alignment 8, any bits are allowed.
    unsafe {
        Ok(TreeRef {
            head: &mut *(p as *mut Tree),
            roots: core::slice::from_raw_parts_mut(p.add(TREE_HEAD) as *mut Digest, (len - TREE_HEAD) / 32),
        })
    }
}
/// The tree of this pool. The address is compared with the one stored in Pool.
pub fn tree_mut<'a>(a: &'a mut AccountView, id: &Address, pool: &Pool) -> Result<TreeRef<'a>, ProgramError> {
    ensure(a.address().as_array() == &pool.tree, E_ACCOUNT)?;
    let t = tree_parts(a, id)?;
    ensure(t.head.magic == TREE_MAGIC, E_ACCOUNT)?;
    Ok(t)
}
pub fn init_tree(a: &mut AccountView, id: &Address, pool: &Address) -> ProgramResult {
    let t = tree_parts(a, id)?;
    ensure(t.head.magic == [0; 8], E_EXISTS)?;
    t.head.magic = TREE_MAGIC;
    t.head.pool = pool.to_bytes();
    t.head.next = 0;
    t.head.seq = 0;
    t.head.capacity = t.roots.len() as u64;
    t.roots[0] = ZEROS[DEPTH];
    Ok(())
}
impl TreeRef<'_> {
    pub fn root(&self, seq: u64) -> Result<Digest, ProgramError> {
        let cap = self.roots.len() as u64;
        ensure(seq <= self.head.seq && self.head.seq - seq < cap, E_ROOT)?;
        Ok(self.roots[(seq % cap) as usize])
    }
    #[inline(never)]
    pub fn insert(&mut self, a: &Digest, b: &Digest) -> Result<Placed, ProgramError> {
        let index = self.head.next;
        ensure(index + 2 <= 1 << DEPTH, E_FULL)?;
        let mut h = compress(a, b);
        for l in 1..DEPTH {
            if (index >> l) & 1 == 0 {
                self.head.filled[l] = h;
                h = compress(&h, &ZEROS[l]);
            } else {
                h = compress(&self.head.filled[l], &h);
            }
        }
        self.head.next = index + 2;
        self.head.seq += 1;
        let seq = self.head.seq;
        let cap = self.roots.len() as u64;
        self.roots[(seq % cap) as usize] = h;
        Ok(Placed { index, seq, root: h })
    }
}

/// A PDA may have been funded beforehand to break CreateAccount: then we allocate the space ourselves.
#[inline(never)]
pub fn create_pda(payer: &AccountView, acc: &mut AccountView, space: usize, owner: &Address, signer: &[Signer]) -> ProgramResult {
    let need = Rent::get()?.try_minimum_balance(space)?;
    let have = acc.lamports();
    if have == 0 {
        return CreateAccount { from: payer, to: acc, lamports: need, space: space as u64, owner }.invoke_signed(signer);
    }
    if have < need {
        Transfer { from: payer, to: acc, lamports: need - have }.invoke()?;
    }
    Allocate { account: acc, space: space as u64 }.invoke_signed(signer)?;
    Assign { account: acc, owner }.invoke_signed(signer)
}
/// Takes a nullifier. The system program itself checks the address: the signature of another PDA does not fit.
pub fn spend(payer: &AccountView, acc: &mut AccountView, id: &Address, pool: &Address, nf: &[u8], bump: u8) -> ProgramResult {
    let b = [bump];
    let seeds = [Seed::from(NF_SEED), Seed::from(pool.as_ref()), Seed::from(nf), Seed::from(b.as_ref())];
    create_pda(payer, acc, 0, id, &[Signer::from(&seeds)])
}

// ---- Proof buffer

pub const BUF_HEAD: usize = 64;
pub fn check_buffer(buf: &AccountView, id: &Address, authority: &AccountView) -> ProgramResult {
    ensure(buf.owned_by(id), E_ACCOUNT)?;
    // SAFETY: read only, there are no other references to the data.
    let b = unsafe { buf.borrow_unchecked() };
    ensure(b.len() > BUF_HEAD && b[..8] == BUF_MAGIC, E_ACCOUNT)?;
    ensure(authority.is_signer() && &b[8..40] == authority.address().as_ref(), E_AUTH)
}
pub fn init_buffer(buf: &mut AccountView, id: &Address, authority: &AccountView) -> ProgramResult {
    ensure(authority.is_signer(), E_AUTH)?;
    ensure(buf.owned_by(id), E_ACCOUNT)?;
    let mut b = buf.try_borrow_mut()?;
    ensure(b.len() > BUF_HEAD, E_ACCOUNT)?;
    ensure(b[..8] == [0; 8], E_EXISTS)?;
    b[..8].copy_from_slice(&BUF_MAGIC);
    b[8..40].copy_from_slice(authority.address().as_ref());
    let n = (b.len() - BUF_HEAD) as u32;
    b[40..44].copy_from_slice(&n.to_le_bytes());
    Ok(())
}
pub fn proof_words(d: &[u8]) -> Result<&[u32], ProgramError> {
    // SAFETY: any bits are a u32, unaligned edges are rejected.
    let (a, w, z) = unsafe { d[BUF_HEAD..].align_to::<u32>() };
    ensure(a.is_empty() && z.is_empty(), E_ACCOUNT)?;
    Ok(w)
}
/// Closes the buffer and returns the rent deposit.
pub fn close(acc: &mut AccountView, to: &mut AccountView) -> ProgramResult {
    ensure(acc.address() != to.address(), E_ACCOUNT)?;
    to.set_lamports(to.lamports().checked_add(acc.lamports()).ok_or(ProgramError::ArithmeticOverflow)?);
    acc.close()
}
