//! Pool creation and settings. Nothing here can touch the money of notes or stop a withdrawal.
use crate::money::{check_solvent, pay_out, PoolKey};
use crate::state::*;
use crate::{ensure, *};
use pinocchio::{
    cpi::{Seed, Signer},
    error::ProgramError,
    sysvars::{rent::Rent, Sysvar},
    AccountView, Address, ProgramResult,
};
use pinocchio_system::instructions::Transfer;
use pinocchio_token::instructions::InitializeAccount3;

/// [pool, tree, sol_vault, creator s, system]
pub fn initialize(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [pool, tree, vault, creator, _system, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let pool_id = d.u16()?.to_le_bytes();
    let cluster = d.key()?;
    let (cap, min_deposit, fee_bps) = (d.u64()?, d.u64()?, d.u16()?);
    let (fee_signer, treasury) = (d.key()?, d.key()?);
    d.end()?;
    ensure(creator.is_signer(), E_AUTH)?;
    ensure(fee_bps <= MAX_FEE_BPS, E_FEE)?;
    ensure(!pool.owned_by(id), E_EXISTS)?;
    let key = *pool.address();
    let creator_key = creator.address().to_bytes();
    let (want, bump) = find_pda(&[POOL_SEED, &creator_key, &pool_id], id)?;
    ensure(key.as_array() == &want, E_ACCOUNT)?;
    let (want, vault_bump) = find_pda(&[VAULT_SEED, key.as_ref(), &[SOL]], id)?;
    ensure(vault.address().as_array() == &want, E_ACCOUNT)?;

    let b = [bump];
    let seeds = [Seed::from(POOL_SEED), Seed::from(creator_key.as_ref()), Seed::from(pool_id.as_ref()), Seed::from(b.as_ref())];
    create_pda(creator, pool, core::mem::size_of::<Pool>(), id, &[Signer::from(&seeds)])?;
    let floor = Rent::get()?.try_minimum_balance(0)?;
    if vault.lamports() < floor {
        Transfer { from: creator, to: vault, lamports: floor - vault.lamports() }.invoke()?;
    }
    init_tree(tree, id, &key)?;
    let tree_key = tree.address().to_bytes();
    let p = Pool::init(pool, id)?;
    p.creator = creator_key;
    p.admin = creator_key;
    p.fee_signer = *fee_signer;
    p.treasury = *treasury;
    p.cluster = *cluster;
    p.tree = tree_key;
    p.id = pool_id;
    p.fee_bps = fee_bps;
    p.bump = bump;
    p.assets = 1;
    let a = &mut p.asset[0];
    a.cap = cap;
    a.min_deposit = min_deposit;
    a.vault_bump = vault_bump;
    a.decimals = 9;
    Ok(())
}

/// [pool, vault, mint, admin s, system, token]
pub fn add_asset(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [pool, vault, mint, admin, _system, _token, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let (cap, min_deposit) = (d.u64()?, d.u64()?);
    d.end()?;
    let key = *pool.address();
    // SPL Token only: Token-2022 may have transfer fees and hooks.
    ensure(mint.owned_by(&pinocchio_token::ID) && mint.data_len() == 82, E_ASSET)?;
    let decimals = mint.try_borrow()?[44];
    let mint_key = mint.address().to_bytes();
    let asset = {
        let p = pool_mut(pool, id)?;
        p.only_admin(admin)?;
        let n = p.assets as usize;
        ensure(n < MAX_ASSETS && !p.asset[1..n].iter().any(|a| a.mint == mint_key), E_EXISTS)?;
        n as u8 + 1
    };
    let (want, bump) = find_pda(&[VAULT_SEED, key.as_ref(), &[asset]], id)?;
    ensure(vault.address().as_array() == &want, E_ACCOUNT)?;
    let (s, b) = ([asset], [bump]);
    let seeds = [Seed::from(VAULT_SEED), Seed::from(key.as_ref()), Seed::from(s.as_ref()), Seed::from(b.as_ref())];
    create_pda(admin, vault, 165, &pinocchio_token::ID, &[Signer::from(&seeds)])?;
    InitializeAccount3::new(vault, mint, &key).invoke()?;
    let p = pool_mut(pool, id)?;
    p.assets = asset;
    let a = &mut p.asset[asset as usize - 1];
    a.mint = mint_key;
    a.cap = cap;
    a.min_deposit = min_deposit;
    a.vault_bump = bump;
    a.decimals = decimals;
    Ok(())
}

/// [pool, admin s]
pub fn configure(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [pool, admin, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let p = pool_mut(pool, id)?;
    p.only_admin(admin)?;
    let (paused, fee_bps) = (d.u8()?, d.u16()?);
    ensure(fee_bps <= MAX_FEE_BPS && paused <= 1, E_FEE)?;
    p.paused = paused;
    p.fee_bps = fee_bps;
    p.fee_signer = *d.key()?;
    p.treasury = *d.key()?;
    d.end()
}

/// [pool, admin s]
pub fn set_limits(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [pool, admin, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let p = pool_mut(pool, id)?;
    p.only_admin(admin)?;
    let a = p.asset(d.u8()?)?;
    a.cap = d.u64()?;
    a.min_deposit = d.u64()?;
    d.end()
}

/// [pool, admin s]
pub fn propose_admin(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [pool, admin, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let p = pool_mut(pool, id)?;
    p.only_admin(admin)?;
    p.pending_admin = *d.key()?;
    d.end()
}

/// [pool, new_admin s]
pub fn accept_admin(id: &Address, acc: &mut [AccountView], d: Data) -> ProgramResult {
    let [pool, admin, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    d.end()?;
    let p = pool_mut(pool, id)?;
    ensure(admin.is_signer() && admin.address().as_array() == &p.pending_admin && p.pending_admin != [0; 32], E_AUTH)?;
    p.admin = p.pending_admin;
    p.pending_admin = [0; 32];
    Ok(())
}

/// [pool, vault, dest, admin s, system | token]. Only collected fees and only to the treasury.
pub fn collect_fees(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [pool, vault, dest, admin, _program, ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let asset = d.u8()?;
    d.end()?;
    let address = *pool.address();
    let (key, bump, fees, treasury) = {
        let p = pool_mut(pool, id)?;
        p.only_admin(admin)?;
        let key = PoolKey::new(&address, p);
        let treasury = p.treasury;
        let a = p.asset(asset)?;
        (key, a.vault_bump, core::mem::take(&mut a.fees), treasury)
    };
    ensure(vault.address().as_array() == &vault_address(id, &address, asset, bump), E_ACCOUNT)?;
    if asset == SOL {
        ensure(dest.address().as_array() == &treasury, E_ACCOUNT)?;
    } else {
        ensure(dest.owned_by(&pinocchio_token::ID) && dest.data_len() == 165 && dest.try_borrow()?[32..64] == treasury, E_ACCOUNT)?;
    }
    pay_out(&key, bump, asset, vault, pool, dest, fees)?;
    check_solvent(pool_mut(pool, id)?, asset, vault)
}
