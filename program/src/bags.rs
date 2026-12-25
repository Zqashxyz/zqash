//! Bags: any plain coin in the hidden account (SPEC.md, section 13).
//!
//! Every coin has its own account and its own vault, so a problem with one coin cannot reach the money of another.
//! Anyone can add a coin. What a coin may look like is decided by `check_mint`, not by the admin.
use crate::host::Event;
use crate::money::{canonical, check_solvent, PoolKey};
use crate::state::*;
use crate::transact::{consume, Spent};
use crate::{ensure, err, *};
use core::mem::size_of;
use pinocchio::{
    cpi::{Seed, Signer},
    error::ProgramError,
    AccountView, Address, ProgramResult,
};
use pinocchio_system::instructions::Transfer as SolTransfer;
use pinocchio_token::instructions::{InitializeAccount3, TransferChecked};
use zqash_core::note::{commitment, CT_LEN, FIRST_WIDE};

pub const BAG_SEED: &[u8] = b"bag";
pub const BAG_VAULT_SEED: &[u8] = b"bag_vault";
/// The flat deposit fee is at most 0.01 SOL.
const MAX_FEE: u32 = 10_000_000;
/// Numbers stay far below the field modulus: a number is one field element of a note.
const MAX_BAGS: u32 = 1 << 30;
const BAG_MAGIC: [u8; 8] = *b"ZQBAG_01";

pub const EV_ADDED: u8 = 5;
pub const EV_BAG_DEPOSIT: u8 = 6;
pub const EV_BAG_TRANSACT: u8 = 7;

const TOKEN_2022: Address = Address::from_str_const("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
/// Wrapped SOL has its own asset with its own cap.
const NATIVE: [Address; 2] = [
    Address::from_str_const("So11111111111111111111111111111111111111112"),
    Address::from_str_const("9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP"),
];
/// Token-2022 extensions of a mint that do not touch balances and transfers: MetadataPointer, TokenMetadata,
/// GroupPointer, TokenGroup, GroupMemberPointer, TokenGroupMember. Everything else is rejected, including what does not exist yet.
const ALLOWED: core::ops::RangeInclusive<u16> = 18..=23;

#[repr(C)]
pub struct Bag {
    magic: [u8; 8],
    pool: [u8; 32],
    mint: [u8; 32],
    /// How much the pool owes to note owners in this coin.
    total: u64,
    /// The number of the coin in notes.
    pub id: u32,
    bump: u8,
    vault_bump: u8,
    decimals: u8,
    /// 0: SPL Token, 1: Token-2022.
    program: u8,
    _reserved: [u8; 8],
}
const _: () = assert!(size_of::<Bag>() == 96);

impl Bag {
    fn token(&self) -> Address {
        if self.program == 1 {
            TOKEN_2022
        } else {
            pinocchio_token::ID
        }
    }
}
/// Only this program creates such accounts, so owner, magic and pool are enough: the address needs no check.
pub fn bag_mut<'a>(a: &'a mut AccountView, id: &Address, pool: &Address) -> Result<&'a mut Bag, ProgramError> {
    ensure(a.owned_by(id) && a.data_len() == size_of::<Bag>(), E_ACCOUNT)?;
    // SAFETY: owner and length are checked, account data is aligned to 8, fields accept any bits.
    // The reference does not outlive `a` and does not survive a CPI.
    let b = unsafe { &mut *(a.borrow_unchecked_mut().as_mut_ptr() as *mut Bag) };
    ensure(b.magic == BAG_MAGIC && &b.pool == pool.as_array(), E_ACCOUNT)?;
    Ok(b)
}

/// A plain coin: nobody can print, freeze, take or tax it. Returns decimals and the program number.
fn check_mint(mint: &AccountView) -> Result<(u8, u8), ProgramError> {
    ensure(!NATIVE.contains(mint.address()), E_ASSET)?;
    let d = mint.try_borrow()?;
    let program = if mint.owned_by(&pinocchio_token::ID) {
        ensure(d.len() == 82, E_ASSET)?;
        0
    } else {
        ensure(mint.owned_by(&TOKEN_2022), E_ASSET)?;
        // Byte 165 of an extended account: 1 is a mint, 2 is a token account.
        ensure(d.len() == 82 || (d.len() > 166 && d[165] == 1), E_ASSET)?;
        let mut left = d.get(166..).unwrap_or(&[]);
        while left.len() >= 4 {
            let kind = u16::from_le_bytes([left[0], left[1]]);
            let len = u16::from_le_bytes([left[2], left[3]]) as usize;
            if kind == 0 {
                break;
            }
            ensure(ALLOWED.contains(&kind) && left.len() >= 4 + len, E_ASSET)?;
            left = &left[4 + len..];
        }
        1
    };
    // No mint authority, initialized, no freeze authority. An authority that is gone cannot come back.
    ensure(d[..4] == [0; 4] && d[45] == 1 && d[46..50] == [0; 4], E_ASSET)?;
    Ok((d[44], program))
}

/// Balance of a token account of either program.
fn balance(a: &AccountView, token: &Address) -> Result<u64, ProgramError> {
    ensure(a.owned_by(token) && a.data_len() >= 165, E_ACCOUNT)?;
    let d = a.try_borrow()?;
    Ok(u64::from_le_bytes(d[64..72].try_into().unwrap()))
}
fn bag_vault_address(id: &Address, bag: &Address, bump: u8) -> [u8; 32] {
    derived(&[BAG_VAULT_SEED, bag.as_ref(), &[bump], id.as_ref()])
}

/// [pool, admin s]
pub fn configure(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [pool, admin, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let p = pool_mut(pool, id)?;
    p.only_admin(admin)?;
    let (open, fee) = (d.u8()?, d.u32()?);
    d.end()?;
    ensure(open <= OPEN_BAGS | OPEN_ORDERS && fee <= MAX_FEE, E_FEE)?;
    p.open = open;
    p.bag_fee = fee;
    Ok(())
}

/// [pool, bag, vault, mint, payer s, system, token], data: decimals. The caller names what it adds, so everything about a coin
/// can be read from the instruction when the log is cut.
pub fn add(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [pool, bag, vault, mint, payer, _system, token_program, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let named = d.u8()?;
    d.end()?;
    ensure(payer.is_signer(), E_AUTH)?;
    let (pool_key, bag_key, mint_key) = (*pool.address(), *bag.address(), *mint.address());
    let number = {
        let p = pool_mut(pool, id)?;
        ensure(p.open & OPEN_BAGS != 0 && p.paused == 0, E_PAUSED)?;
        // A coin from the main list has its own number and its own cap.
        ensure(!p.asset[1..p.assets as usize].iter().any(|a| &a.mint == mint_key.as_array()), E_EXISTS)?;
        ensure(p.bags < MAX_BAGS, E_FULL)?;
        p.bags += 1;
        FIRST_WIDE + p.bags - 1
    };
    let (decimals, program) = check_mint(mint)?;
    ensure(named == decimals && mint.owned_by(token_program.address()), E_ASSET)?;
    ensure(!bag.owned_by(id), E_EXISTS)?;
    let (want, bump) = find_pda(&[BAG_SEED, pool_key.as_ref(), mint_key.as_ref()], id)?;
    ensure(bag_key.as_array() == &want, E_ACCOUNT)?;
    let (want, vault_bump) = find_pda(&[BAG_VAULT_SEED, bag_key.as_ref()], id)?;
    ensure(vault.address().as_array() == &want, E_ACCOUNT)?;

    let b = [bump];
    let seeds = [Seed::from(BAG_SEED), Seed::from(pool_key.as_ref()), Seed::from(mint_key.as_ref()), Seed::from(b.as_ref())];
    create_pda(payer, bag, size_of::<Bag>(), id, &[Signer::from(&seeds)])?;
    let token = if program == 1 { TOKEN_2022 } else { pinocchio_token::ID };
    let b = [vault_bump];
    let seeds = [Seed::from(BAG_VAULT_SEED), Seed::from(bag_key.as_ref()), Seed::from(b.as_ref())];
    // The allowed extensions need nothing in a token account: the plain 165 bytes fit both programs.
    create_pda(payer, vault, 165, &token, &[Signer::from(&seeds)])?;
    InitializeAccount3::new(vault, mint, &pool_key).invoke_with_program(&token)?;

    // SAFETY: the account was just created with this length and our owner, alignment 8.
    let a = unsafe { &mut *(bag.borrow_unchecked_mut().as_mut_ptr() as *mut Bag) };
    *a = Bag { magic: BAG_MAGIC, pool: pool_key.to_bytes(), mint: mint_key.to_bytes(), total: 0, id: number, bump, vault_bump, decimals, program, _reserved: [0; 8] };
    Event::new(EV_ADDED, pool_key.as_array()).u32(number).u8(decimals).u8(program).bytes(mint_key.as_ref()).emit();
    Ok(())
}

/// [pool, tree, depositor s, bag, vault, source, mint, sol_vault, system, token]
/// The whole amount goes into the note. The fee is flat and in SOL: a coin may be worth nothing, and a free deposit would let anyone fill the tree.
pub fn deposit(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [pool, tree, depositor, bag, vault, source, mint, sol_vault, _system, _token, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let amount = d.u64()?;
    let partial = canonical(d.take(32)?)?;
    let ct = d.take(CT_LEN)?;
    d.end()?;
    ensure(depositor.is_signer(), E_AUTH)?;
    ensure(amount > 0, E_AMOUNT)?;
    let pool_key = *pool.address();
    let fee = {
        let p = pool_mut(pool, id)?;
        ensure(p.open & OPEN_BAGS != 0 && p.paused == 0, E_PAUSED)?;
        let fee = p.bag_fee as u64;
        let a = p.asset(SOL)?;
        ensure(sol_vault.address().as_array() == &vault_address(id, &pool_key, SOL, a.vault_bump), E_ACCOUNT)?;
        a.fees = a.fees.checked_add(fee).ok_or(err(E_AMOUNT))?;
        fee
    };
    let bag_key = *bag.address();
    let (number, token, decimals) = {
        let b = bag_mut(bag, id, &pool_key)?;
        ensure(mint.address().as_array() == &b.mint, E_ASSET)?;
        ensure(vault.address().as_array() == &bag_vault_address(id, &bag_key, b.vault_bump), E_ACCOUNT)?;
        b.total = b.total.checked_add(amount).ok_or(err(E_AMOUNT))?;
        (b.id, b.token(), b.decimals)
    };
    // The coin is checked again every time, not only when it was added.
    check_mint(mint)?;
    let before = balance(vault, &token)?;
    TransferChecked::new(source, mint, vault, depositor, amount, decimals).invoke_with_program(&token)?;
    // Exactly as much arrived as is written into the note.
    ensure(balance(vault, &token)?.checked_sub(before) == Some(amount), E_ACCOUNTING)?;
    if fee > 0 {
        SolTransfer { from: depositor, to: sol_vault, lamports: fee }.invoke()?;
    }
    solvent(bag, id, &pool_key, vault)?;
    let cm = commitment(&partial, number, amount);
    let p = pool_mut(pool, id)?;
    check_solvent(p, SOL, sol_vault)?;
    let mut t = tree_mut(tree, id, p)?;
    ensure(t.head.next < DEPOSIT_LEAVES, E_FULL)?;
    let at = t.insert(&cm, &[0; 8])?;
    Event::new(EV_BAG_DEPOSIT, pool_key.as_array())
        .u64(at.index)
        .u64(at.seq)
        .digest(&at.root)
        .u32(number)
        .u64(amount)
        .u64(fee)
        .bytes(depositor.address().as_ref())
        .digest(&cm)
        .bytes(ct)
        .emit();
    Ok(())
}
#[inline(never)]
pub fn solvent(bag: &mut AccountView, id: &Address, pool: &Address, vault: &AccountView) -> ProgramResult {
    let b = bag_mut(bag, id, pool)?;
    ensure(balance(vault, &b.token())? >= b.total, E_ACCOUNTING)
}

/// The pool owes this much less in the coin. The caller sends it from the vault right after.
fn write_off(id: &Address, pool: &Address, bag: &mut AccountView, vault: &AccountView, mint: &AccountView, amount: u64) -> Result<(Address, u8), ProgramError> {
    let bag_key = *bag.address();
    let b = bag_mut(bag, id, pool)?;
    ensure(mint.address().as_array() == &b.mint, E_ASSET)?;
    ensure(vault.address().as_array() == &bag_vault_address(id, &bag_key, b.vault_bump), E_ACCOUNT)?;
    b.total = b.total.checked_sub(amount).ok_or(err(E_ACCOUNTING))?;
    Ok((b.token(), b.decimals))
}
/// Coins of an order to the filler.
#[allow(clippy::too_many_arguments)]
pub fn pay_coins(id: &Address, key: &PoolKey, pool: &AccountView, bag: &mut AccountView, vault: &AccountView, mint: &AccountView, to: &AccountView, amount: u64) -> ProgramResult {
    let (token, decimals) = write_off(id, &key.address, bag, vault, mint, amount)?;
    ensure(to.address() != vault.address(), E_ACCOUNT)?;
    TransferChecked::new(vault, mint, to, pool, amount, decimals).invoke_signed_with_program(&[Signer::from(&key.seeds())], &token)?;
    solvent(bag, id, &key.address, vault)
}

/// [pool, tree, buffer, relayer s, nullifier1, nullifier2, system, bag, vault, mint, token, recipient, [fee_token]]
/// Nothing stops it: neither the pause nor the switch, and the coin is not checked again.
pub fn transact(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [pool, tree, buffer, relayer, nul1, nul2, _system, bag, vault, mint, _token, recipient, rest @ ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let (set, action, asset, bump1, bump2) = (d.u8()?, d.u8()?, d.u32()?, d.u8()?, d.u8()?);
    let (amount, fee, seq) = (d.u64()?, d.u64()?, d.u64()?);
    let (nf1, nf2) = (d.key()?, d.key()?);
    let (cm1, cm2) = (canonical(d.take(32)?)?, canonical(d.take(32)?)?);
    let cts = d.take(2 * CT_LEN)?;
    d.end()?;
    // A hidden transfer shows no coin at all and goes through instruction 14 like any other.
    ensure(action == crate::transact::WITHDRAW, E_AMOUNT)?;
    let total = amount.checked_add(fee).filter(|_| amount > 0).ok_or(err(E_AMOUNT))?;
    let pool_key = *pool.address();
    let (key, root, cluster) = {
        let p = pool_mut(pool, id)?;
        let root = tree_mut(tree, id, p)?.root(seq)?;
        (PoolKey::new(&pool_key, p), root, p.cluster)
    };
    ensure(bag_mut(bag, id, &pool_key)?.id == asset, E_ASSET)?;
    let (token, decimals) = write_off(id, &pool_key, bag, vault, mint, total)?;
    let to = recipient.address().to_bytes();
    ensure(recipient.address() != vault.address(), E_ACCOUNT)?;
    let s = Spent { set, action, asset, amount, fee, recipient: &to, nf: [nf1, nf2], bumps: [bump1, bump2], cm: [&cm1, &cm2], cts, ext: &[] };
    consume(id, &pool_key, &cluster, &root, buffer, relayer, [nul1, nul2], &s)?;
    let at = tree_mut(tree, id, pool_mut(pool, id)?)?.insert(&cm1, &cm2)?;
    Event::new(EV_BAG_TRANSACT, pool_key.as_array())
        .u64(at.index)
        .u64(at.seq)
        .digest(&at.root)
        .u8(action)
        .u32(asset)
        .u64(amount)
        .u64(fee)
        .bytes(&to)
        .bytes(nf1)
        .bytes(nf2)
        .digest(&cm1)
        .digest(&cm2)
        .bytes(cts)
        .emit();

    let pay = |to: &AccountView, amount: u64| {
        ensure(to.address() != vault.address(), E_ACCOUNT)?;
        TransferChecked::new(vault, mint, to, pool, amount, decimals).invoke_signed_with_program(&[Signer::from(&key.seeds())], &token)
    };
    pay(recipient, amount)?;
    if fee > 0 {
        pay(rest.first().ok_or(ProgramError::NotEnoughAccountKeys)?, fee)?;
    }
    solvent(bag, id, &pool_key, vault)?;
    close(buffer, relayer)
}
