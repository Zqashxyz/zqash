//! Notes, public statement and context (SPEC.md, sections 2, 4, 5).
use crate::air::*;
use crate::field::P;
use crate::poseidon2::compress;
use crate::Host;

pub type Digest = [u32; 8];
pub const CT_LEN: usize = 72;
pub const TERMS_LEN: usize = 89;
/// For an order: terms, refund ciphertext, proceeds ciphertext.
pub const EXT_LEN: usize = TERMS_LEN + 2 * CT_LEN;
pub const CONTEXT_TAG: &[u8] = b"zqash/transact/v1";
/// Coins outside the short list of the pool: their number takes 4 bytes, and the context has its own tag.
pub const CONTEXT_TAG_WIDE: &[u8] = b"zqash/transact/v2";
pub const FIRST_WIDE: u32 = 256;

pub fn limbs(amount: u64) -> [u32; 4] {
    core::array::from_fn(|i| (amount >> (16 * i)) as u32 & 0xffff)
}
pub fn val(asset: u32, amount: u64) -> Digest {
    let a = limbs(amount);
    [asset, a[0], a[1], a[2], a[3], DOM_NOTE, 0, 0]
}
pub fn owner(sk: &Digest) -> Digest {
    compress(sk, &[DOM_OWNER, 0, 0, 0, 0, 0, 0, 0])
}
pub fn partial(owner: &Digest, rho: &Digest) -> Digest {
    compress(owner, rho)
}
pub fn commitment(partial: &Digest, asset: u32, amount: u64) -> Digest {
    compress(partial, &val(asset, amount))
}
pub fn nullifier(sk: &Digest, index: u32) -> Digest {
    compress(sk, &[DOM_NF, index, 0, 0, 0, 0, 0, 0])
}

/// 32 bytes into 8 elements. None if a number is not canonical.
pub fn digest(b: &[u8]) -> Option<Digest> {
    if b.len() != 32 {
        return None;
    }
    let mut d = [0u32; 8];
    for (o, c) in d.iter_mut().zip(b.chunks_exact(4)) {
        *o = u32::from_le_bytes([c[0], c[1], c[2], c[3]]);
        if *o as u64 >= P {
            return None;
        }
    }
    Some(d)
}
pub fn to_bytes(d: &Digest) -> [u8; 32] {
    let mut b = [0; 32];
    for (c, x) in b.chunks_exact_mut(4).zip(d) {
        c.copy_from_slice(&x.to_le_bytes());
    }
    b
}

/// Everything the proof is bound to, except the note hashes.
pub struct Context<'a> {
    pub program: &'a [u8; 32],
    pub pool: &'a [u8; 32],
    pub cluster: &'a [u8; 32],
    pub params: u8,
    pub action: u8,
    pub asset: u32,
    pub amount: u64,
    pub fee: u64,
    pub recipient: &'a [u8; 32],
    pub relayer: &'a [u8; 32],
    /// ct1 || ct2
    pub cts: &'a [u8],
    /// Empty or EXT_LEN bytes.
    pub ext: &'a [u8],
}
impl Context<'_> {
    pub fn hash<H: Host>(&self) -> [u8; 32] {
        let mut out = [0; 32];
        let asset = self.asset.to_le_bytes();
        let (tag, asset) = if self.asset < FIRST_WIDE { (CONTEXT_TAG, &asset[..1]) } else { (CONTEXT_TAG_WIDE, &asset[..]) };
        H::sha256(
            &[
                tag,
                self.program,
                self.pool,
                self.cluster,
                &[self.params, self.action],
                asset,
                &self.amount.to_le_bytes(),
                &self.fee.to_le_bytes(),
                self.recipient,
                self.relayer,
                self.cts,
                self.ext,
            ],
            &mut out,
        );
        out
    }
}

/// Public values of the circuit.
pub fn publics(nf: [&Digest; 2], root: &Digest, cm: [&Digest; 2], asset: u32, total: u64, context: &[u8; 32]) -> [u32; NUM_PUBLIC] {
    let mut p = [0; NUM_PUBLIC];
    p[PUB_NF..PUB_NF + 8].copy_from_slice(nf[0]);
    p[PUB_NF + 8..PUB_NF + 16].copy_from_slice(nf[1]);
    p[PUB_ROOT..PUB_ROOT + 8].copy_from_slice(root);
    p[PUB_CM..PUB_CM + 8].copy_from_slice(cm[0]);
    p[PUB_CM + 8..PUB_CM + 16].copy_from_slice(cm[1]);
    p[PUB_ASSET] = asset;
    p[PUB_TOTAL..PUB_TOTAL + 4].copy_from_slice(&limbs(total));
    for i in 0..16 {
        p[PUB_CONTEXT + i] = u16::from_le_bytes([context[2 * i], context[2 * i + 1]]) as u32;
    }
    p
}
