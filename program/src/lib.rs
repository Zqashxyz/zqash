//! Zqash: a hidden account on Solana. The contract is in SPEC.md.
//!
//! Only `transact` (by a proof) and the order it opened move the money of notes.
//! The admin can stop deposits and collect accumulated fees, nothing else.
#![allow(unexpected_cfgs)]
mod admin;
mod bags;
mod host;
mod money;
mod orders;
mod state;
mod transact;

use pinocchio::{entrypoint, error::ProgramError, AccountView, Address, ProgramResult};

entrypoint!(process);

pub const E_ACCOUNT: u32 = 100;
pub const E_ROOT: u32 = 101;
pub const E_SPENT: u32 = 102;
pub const E_FEE: u32 = 103;
pub const E_NOT_CANONICAL: u32 = 104;
pub const E_AUTH: u32 = 105;
pub const E_FULL: u32 = 106;
pub const E_PAUSED: u32 = 107;
pub const E_CAP: u32 = 108;
pub const E_AMOUNT: u32 = 109;
pub const E_ASSET: u32 = 110;
pub const E_EXISTS: u32 = 111;
pub const E_PARAMS: u32 = 112;
pub const E_SAME_NULLIFIER: u32 = 113;
pub const E_ACCOUNTING: u32 = 114;

pub fn err(c: u32) -> ProgramError {
    ProgramError::Custom(c)
}
#[inline(always)]
pub fn ensure(ok: bool, c: u32) -> ProgramResult {
    if ok {
        Ok(())
    } else {
        Err(err(c))
    }
}

/// Reads instruction data in order. `end` rejects extra bytes.
pub struct Data<'a>(pub &'a [u8]);
impl<'a> Data<'a> {
    pub fn take(&mut self, n: usize) -> Result<&'a [u8], ProgramError> {
        if n > self.0.len() {
            return Err(ProgramError::InvalidInstructionData);
        }
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        Ok(a)
    }
    pub fn u8(&mut self) -> Result<u8, ProgramError> {
        Ok(self.take(1)?[0])
    }
    pub fn u16(&mut self) -> Result<u16, ProgramError> {
        let b = self.take(2)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }
    pub fn u32(&mut self) -> Result<u32, ProgramError> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    pub fn u64(&mut self) -> Result<u64, ProgramError> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    pub fn key(&mut self) -> Result<&'a [u8; 32], ProgramError> {
        Ok(self.take(32)?.try_into().unwrap())
    }
    pub fn end(&self) -> ProgramResult {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(ProgramError::InvalidInstructionData)
        }
    }
}

pub fn process(id: &Address, acc: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let (&tag, d) = data.split_first().ok_or(ProgramError::InvalidInstructionData)?;
    let d = Data(d);
    match tag {
        0 => admin::initialize(id, acc, d),
        1 => admin::add_asset(id, acc, d),
        2 => admin::configure(id, acc, d),
        3 => admin::set_limits(id, acc, d),
        4 => admin::propose_admin(id, acc, d),
        5 => admin::accept_admin(id, acc, d),
        6 => admin::collect_fees(id, acc, d),
        7 => money::deposit(id, acc, d),
        8 => match acc {
            [buf, auth, ..] => {
                d.end()?;
                state::init_buffer(buf, id, auth)
            }
            _ => Err(ProgramError::NotEnoughAccountKeys),
        },
        9 => match acc {
            [buf, auth, ..] => write_buffer(id, buf, auth, d),
            _ => Err(ProgramError::NotEnoughAccountKeys),
        },
        10 => match acc {
            [buf, auth, ..] => {
                d.end()?;
                state::check_buffer(buf, id, auth)?;
                state::close(buf, auth)
            }
            _ => Err(ProgramError::NotEnoughAccountKeys),
        },
        11 => money::take_order(id, acc, d),
        12 => money::settle_order(id, acc, d),
        13 => money::refund_order(id, acc, d),
        14 => transact::transact(id, acc, d),
        15 => bags::configure(id, acc, d),
        16 => bags::add(id, acc, d),
        17 => bags::deposit(id, acc, d),
        18 => bags::transact(id, acc, d),
        19 => orders::open(id, acc, d),
        20 => orders::take(id, acc, d),
        orders::SETTLE_TAG => orders::settle(id, acc, d),
        22 => orders::close_order(id, acc, d),
        #[cfg(feature = "bench")]
        200 => transact::verify_only(acc, d),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

fn write_buffer(id: &Address, buf: &mut AccountView, auth: &AccountView, mut d: Data) -> ProgramResult {
    state::check_buffer(buf, id, auth)?;
    let at = state::BUF_HEAD + u32::from_le_bytes(d.take(4)?.try_into().unwrap()) as usize;
    let mut b = buf.try_borrow_mut()?;
    b.get_mut(at..at + d.0.len()).ok_or(err(E_ACCOUNT))?.copy_from_slice(d.0);
    Ok(())
}

#[cfg(all(feature = "mainnet", feature = "set3"))]
compile_error!("mainnet and set3 (bench included) are not built together: the mainnet build has set 3 only");
