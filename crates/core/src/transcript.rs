//! Exact copy of `SerializingChallenger32<KoalaBear, HashChallenger<u8, Sha256, 32>>` from Plonky3.
use crate::field::{Ext, P};
use crate::Host;
use alloc::vec::Vec;
use core::marker::PhantomData;

pub struct Transcript<H> {
    input: Vec<u8>,
    out: [u8; 32],
    left: usize,
    _h: PhantomData<H>,
}
impl<H: Host> Transcript<H> {
    #[allow(clippy::new_without_default)]
    pub fn new() -> Self {
        Self { input: Vec::with_capacity(6000), out: [0; 32], left: 0, _h: PhantomData }
    }
    pub fn observe(&mut self, b: &[u8]) {
        self.left = 0;
        self.input.extend_from_slice(b);
    }
    fn byte(&mut self) -> u8 {
        if self.left == 0 {
            H::sha256(&[&self.input], &mut self.out);
            self.input.clear();
            self.input.extend_from_slice(&self.out);
            self.left = 32;
        }
        self.left -= 1;
        self.out[self.left]
    }
    fn word(&mut self) -> u32 {
        u32::from_le_bytes([self.byte(), self.byte(), self.byte(), self.byte()])
    }
    pub fn base(&mut self) -> u32 {
        loop {
            let v = self.word() & 0x7fff_ffff;
            if (v as u64) < P {
                return v;
            }
        }
    }
    pub fn ext<E: Ext>(&mut self) -> E {
        let mut e = E::zero();
        for l in e.limbs_mut() {
            *l = self.base();
        }
        e
    }
    pub fn bits(&mut self, n: usize) -> u32 {
        self.word() & ((1u32 << n) - 1)
    }
    /// Proof-of-work: `w` is 4 bytes of a field element in Montgomery form.
    pub fn check_pow(&mut self, bits: usize, w: &[u8]) -> bool {
        let _ = self.byte();
        self.observe(w);
        self.bits(bits) == 0
    }
}
