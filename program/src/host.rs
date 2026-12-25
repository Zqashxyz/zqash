//! Syscalls and the event log.
extern crate alloc;
use alloc::vec::Vec;
use zqash_core::note::{to_bytes, Digest};
use zqash_core::Host;

pub struct Sbf;
impl Host for Sbf {
    #[inline(always)]
    fn sha256(parts: &[&[u8]], out: &mut [u8; 32]) {
        #[cfg(target_os = "solana")]
        // SAFETY: a slice of slices is the argument format of the syscall, out is exactly 32 bytes.
        unsafe {
            pinocchio::syscalls::sol_sha256(parts.as_ptr() as *const u8, parts.len() as u64, out.as_mut_ptr());
        }
        #[cfg(not(target_os = "solana"))]
        zqash_core::Native::sha256(parts, out)
    }
    #[inline(always)]
    fn cu() -> u64 {
        #[cfg(all(target_os = "solana", feature = "profile"))]
        unsafe {
            pinocchio::syscalls::sol_log_compute_units_();
        }
        0
    }
}

/// An event as one `Program data` line.
pub struct Event(Vec<u8>);
impl Event {
    pub fn new(kind: u8, pool: &[u8; 32]) -> Self {
        let mut v = Vec::with_capacity(900);
        v.extend_from_slice(b"ZQ1");
        v.push(kind);
        v.extend_from_slice(pool);
        Self(v)
    }
    pub fn bytes(mut self, b: &[u8]) -> Self {
        self.0.extend_from_slice(b);
        self
    }
    pub fn u8(self, v: u8) -> Self {
        self.bytes(&[v])
    }
    pub fn u32(self, v: u32) -> Self {
        self.bytes(&v.to_le_bytes())
    }
    pub fn u64(self, v: u64) -> Self {
        self.bytes(&v.to_le_bytes())
    }
    pub fn digest(self, d: &Digest) -> Self {
        self.bytes(&to_bytes(d))
    }
    pub fn emit(self) {
        let parts: [&[u8]; 1] = [&self.0];
        #[cfg(target_os = "solana")]
        // SAFETY: argument format as in sol_sha256.
        unsafe {
            pinocchio::syscalls::sol_log_data(parts.as_ptr() as *const u8, 1);
        }
        #[cfg(not(target_os = "solana"))]
        let _ = parts;
    }
}
