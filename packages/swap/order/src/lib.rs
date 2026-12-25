//! Swap order: ZEC left the hidden account by a proof, SOL must come in return.
//!
//! Life of an order: `open` (inside an exit by proof), then either `take` + swap + `settle` in ONE
//! transaction, or `refund` after the deadline. There are no other endings, so the money never gets stuck.
//!
//! The pool program checks the proof, the nullifier, the tree and the accounting by asset. The crate is responsible
//! only for the order. `settle` and `refund` return what the pool must write to the tree.
#![no_std]
#![allow(unexpected_cfgs)]
use pinocchio::{
    cpi::{Seed, Signer},
    error::ProgramError,
    sysvars::{clock::Clock, instructions::Instructions, rent::Rent, Sysvar},
    AccountView, Address, ProgramResult,
};
use pinocchio_system::instructions::{Allocate, Assign, CreateAccount, Transfer as SolTransfer};
use pinocchio_token::instructions::{CloseAccount, InitializeAccount3, Transfer};

pub const ORDER_SEED: &[u8] = b"order";
pub const TOKEN_SEED: &[u8] = b"order_token";
pub const ORDER_LEN: usize = 224;
const MAGIC: [u8; 8] = *b"ZQORDER1";
const OPEN: u8 = 1;
const TAKEN: u8 = 2;
/// SOL to an address.
pub const OUT_ADDRESS: u8 = 0;
/// SOL back to the hidden account as a note.
pub const OUT_NOTE: u8 = 1;
/// ZEC cannot be kept outside the pool any longer.
pub const MAX_LIFETIME: i64 = 3600;

pub const E_ACCOUNT: u32 = 200;
pub const E_STATE: u32 = 201;
pub const E_EXPIRED: u32 = 202;
pub const E_NOT_EXPIRED: u32 = 203;
pub const E_MIN_OUT: u32 = 204;
pub const E_NO_SETTLE: u32 = 205;
pub const E_NOT_TOP_LEVEL: u32 = 206;
pub const E_RECIPIENT: u32 = 207;
pub const E_DEADLINE: u32 = 208;
pub const E_TERMS: u32 = 209;
pub const E_AUTH: u32 = 210;

fn err(c: u32) -> ProgramError {
    ProgramError::Custom(c)
}
fn ensure(ok: bool, c: u32) -> ProgramResult {
    if ok {
        Ok(())
    } else {
        Err(err(c))
    }
}

/// Terms bound by the proof. The byte order in `hash_parts` is part of the contract.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Terms {
    pub out_kind: u8,
    pub amount_in: u64,
    pub min_out: u64,
    pub deadline: i64,
    /// An address for OUT_ADDRESS, the partial commitment of a SOL note for OUT_NOTE.
    pub recipient: [u8; 32],
    /// Partial commitment of the refund note: everything except asset and amount.
    pub refund_partial: [u8; 32],
}
impl Terms {
    pub const LEN: usize = 89;
    pub fn read(d: &[u8]) -> Result<Self, ProgramError> {
        if d.len() != Self::LEN {
            return Err(ProgramError::InvalidInstructionData);
        }
        let u = |at: usize| u64::from_le_bytes(d[at..at + 8].try_into().unwrap());
        Ok(Self {
            out_kind: d[0],
            amount_in: u(1),
            min_out: u(9),
            deadline: u(17) as i64,
            recipient: d[25..57].try_into().unwrap(),
            refund_partial: d[57..89].try_into().unwrap(),
        })
    }
}

#[repr(C)]
struct Order {
    magic: [u8; 8],
    state: u8,
    out_kind: u8,
    _pad: [u8; 6],
    amount_in: u64,
    min_out: u64,
    deadline: i64,
    recipient: [u8; 32],
    refund_partial: [u8; 32],
    rent_payer: [u8; 32],
    vault: [u8; 32],
    nullifier: [u8; 32],
    /// Balance of the filler right after take: the swap proceeds are counted from it.
    filler_lamports: u64,
    _reserved: [u8; 16],
}
const _: () = assert!(core::mem::size_of::<Order>() == ORDER_LEN);

fn load<'a>(a: &'a mut AccountView, program: &Address) -> Result<&'a mut Order, ProgramError> {
    ensure(a.owned_by(program) && a.data_len() == ORDER_LEN, E_ACCOUNT)?;
    a.check_borrow_mut()?;
    // SAFETY: length and owner are checked, account data is aligned to 8, all fields accept any bits.
    // The reference lives no longer than the borrow of `a`.
    let o = unsafe { &mut *(a.data_mut_ptr() as *mut Order) };
    ensure(o.magic == MAGIC, E_ACCOUNT)?;
    Ok(o)
}

/// The address may have been funded beforehand, so CreateAccount is not always possible.
fn create_pda(payer: &AccountView, acc: &mut AccountView, space: usize, owner: &Address, signer: &Signer) -> ProgramResult {
    let signer = core::slice::from_ref(signer);
    let need = Rent::get()?.try_minimum_balance(space)?;
    let have = acc.lamports();
    if have == 0 {
        return CreateAccount { from: payer, to: acc, lamports: need, space: space as u64, owner }.invoke_signed(signer);
    }
    if have < need {
        SolTransfer { from: payer, to: acc, lamports: need - have }.invoke()?;
    }
    Allocate { account: acc, space: space as u64 }.invoke_signed(signer)?;
    Assign { account: acc, owner }.invoke_signed(signer)
}

fn token_balance(a: &AccountView) -> Result<u64, ProgramError> {
    ensure(a.owned_by(&pinocchio_token::ID) && a.data_len() == 165, E_ACCOUNT)?;
    let d = a.try_borrow()?;
    Ok(u64::from_le_bytes(d[64..72].try_into().unwrap()))
}

pub struct Open<'a> {
    pub payer: &'a mut AccountView,
    pub order: &'a mut AccountView,
    pub order_token: &'a mut AccountView,
    pub vault: &'a mut AccountView,
    pub vault_authority: &'a AccountView,
    pub mint: &'a AccountView,
}
/// Call AFTER the proof is verified, where `terms` and `nullifier` are bound. The pool checks `vault` and `mint`.
/// An expired proof is rejected here: the notes of the user stay untouched.
pub fn open(a: Open, program: &Address, nullifier: &[u8; 32], bumps: [u8; 2], t: &Terms, vault_signer: &[Signer]) -> ProgramResult {
    let now = Clock::get()?.unix_timestamp;
    ensure(t.deadline > now && t.deadline - now <= MAX_LIFETIME, E_DEADLINE)?;
    ensure(t.amount_in > 0 && t.min_out > 0 && t.out_kind <= OUT_NOTE, E_TERMS)?;
    ensure(a.payer.is_signer(), E_AUTH)?;
    let key = *a.order.address();

    let b = [bumps[0]];
    let seeds = [Seed::from(ORDER_SEED), Seed::from(nullifier.as_ref()), Seed::from(b.as_ref())];
    create_pda(a.payer, a.order, ORDER_LEN, program, &Signer::from(&seeds))?;
    let b = [bumps[1]];
    let seeds = [Seed::from(TOKEN_SEED), Seed::from(key.as_ref()), Seed::from(b.as_ref())];
    create_pda(a.payer, a.order_token, 165, &pinocchio_token::ID, &Signer::from(&seeds))?;
    InitializeAccount3::new(a.order_token, a.mint, &key).invoke()?;
    Transfer::new(a.vault, a.order_token, a.vault_authority, t.amount_in).invoke_signed(vault_signer)?;

    let payer = *a.payer.address();
    let vault = *a.vault.address();
    // SAFETY: the account was just created with length ORDER_LEN and our owner, alignment 8.
    let o = unsafe { &mut *(a.order.data_mut_ptr() as *mut Order) };
    *o = Order {
        magic: MAGIC,
        state: OPEN,
        out_kind: t.out_kind,
        _pad: [0; 6],
        amount_in: t.amount_in,
        min_out: t.min_out,
        deadline: t.deadline,
        recipient: t.recipient,
        refund_partial: t.refund_partial,
        rent_payer: payer.to_bytes(),
        vault: vault.to_bytes(),
        nullifier: *nullifier,
        filler_lamports: 0,
        _reserved: [0; 16],
    };
    Ok(())
}

/// Transfers ALL tokens of the order and closes the token account. The entire balance on purpose: otherwise anyone
/// could block the closing by sending one unit of ZEC.
fn drain(order: &AccountView, order_token: &AccountView, to: &AccountView, rent_to: &AccountView, nullifier: &[u8; 32], bump: u8) -> ProgramResult {
    let b = [bump];
    let seeds = [Seed::from(ORDER_SEED), Seed::from(nullifier.as_ref()), Seed::from(b.as_ref())];
    let signer = [Signer::from(&seeds)];
    Transfer::new(order_token, to, order, token_balance(order_token)?).invoke_signed(&signer)?;
    CloseAccount::new(order_token, rent_to, order).invoke_signed(&signer)
}

pub struct Take<'a> {
    pub order: &'a mut AccountView,
    pub order_token: &'a AccountView,
    pub filler: &'a AccountView,
    pub filler_token: &'a AccountView,
    pub rent_payer: &'a AccountView,
    pub instructions: &'a AccountView,
}
/// This top-level instruction of `program` is followed by its instruction `settle_tag` with accounts [order, filler, ..].
pub fn settle_follows(instructions: &AccountView, program: &Address, settle_tag: u8, order: &Address, filler: &Address) -> ProgramResult {
    let ix = Instructions::try_from(instructions)?;
    let me = ix.load_current_index() as usize;
    // A call through CPI: the current top-level instruction is a foreign one.
    ensure(ix.load_instruction_at(me)?.get_program_id() == program, E_NOT_TOP_LEVEL)?;
    for i in me + 1..ix.num_instructions() {
        let n = ix.load_instruction_at(i)?;
        if n.get_program_id() == program
            && n.get_instruction_data().first() == Some(&settle_tag)
            && n.num_account_metas() >= 2
            && n.get_instruction_account_at(0)?.key == *order
            && n.get_instruction_account_at(1)?.key == *filler
        {
            return Ok(());
        }
    }
    Err(err(E_NO_SETTLE))
}

/// Gives ZEC to the filler if this very transaction later has a `settle` of the same order from the same filler.
/// If `settle` is not reached or fails, the whole transaction is rolled back.
/// Contract with the pool: the settle instruction starts with byte `settle_tag`, accounts [order, filler, ..].
pub fn take(a: Take, program: &Address, bump: u8, settle_tag: u8) -> ProgramResult {
    ensure(a.filler.is_signer(), E_AUTH)?;
    let key = *a.order.address();
    let nullifier = {
        let o = load(a.order, program)?;
        ensure(o.state == OPEN, E_STATE)?;
        ensure(Clock::get()?.unix_timestamp <= o.deadline, E_EXPIRED)?;
        ensure(&o.rent_payer == a.rent_payer.address().as_array(), E_ACCOUNT)?;
        o.state = TAKEN;
        o.nullifier
    };
    settle_follows(a.instructions, program, settle_tag, &key, a.filler.address())?;
    drain(a.order, a.order_token, a.filler_token, a.rent_payer, &nullifier, bump)?;
    let lamports = a.filler.lamports();
    load(a.order, program)?.filler_lamports = lamports;
    Ok(())
}

/// The note the pool must add to the tree: `H(partial, asset, amount)`.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct NoteOut {
    pub partial: [u8; 32],
    pub amount: u64,
}

/// How much the filler pays.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Pay {
    /// Exactly this much, from its own money.
    Exact(u64),
    /// All proceeds since take except `keep` (gas fee). The user gets the better rate.
    Proceeds { keep: u64 },
}
impl Pay {
    pub const LEN: usize = 9;
    /// have: the balance of the filler now, had: right after take.
    pub fn amount(self, have: u64, had: u64) -> u64 {
        match self {
            Self::Exact(v) => v,
            Self::Proceeds { keep } => have.saturating_sub(had).saturating_sub(keep),
        }
    }
    pub fn read(d: &[u8]) -> Result<Self, ProgramError> {
        if d.len() != Self::LEN {
            return Err(ProgramError::InvalidInstructionData);
        }
        let v = u64::from_le_bytes(d[1..].try_into().unwrap());
        match d[0] {
            0 => Ok(Self::Exact(v)),
            1 => Ok(Self::Proceeds { keep: v }),
            _ => Err(ProgramError::InvalidInstructionData),
        }
    }
}

pub struct Settle<'a> {
    pub order: &'a mut AccountView,
    pub filler: &'a AccountView,
    pub recipient: &'a AccountView,
    pub rent_payer: &'a mut AccountView,
}
/// The filler pays by itself. We do not measure the balance growth of the recipient on purpose:
/// two orders to one address would count one payment twice.
pub fn settle(a: Settle, program: &Address, pay: Pay, sol_vault: &Address) -> Result<Option<NoteOut>, ProgramError> {
    ensure(a.filler.is_signer(), E_AUTH)?;
    let have = a.filler.lamports();
    let (kind, recipient, amount_out) = {
        let o = load(a.order, program)?;
        ensure(o.state == TAKEN, E_STATE)?;
        let amount_out = pay.amount(have, o.filler_lamports);
        ensure(amount_out >= o.min_out, E_MIN_OUT)?;
        ensure(&o.rent_payer == a.rent_payer.address().as_array(), E_ACCOUNT)?;
        (o.out_kind, o.recipient, amount_out)
    };
    let want = if kind == OUT_NOTE { sol_vault.as_array() } else { &recipient };
    ensure(a.recipient.address().as_array() == want, E_RECIPIENT)?;
    SolTransfer { from: a.filler, to: a.recipient, lamports: amount_out }.invoke()?;
    close(a.order, a.rent_payer)?;
    Ok((kind == OUT_NOTE).then_some(NoteOut { partial: recipient, amount: amount_out }))
}

pub struct Refund<'a> {
    pub order: &'a mut AccountView,
    pub order_token: &'a AccountView,
    pub vault: &'a AccountView,
    pub rent_payer: &'a mut AccountView,
}
/// After the deadline anyone calls it. A pause of deposits does not affect refunds.
pub fn refund(a: Refund, program: &Address, bump: u8) -> Result<NoteOut, ProgramError> {
    let (note, nullifier) = {
        let o = load(a.order, program)?;
        ensure(o.state == OPEN, E_STATE)?;
        ensure(Clock::get()?.unix_timestamp > o.deadline, E_NOT_EXPIRED)?;
        ensure(&o.rent_payer == a.rent_payer.address().as_array() && &o.vault == a.vault.address().as_array(), E_ACCOUNT)?;
        (NoteOut { partial: o.refund_partial, amount: o.amount_in }, o.nullifier)
    };
    drain(a.order, a.order_token, a.vault, a.rent_payer, &nullifier, bump)?;
    close(a.order, a.rent_payer)?;
    Ok(note)
}

fn close(order: &mut AccountView, to: &mut AccountView) -> ProgramResult {
    ensure(order.address() != to.address(), E_ACCOUNT)?;
    to.set_lamports(to.lamports().checked_add(order.lamports()).ok_or(ProgramError::ArithmeticOverflow)?);
    order.close()
}
