//! Spending hidden notes by a proof: internal transfer, exit, exit with a swap.
use crate::host::{Event, Sbf};
use crate::money::*;
use crate::state::*;
use crate::{ensure, err, *};
use pinocchio::{cpi::Signer, error::ProgramError, AccountView, Address, ProgramResult};
use zqash_core::air::NUM_PUBLIC;
use zqash_core::note::{self, Context, Digest, CT_LEN, EXT_LEN, TERMS_LEN};
use zqash_core::params;
use zqash_core::verifier::{verify, Profile};
use zqash_order as order;

pub const TRANSFER: u8 = 0;
pub const WITHDRAW: u8 = 1;
pub const ORDER: u8 = 2;

#[inline(never)]
fn check_proof(set: u8, proof: &[u32], publics: &[u32; NUM_PUBLIC]) -> ProgramResult {
    let p = &mut Profile::default();
    let r = match set {
        #[cfg(not(feature = "mainnet"))] 1 => verify::<params::P1, Sbf>(proof, publics, p),
        #[cfg(not(feature = "mainnet"))] 2 => verify::<params::P2, Sbf>(proof, publics, p),
        #[cfg(any(feature = "set3", feature = "mainnet"))]
        3 => verify::<params::P3, Sbf>(proof, publics, p),
        #[cfg(feature = "bench")]
        101 => verify::<params::L4, Sbf>(proof, publics, p),
        #[cfg(feature = "bench")]
        104 => verify::<params::L5M110, Sbf>(proof, publics, p),
        #[cfg(feature = "bench")]
        105 => verify::<params::L4M110, Sbf>(proof, publics, p),
        #[cfg(feature = "bench")]
        106 => verify::<params::Q128, Sbf>(proof, publics, p),
        #[cfg(feature = "bench")]
        107 => verify::<params::Q160, Sbf>(proof, publics, p),
        _ => return Err(err(E_PARAMS)),
    };
    r.map_err(|e| err(e as u32))
}

/// What a proof is about. Common to all instructions that spend notes.
pub struct Spent<'a> {
    pub set: u8,
    pub action: u8,
    pub asset: u32,
    pub amount: u64,
    pub fee: u64,
    pub recipient: &'a [u8; 32],
    pub nf: [&'a [u8; 32]; 2],
    pub bumps: [u8; 2],
    pub cm: [&'a Digest; 2],
    pub cts: &'a [u8],
    pub ext: &'a [u8],
}
/// Verifies the proof and takes both nullifiers. After it the notes are spent, the caller adds the outputs and pays.
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub fn consume(id: &Address, pool: &Address, cluster: &[u8; 32], root: &Digest, buffer: &AccountView, relayer: &AccountView, nul: [&mut AccountView; 2], s: &Spent) -> ProgramResult {
    ensure(s.nf[0] != s.nf[1], E_SAME_NULLIFIER)?;
    // Non-canonical bytes would give a second address for the same nullifier.
    let (n1, n2) = (canonical(s.nf[0])?, canonical(s.nf[1])?);
    let total = s.amount.checked_add(s.fee).ok_or(err(E_AMOUNT))?;
    check_buffer(buffer, id, relayer)?;
    ensure(!nul[0].owned_by(id) && !nul[1].owned_by(id), E_SPENT)?;
    let context = Context {
        program: id.as_array(),
        pool: pool.as_array(),
        cluster,
        params: s.set,
        action: s.action,
        asset: s.asset,
        amount: s.amount,
        fee: s.fee,
        recipient: s.recipient,
        relayer: relayer.address().as_array(),
        cts: s.cts,
        ext: s.ext,
    }
    .hash::<Sbf>();
    let publics = note::publics([&n1, &n2], root, s.cm, s.asset, total, &context);
    {
        // SAFETY: read only, there are no other references to the buffer data.
        let b = unsafe { buffer.borrow_unchecked() };
        check_proof(s.set, proof_words(b)?, &publics)?;
    }
    let [a, b] = nul;
    spend(relayer, a, id, pool, s.nf[0], s.bumps[0])?;
    spend(relayer, b, id, pool, s.nf[1], s.bumps[1])
}

/// Order of accounts and data: SPEC.md, section 8.
pub fn transact(id: &Address, acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let [pool, tree, buffer, relayer, nul1, nul2, _system, rest @ ..] = acc else { return Err(ProgramError::NotEnoughAccountKeys) };
    let (set, action, asset, bump1, bump2) = (d.u8()?, d.u8()?, d.u8()?, d.u8()?, d.u8()?);
    let (amount, fee, seq) = (d.u64()?, d.u64()?, d.u64()?);
    let (nf1, nf2) = (d.key()?, d.key()?);
    let (cm1, cm2) = (canonical(d.take(32)?)?, canonical(d.take(32)?)?);
    let cts = d.take(2 * CT_LEN)?;
    let (order_bumps, ext) = if action == ORDER { ([d.u8()?, d.u8()?], d.take(EXT_LEN)?) } else { ([0; 2], &[][..]) };
    d.end()?;
    let total = amount.checked_add(fee).ok_or(err(E_AMOUNT))?;
    let pool_key = *pool.address();

    // ---- Where the money goes
    let (vault, mut fee_token, mut target): (Option<&mut AccountView>, Option<&mut AccountView>, &mut [AccountView]) = if total > 0 {
        let (v, r) = rest.split_first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
        if asset == SOL {
            (Some(v), None, r)
        } else {
            let [f, _token, r @ ..] = r else { return Err(ProgramError::NotEnoughAccountKeys) };
            (Some(v), Some(f), r)
        }
    } else {
        (None, None, &mut [])
    };
    let zero = [0u8; 32];
    let terms = match action {
        TRANSFER => {
            // Without a public amount the asset is not revealed either.
            ensure(amount == 0 && (asset == 0) == (total == 0), E_AMOUNT)?;
            None
        }
        WITHDRAW => {
            ensure(amount > 0 && !target.is_empty(), E_AMOUNT)?;
            None
        }
        ORDER => {
            ensure(asset > SOL, E_ASSET)?;
            ensure(target.len() >= 3, E_ACCOUNT)?;
            let t = order::Terms::read(&ext[..TERMS_LEN])?;
            ensure(t.amount_in == amount, E_AMOUNT)?;
            // Checked right away: otherwise the refund would fail later and the tokens would stay in the order.
            canonical(&t.refund_partial)?;
            if t.out_kind == order::OUT_NOTE {
                canonical(&t.recipient)?;
            }
            Some(t)
        }
        _ => return Err(ProgramError::InvalidInstructionData),
    };
    let recipient = if action == WITHDRAW { target[0].address().to_bytes() } else { zero };

    // ---- Pool and root
    let (key, vault_bump, mint, root, cluster) = {
        let p = pool_mut(pool, id)?;
        let root = tree_mut(tree, id, p)?.root(seq)?;
        let key = PoolKey::new(&pool_key, p);
        let cluster = p.cluster;
        let (bump, mint) = if let Some(v) = &vault {
            let a = p.asset(asset)?;
            ensure(v.address().as_array() == &vault_address(id, &pool_key, asset, a.vault_bump), E_ACCOUNT)?;
            (a.vault_bump, a.mint)
        } else {
            (0, zero)
        };
        (key, bump, mint, root, cluster)
    };

    // ---- Proof and notes
    let s = Spent { set, action, asset: asset as u32, amount, fee, recipient: &recipient, nf: [nf1, nf2], bumps: [bump1, bump2], cm: [&cm1, &cm2], cts, ext };
    consume(id, &pool_key, &cluster, &root, buffer, relayer, [nul1, nul2], &s)?;
    let at = {
        let p = pool_mut(pool, id)?;
        if total > 0 {
            let a = p.asset(asset)?;
            a.total = a.total.checked_sub(total).ok_or(err(E_ACCOUNTING))?;
        }
        tree_mut(tree, id, p)?.insert(&cm1, &cm2)?
    };
    emit(&pool_key, &at, action, asset, amount, fee, &recipient, [nf1, nf2], [&cm1, &cm2], cts, ext);

    // ---- Money
    if let Some(vault) = vault {
        match terms {
            Some(t) => {
                let [ord, order_token, mint_acc, ..] = &mut target else { return Err(ProgramError::NotEnoughAccountKeys) };
                ensure(mint_acc.address().as_array() == &mint, E_ASSET)?;
                order::open(
                    order::Open { payer: relayer, order: ord, order_token, vault, vault_authority: pool, mint: mint_acc },
                    id,
                    nf1,
                    order_bumps,
                    &t,
                    &[Signer::from(&key.seeds())],
                )?;
            }
            None if amount > 0 => pay_out(&key, vault_bump, asset, vault, pool, &target[0], amount)?,
            None => {}
        }
        match &mut fee_token {
            Some(f) => pay_out(&key, vault_bump, asset, vault, pool, f, fee)?,
            None => pay_out(&key, vault_bump, asset, vault, pool, relayer, fee)?,
        }
        check_solvent(pool_mut(pool, id)?, asset, vault)?;
    }
    close(buffer, relayer)
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn emit(pool: &Address, at: &Placed, action: u8, asset: u8, amount: u64, fee: u64, recipient: &[u8; 32], nf: [&[u8; 32]; 2], cm: [&Digest; 2], cts: &[u8], ext: &[u8]) {
    Event::new(EV_TRANSACT, pool.as_array())
        .u64(at.index)
        .u64(at.seq)
        .digest(&at.root)
        .u8(action)
        .u8(asset)
        .u64(amount)
        .u64(fee)
        .bytes(recipient)
        .bytes(nf[0])
        .bytes(nf[1])
        .digest(cm[0])
        .digest(cm[1])
        .bytes(cts)
        .bytes(ext)
        .emit();
}

/// Measurement build only. [buffer], data: set u8, public values u32.
#[cfg(feature = "bench")]
pub fn verify_only(acc: &mut [AccountView], mut d: Data) -> ProgramResult {
    let set = d.u8()?;
    ensure(d.0.len() == NUM_PUBLIC * 4, E_AMOUNT)?;
    let publics: [u32; NUM_PUBLIC] = core::array::from_fn(|i| u32::from_le_bytes(d.0[i * 4..i * 4 + 4].try_into().unwrap()));
    let b = acc[0].try_borrow()?;
    check_proof(set, proof_words(&b)?, &publics)
}
