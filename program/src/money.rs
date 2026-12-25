//! Money: vaults, deposit, order endings.
use crate::host::Event;
use crate::state::*;
use crate::{ensure, err, *};
use pinocchio::{
    cpi::{Seed, Signer},
    error::ProgramError,
    sysvars::{rent::Rent, Sysvar},
    AccountView, Address, ProgramResult,
};
use pinocchio_system::instructions::Transfer as SolTransfer;
use pinocchio_token::instructions::Transfer as TokenTransfer;
use zqash_core::note::{commitment, digest, Digest, CT_LEN};
use zqash_order as order;

pub const EV_DEPOSIT: u8 = 1;
pub const EV_TRANSACT: u8 = 2;
pub const EV_SETTLED: u8 = 3;
pub const EV_REFUNDED: u8 = 4;

pub fn canonical(b: &[u8]) -> Result<Digest, ProgramError> {
    digest(b).ok_or(err(E_NOT_CANONICAL))
}
/// Balance of an SPL Token account.
pub fn token_balance(a: &AccountView) -> Result<u64, ProgramError> {
    ensure(a.owned_by(&pinocchio_token::ID) && a.data_len() == 165, E_ACCOUNT)?;
    let d = a.try_borrow()?;
    Ok(u64::from_le_bytes(d[64..72].try_into().unwrap()))
}
pub fn vault_balance(asset: u8, vault: &AccountView) -> Result<u64, ProgramError> {
    if asset == SOL {
        // The minimum balance is paid in at pool creation and belongs to nobody.
        let floor = Rent::get()?.try_minimum_balance(0)?;
        vault.lamports().checked_sub(floor).ok_or(err(E_ACCOUNTING))
    } else {
        token_balance(vault)
    }
}
/// The vault holds no less than the pool owes. Checked after every operation.
#[inline(never)]
pub fn check_solvent(p: &mut Pool, asset: u8, vault: &AccountView) -> ProgramResult {
    let have = vault_balance(asset, vault)?;
    let a = p.asset(asset)?;
    ensure(a.total.checked_add(a.fees).is_some_and(|need| have >= need), E_ACCOUNTING)
}

/// PDA signatures of the pool: authority of the token vaults.
pub struct PoolKey {
    pub address: Address,
    creator: [u8; 32],
    id: [u8; 2],
    bump: [u8; 1],
}
impl PoolKey {
    pub fn new(address: &Address, p: &Pool) -> Self {
        Self { address: *address, creator: p.creator, id: p.id, bump: [p.bump] }
    }
    pub fn seeds(&self) -> [Seed<'_>; 4] {
        [Seed::from(POOL_SEED), Seed::from(self.creator.as_ref()), Seed::from(self.id.as_ref()), Seed::from(self.bump.as_ref())]
    }
}

/// Pays from the vault. `pool` is needed only for tokens.
pub fn pay_out(key: &PoolKey, vault_bump: u8, asset: u8, vault: &AccountView, pool: &AccountView, to: &AccountView, amount: u64) -> ProgramResult {
    if amount == 0 {
        return Ok(());
    }
    ensure(to.address() != vault.address(), E_ACCOUNT)?;
    if asset == SOL {
        let (a, b) = ([asset], [vault_bump]);
        let seeds = [Seed::from(VAULT_SEED), Seed::from(key.address.as_ref()), Seed::from(a.as_ref()), Seed::from(b.as_ref())];
        SolTransfer { from: vault, to, lamports: amount }.invoke_signed(&[Signer::from(&seeds)])
    } else {
        TokenTransfer::new(vault, to, pool, amount).invoke_signed(&[Signer::from(&key.seeds())])
    }
}

/// [pool, tree, depositor s, vault, fee_signer, system | token, [source]]
pub fn deposit(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [pool, tree, depositor, vault, fee_signer, program, rest @ ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let (asset, amount, fee) = (d.u8()?, d.u64()?, d.u64()?);
    let partial = canonical(d.take(32)?)?;
    let ct = d.take(CT_LEN)?;
    d.end()?;
    ensure(depositor.is_signer(), E_AUTH)?;
    let gross = amount.checked_add(fee).ok_or(err(E_AMOUNT))?;
    let pool_key = *pool.address();
    {
        let p = pool_mut(pool, id)?;
        ensure(p.paused == 0, E_PAUSED)?;
        // floor(amount * bps / 10000) without overflow: bps <= 100.
        let bps = p.fee_bps as u64;
        let min_fee = amount / 10_000 * bps + amount % 10_000 * bps / 10_000;
        let waived = fee_signer.is_signer() && fee_signer.address().as_array() == &p.fee_signer;
        ensure(fee >= min_fee || waived, E_FEE)?;
        let a = p.asset(asset)?;
        ensure(vault.address().as_array() == &vault_address(id, &pool_key, asset, a.vault_bump), E_ACCOUNT)?;
        ensure(amount > 0 && amount >= a.min_deposit, E_AMOUNT)?;
        a.total = a.total.checked_add(amount).filter(|t| *t <= a.cap).ok_or(err(E_CAP))?;
        a.fees = a.fees.checked_add(fee).ok_or(err(E_AMOUNT))?;
    }
    let before = vault_balance(asset, vault)?;
    if asset == SOL {
        ensure(program.address() == &pinocchio_system::ID, E_ACCOUNT)?;
        SolTransfer { from: depositor, to: vault, lamports: gross }.invoke()?;
    } else {
        let [source, ..] = rest else { return Err(ProgramError::NotEnoughAccountKeys) };
        TokenTransfer::new(source, vault, depositor, gross).invoke()?;
    }
    // Exactly as much arrived as is written into the note and the fee.
    ensure(vault_balance(asset, vault)?.checked_sub(before) == Some(gross), E_ACCOUNTING)?;

    let cm = commitment(&partial, asset as u32, amount);
    let p = pool_mut(pool, id)?;
    check_solvent(p, asset, vault)?;
    let mut t = tree_mut(tree, id, p)?;
    ensure(t.head.next < DEPOSIT_LEAVES, E_FULL)?;
    let at = t.insert(&cm, &[0; 8])?;
    Event::new(EV_DEPOSIT, pool_key.as_array())
        .u64(at.index)
        .u64(at.seq)
        .digest(&at.root)
        .u8(asset)
        .u64(amount)
        .u64(fee)
        .bytes(depositor.address().as_ref())
        .digest(&cm)
        .bytes(ct)
        .emit();
    Ok(())
}

/// The vault of the asset the order was opened from, and its nullifier.
fn order_origin(o: &AccountView, id: &Address) -> Result<([u8; 32], [u8; 32]), ProgramError> {
    ensure(o.owned_by(id) && o.data_len() == order::ORDER_LEN, E_ACCOUNT)?;
    let b = o.try_borrow()?;
    ensure(b[..8] == *b"ZQORDER1", E_ACCOUNT)?;
    Ok((b[136..168].try_into().unwrap(), b[168..200].try_into().unwrap()))
}

/// [order, filler s, order_token, filler_token, rent_payer, instructions, token]
pub fn take_order(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [ord, filler, order_token, filler_token, rent_payer, instructions, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let bump = d.u8()?;
    d.end()?;
    order::take(order::Take { order: ord, order_token, filler, filler_token, rent_payer, instructions }, id, bump, 12)
}

/// [order, filler s, recipient, rent_payer, sol_vault, system, pool, tree]
pub fn settle_order(id: &Address, acc: &mut [AccountView], d: Data) -> ProgramResult {
    let [ord, filler, recipient, rent_payer, sol_vault, _system, pool, tree, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let (vault, nf) = order_origin(ord, id)?;
    let pool_key = *pool.address();
    {
        let p = pool_mut(pool, id)?;
        // The order was opened by this pool, and the proceeds note goes into its own tree.
        p.asset_of_vault(id, &pool_key, &vault)?;
        let bump = p.asset(SOL)?.vault_bump;
        ensure(sol_vault.address().as_array() == &vault_address(id, &pool_key, SOL, bump), E_ACCOUNT)?;
    }
    let kind_note = recipient.address() == sol_vault.address();
    let before = sol_vault.lamports();
    let out_before = recipient.lamports();
    let note = order::settle(order::Settle { order: ord, filler, recipient, rent_payer }, id, order::Pay::read(d.0)?, sol_vault.address())?;
    let ev = Event::new(EV_SETTLED, pool_key.as_array()).bytes(&nf);
    let Some(n) = note else {
        let paid = recipient.lamports().saturating_sub(out_before);
        ev.u8(order::OUT_ADDRESS).u64(paid).emit();
        return Ok(());
    };
    ensure(kind_note && sol_vault.lamports().checked_sub(before) == Some(n.amount), E_ACCOUNTING)?;
    let p = pool_mut(pool, id)?;
    let a = p.asset(SOL)?;
    a.total = a.total.checked_add(n.amount).filter(|t| *t <= a.cap).ok_or(err(E_CAP))?;
    check_solvent(p, SOL, sol_vault)?;
    let cm = commitment(&canonical(&n.partial)?, SOL as u32, n.amount);
    let at = tree_mut(tree, id, p)?.insert(&cm, &[0; 8])?;
    ev.u8(order::OUT_NOTE).u64(n.amount).u64(at.index).u64(at.seq).digest(&at.root).digest(&cm).emit();
    Ok(())
}

/// [order, order_token, vault, rent_payer, token, pool, tree]
/// Neither the pause nor the cap affects a refund.
pub fn refund_order(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [ord, order_token, vault, rent_payer, _token, pool, tree, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let bump = d.u8()?;
    d.end()?;
    let (_, nf) = order_origin(ord, id)?;
    let pool_key = *pool.address();
    let asset = pool_mut(pool, id)?.asset_of_vault(id, &pool_key, vault.address().as_array())?;
    let n = order::refund(order::Refund { order: ord, order_token, vault, rent_payer }, id, bump)?;
    let p = pool_mut(pool, id)?;
    let a = p.asset(asset)?;
    a.total = a.total.checked_add(n.amount).ok_or(err(E_ACCOUNTING))?;
    check_solvent(p, asset, vault)?;
    let cm = commitment(&canonical(&n.partial)?, asset as u32, n.amount);
    let at = tree_mut(tree, id, p)?.insert(&cm, &[0; 8])?;
    Event::new(EV_REFUNDED, pool_key.as_array())
        .bytes(&nf)
        .u8(asset)
        .u64(n.amount)
        .u64(at.index)
        .u64(at.seq)
        .digest(&at.root)
        .digest(&cm)
        .emit();
    Ok(())
}
