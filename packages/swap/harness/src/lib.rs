//! FOR TESTS ONLY. A pool around the order without a proof: anyone can open an order.
//! Instead of a tree, notes are printed to return data. ZEC vault: token account PDA ["vault"].
#![allow(unexpected_cfgs)]
use pinocchio::{
    cpi::{set_return_data, Seed, Signer},
    entrypoint,
    error::ProgramError,
    AccountView, Address, ProgramResult,
};
use zqash_order as order;

entrypoint!(process);

pub fn process(id: &Address, acc: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let (&tag, d) = data.split_first().ok_or(ProgramError::InvalidInstructionData)?;
    match (tag, acc) {
        // nullifier [32], order bump, token account bump, vault bump, Terms
        (10, [payer, ord, ord_token, vault, vault_auth, mint, ..]) if d.len() == 35 + order::Terms::LEN => {
            let nullifier: [u8; 32] = d[..32].try_into().unwrap();
            let t = order::Terms::read(&d[35..])?;
            let b = [d[34]];
            let seeds = [Seed::from(b"vault".as_ref()), Seed::from(b.as_ref())];
            order::open(
                order::Open { payer, order: ord, order_token: ord_token, vault, vault_authority: vault_auth, mint },
                id,
                &nullifier,
                [d[32], d[33]],
                &t,
                &[Signer::from(&seeds)],
            )
        }
        (11, [ord, filler, ord_token, filler_token, rent_payer, ixs, ..]) if d.len() == 1 => {
            order::take(order::Take { order: ord, order_token: ord_token, filler, filler_token, rent_payer, instructions: ixs }, id, d[0], 12)
        }
        (12, [ord, filler, recipient, rent_payer, vault_auth, ..]) if d.len() == order::Pay::LEN => {
            let n = order::settle(order::Settle { order: ord, filler, recipient, rent_payer }, id, order::Pay::read(d)?, vault_auth.address())?;
            n.map(ret);
            Ok(())
        }
        (13, [ord, ord_token, vault, rent_payer, ..]) if d.len() == 1 => {
            ret(order::refund(order::Refund { order: ord, order_token: ord_token, vault, rent_payer }, id, d[0])?);
            Ok(())
        }
        _ => Err(ProgramError::InvalidInstructionData),
    }
}
fn ret(n: order::NoteOut) {
    let mut b = [0u8; 40];
    b[..32].copy_from_slice(&n.partial);
    b[32..].copy_from_slice(&n.amount.to_le_bytes());
    set_return_data(&b);
}
