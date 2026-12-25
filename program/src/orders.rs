//! Dark orders: a coin from the hidden account is sold at the price of its owner (SPEC.md, section 14).
//!
//! The coins of an order stay in the vault of the coin and stay counted in `total`: the order is a claim, like a note.
//! They leave the vault only together with the payment: `take` and `settle` of the same part in ONE transaction.
//! The other ending is `close`: by the secret of the owner at any time, by anyone after the deadline. Nothing else exists.
use crate::bags::{bag_mut, pay_coins};
use crate::host::{Event, Sbf};
use crate::money::{canonical, check_solvent, PoolKey};
use crate::state::*;
use crate::transact::{consume, Spent};
use crate::{ensure, err, *};
use core::mem::size_of;
use pinocchio::{
    cpi::{Seed, Signer},
    error::ProgramError,
    sysvars::{clock::Clock, Sysvar},
    AccountView, Address, ProgramResult,
};
use pinocchio_system::instructions::Transfer as SolTransfer;
use zqash_core::note::{commitment, CT_LEN};
use zqash_core::Host;
use zqash_order::{settle_follows, Pay, E_DEADLINE, E_EXPIRED, E_MIN_OUT, E_NOT_EXPIRED, E_STATE, E_TERMS};

pub const LIMIT_SEED: &[u8] = b"bag_order";
/// The action in the context of a proof.
pub const LIMIT: u8 = 3;
pub const SETTLE_TAG: u8 = 21;
const PARTS: usize = 4;
/// Seven days and ten minutes for the way to the chain.
const MAX_LIFETIME: i64 = 7 * 86_400 + 600;
/// Ciphertext of the owner: the targets and the note number, so that the key file alone brings the order back.
const SEALED: usize = 96;
/// count, deadline, refund_partial, cancel hash, parts, ciphertext.
const EXT: usize = 1 + 8 + 32 + 32 + PARTS * 40 + SEALED;
const MAGIC: [u8; 8] = *b"ZQLIMIT1";
const OPEN: u8 = 1;
const TAKEN: u8 = 2;

pub const EV_OPENED: u8 = 8;
pub const EV_SOLD: u8 = 9;
pub const EV_CLOSED: u8 = 10;

#[repr(C)]
#[derive(Clone, Copy)]
struct Part {
    /// 0: sold.
    amount: u64,
    /// `target_hash`: the price is not visible until it is reached.
    target: [u8; 32],
}
#[repr(C)]
struct Limit {
    magic: [u8; 8],
    pool: [u8; 32],
    bag: [u8; 32],
    nullifier: [u8; 32],
    rent_payer: [u8; 32],
    refund_partial: [u8; 32],
    cancel: [u8; 32],
    deadline: i64,
    left: u64,
    /// Balance of the filler right after take: the proceeds are counted from it.
    filler_lamports: u64,
    number: u32,
    state: u8,
    taken: u8,
    count: u8,
    _pad: u8,
    parts: [Part; PARTS],
}
const _: () = assert!(size_of::<Limit>() == 392);

/// Only this program creates such accounts, so owner and magic are enough: the address needs no check.
fn limit_mut<'a>(a: &'a mut AccountView, id: &Address, pool: &Address) -> Result<&'a mut Limit, ProgramError> {
    ensure(a.owned_by(id) && a.data_len() == size_of::<Limit>(), E_ACCOUNT)?;
    // SAFETY: owner and length are checked, account data is aligned to 8, fields accept any bits.
    // The reference does not outlive `a` and does not survive a CPI.
    let o = unsafe { &mut *(a.borrow_unchecked_mut().as_mut_ptr() as *mut Limit) };
    ensure(o.magic == MAGIC && &o.pool == pool.as_array(), E_ACCOUNT)?;
    Ok(o)
}
/// The partial commitment of the proceeds note is secret and random, so the price cannot be guessed from the hash.
fn target_hash(min_out: &[u8], partial: &[u8]) -> [u8; 32] {
    let mut h = [0; 32];
    Sbf::sha256(&[b"zqash/target/v1", min_out, partial], &mut h);
    h
}

/// [pool, tree, buffer, relayer s, nullifier1, nullifier2, system, bag, order]
/// The whole public amount of the proof goes into the order. The fee is paid by another proof, in SOL.
pub fn open(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [pool, tree, buffer, relayer, nul1, nul2, _system, bag, order, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let (set, number, bump1, bump2, bump) = (d.u8()?, d.u32()?, d.u8()?, d.u8()?, d.u8()?);
    let (amount, seq) = (d.u64()?, d.u64()?);
    let (nf1, nf2) = (d.key()?, d.key()?);
    let (cm1, cm2) = (canonical(d.take(32)?)?, canonical(d.take(32)?)?);
    let cts = d.take(2 * CT_LEN)?;
    let ext = d.take(EXT)?;
    d.end()?;

    let mut t = Data(ext);
    let (count, deadline) = (t.u8()?, t.u64()? as i64);
    let (refund_partial, cancel) = (*t.key()?, *t.key()?);
    let mut parts = [Part { amount: 0, target: [0; 32] }; PARTS];
    let mut sum = 0u64;
    ensure(count >= 1 && count as usize <= PARTS, E_TERMS)?;
    for (i, p) in parts.iter_mut().enumerate() {
        *p = Part { amount: t.u64()?, target: *t.key()? };
        ensure((i < count as usize) == (p.amount > 0), E_TERMS)?;
        sum = sum.checked_add(p.amount).ok_or(err(E_AMOUNT))?;
    }
    ensure(sum == amount, E_AMOUNT)?;
    // Checked right away: otherwise the return would fail later.
    canonical(&refund_partial)?;
    let now = Clock::get()?.unix_timestamp;
    ensure(deadline > now && deadline - now <= MAX_LIFETIME, E_DEADLINE)?;

    let pool_key = *pool.address();
    let (root, cluster) = {
        let p = pool_mut(pool, id)?;
        ensure(p.open & OPEN_ORDERS != 0 && p.paused == 0, E_PAUSED)?;
        let root = tree_mut(tree, id, p)?.root(seq)?;
        (root, p.cluster)
    };
    ensure(bag_mut(bag, id, &pool_key)?.id == number, E_ASSET)?;
    let s = Spent { set, action: LIMIT, asset: number, amount, fee: 0, recipient: &[0; 32], nf: [nf1, nf2], bumps: [bump1, bump2], cm: [&cm1, &cm2], cts, ext };
    consume(id, &pool_key, &cluster, &root, buffer, relayer, [nul1, nul2], &s)?;
    let at = tree_mut(tree, id, pool_mut(pool, id)?)?.insert(&cm1, &cm2)?;
    Event::new(EV_OPENED, pool_key.as_array())
        .u64(at.index)
        .u64(at.seq)
        .digest(&at.root)
        .u32(number)
        .u64(amount)
        .bytes(nf1)
        .bytes(nf2)
        .digest(&cm1)
        .digest(&cm2)
        .bytes(cts)
        .bytes(ext)
        .emit();

    let b = [bump];
    let seeds = [Seed::from(LIMIT_SEED), Seed::from(nf1.as_ref()), Seed::from(b.as_ref())];
    create_pda(relayer, order, size_of::<Limit>(), id, &[Signer::from(&seeds)])?;
    // SAFETY: the account was just created with this length and our owner, alignment 8.
    let o = unsafe { &mut *(order.borrow_unchecked_mut().as_mut_ptr() as *mut Limit) };
    *o = Limit {
        magic: MAGIC,
        pool: pool_key.to_bytes(),
        bag: bag.address().to_bytes(),
        nullifier: *nf1,
        rent_payer: relayer.address().to_bytes(),
        refund_partial,
        cancel,
        deadline,
        left: amount,
        filler_lamports: 0,
        number,
        state: OPEN,
        taken: 0,
        count,
        _pad: 0,
        parts,
    };
    close(buffer, relayer)
}

/// [order, filler s, bag, vault, filler_token, mint, pool, instructions, token], data: part.
/// Gives the coins of one part to the filler if this very transaction has the `settle` of this order after it.
/// If the payment does not come or is too small, the whole transaction is rolled back.
pub fn take(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [order, filler, bag, vault, filler_token, mint, pool, instructions, _token, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let part = d.u8()?;
    d.end()?;
    ensure(filler.is_signer(), E_AUTH)?;
    let pool_key = *pool.address();
    let key = PoolKey::new(&pool_key, pool_mut(pool, id)?);
    let amount = {
        let o = limit_mut(order, id, &pool_key)?;
        ensure(o.state == OPEN, E_STATE)?;
        ensure(Clock::get()?.unix_timestamp <= o.deadline, E_EXPIRED)?;
        ensure(&o.bag == bag.address().as_array(), E_ACCOUNT)?;
        let amount = o.parts.get(part as usize).map_or(0, |p| p.amount);
        ensure(amount > 0, E_TERMS)?;
        (o.state, o.taken) = (TAKEN, part);
        amount
    };
    settle_follows(instructions, id, SETTLE_TAG, order.address(), filler.address())?;
    pay_coins(id, &key, pool, bag, vault, mint, filler_token, amount)?;
    let lamports = filler.lamports();
    limit_mut(order, id, &pool_key)?.filler_lamports = lamports;
    Ok(())
}

/// [order, filler s, rent_payer, sol_vault, system, pool, tree], data: min_out, partial of the proceeds note, how much is paid.
/// The price and the note are checked against the hash the owner bound with the proof: the filler can change neither.
pub fn settle(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [order, filler, rent_payer, sol_vault, _system, pool, tree, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let min_out = d.u64()?;
    let partial = d.key()?;
    let pay = Pay::read(d.0)?;
    ensure(filler.is_signer(), E_AUTH)?;
    let pool_key = *pool.address();
    {
        let bump = pool_mut(pool, id)?.asset(SOL)?.vault_bump;
        ensure(sol_vault.address().as_array() == &vault_address(id, &pool_key, SOL, bump), E_ACCOUNT)?;
    }
    let have = filler.lamports();
    let (nf, part, amount_in, amount_out, left) = {
        let o = limit_mut(order, id, &pool_key)?;
        ensure(o.state == TAKEN, E_STATE)?;
        ensure(&o.rent_payer == rent_payer.address().as_array(), E_ACCOUNT)?;
        let p = &mut o.parts[o.taken as usize];
        ensure(p.target == target_hash(&min_out.to_le_bytes(), partial), E_TERMS)?;
        let out = pay.amount(have, o.filler_lamports);
        ensure(out > 0 && out >= min_out, E_MIN_OUT)?;
        let sold = core::mem::take(&mut p.amount);
        o.left = o.left.checked_sub(sold).ok_or(err(E_ACCOUNTING))?;
        o.state = OPEN;
        (o.nullifier, o.taken, sold, out, o.left)
    };
    SolTransfer { from: filler, to: sol_vault, lamports: amount_out }.invoke()?;
    let p = pool_mut(pool, id)?;
    let a = p.asset(SOL)?;
    a.total = a.total.checked_add(amount_out).filter(|t| *t <= a.cap).ok_or(err(E_CAP))?;
    check_solvent(p, SOL, sol_vault)?;
    let cm = commitment(&canonical(partial)?, SOL as u32, amount_out);
    let at = tree_mut(tree, id, p)?.insert(&cm, &[0; 8])?;
    Event::new(EV_SOLD, pool_key.as_array())
        .bytes(&nf)
        .u8(part)
        .u64(amount_in)
        .u64(amount_out)
        .u64(min_out)
        .u64(at.index)
        .u64(at.seq)
        .digest(&at.root)
        .digest(&cm)
        .emit();
    if left == 0 {
        close(order, rent_payer)?;
    }
    Ok(())
}

/// [order, bag, rent_payer, pool, tree], data: nothing after the deadline, the secret of the owner before it.
/// What is not sold becomes a note of the owner again. No coins move, and neither the pause nor the switch can stop it.
pub fn close_order(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [order, bag, rent_payer, pool, tree, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let secret = if d.0.is_empty() { None } else { Some(d.key()?) };
    d.end()?;
    let pool_key = *pool.address();
    let (nf, number, left, partial) = {
        let o = limit_mut(order, id, &pool_key)?;
        ensure(o.state == OPEN, E_STATE)?;
        ensure(&o.rent_payer == rent_payer.address().as_array() && &o.bag == bag.address().as_array(), E_ACCOUNT)?;
        match secret {
            Some(s) => {
                let mut h = [0; 32];
                Sbf::sha256(&[b"zqash/cancel/v1", s], &mut h);
                ensure(h == o.cancel, E_AUTH)?;
            }
            None => ensure(Clock::get()?.unix_timestamp > o.deadline, E_NOT_EXPIRED)?,
        }
        (o.nullifier, o.number, o.left, o.refund_partial)
    };
    let cm = commitment(&canonical(&partial)?, number, left);
    let at = tree_mut(tree, id, pool_mut(pool, id)?)?.insert(&cm, &[0; 8])?;
    Event::new(EV_CLOSED, pool_key.as_array())
        .bytes(&nf)
        .u8(secret.is_some() as u8)
        .u32(number)
        .u64(left)
        .u64(at.index)
        .u64(at.seq)
        .digest(&at.root)
        .digest(&cm)
        .emit();
    close(order, rent_payer)
}
