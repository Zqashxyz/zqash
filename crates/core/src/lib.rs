//! Zqash: notes, public statement and STARK verification (Plonky3 0.8.0 format, hiding FRI), no std.
#![no_std]
extern crate alloc;
pub mod air;
pub mod field;
pub mod generated;
pub mod merkle;
pub mod note;
pub mod params;
pub mod poseidon2;
pub mod transcript;
pub mod verifier;

/// Environment: SHA-256 and the CU counter.
pub trait Host {
    fn sha256(parts: &[&[u8]], out: &mut [u8; 32]);
    #[inline(always)]
    fn cu() -> u64 {
        0
    }
}

#[cfg(not(target_os = "solana"))]
pub struct Native;
#[cfg(not(target_os = "solana"))]
impl Host for Native {
    fn sha256(parts: &[&[u8]], out: &mut [u8; 32]) {
        use sha2::Digest;
        let mut h = sha2::Sha256::new();
        for p in parts {
            h.update(p);
        }
        out.copy_from_slice(&h.finalize());
    }
}
