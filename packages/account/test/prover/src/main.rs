//! For tests only: a proof from account data. stdin: consecutive u32 LE, stdout: the proof.
//! seed 8, asset, total (2 words), publics 61, then 2 inputs (sk 8, rho 8, amount 2, index, path 24*8) and 2 outputs (partial 8, amount 2).
use std::io::{Read, Write};
use zqash_core::air::{DEPTH, NUM_PUBLIC};
use zqash_core::note::Digest;
use zqash_prover::air::{Cells, Input, Output, Witness};
struct R(Vec<u32>, usize);
impl R {
    fn w(&mut self) -> u32 { self.1 += 1; self.0[self.1 - 1] }
    fn d(&mut self) -> Digest { core::array::from_fn(|_| self.w()) }
    fn u64(&mut self) -> u64 { self.w() as u64 | (self.w() as u64) << 32 }
}
fn main() {
    let mut b = vec![];
    std::io::stdin().read_to_end(&mut b).unwrap();
    let mut r = R(b.chunks(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())).collect(), 0);
    let mut seed = [0u8; 32];
    for c in seed.chunks_mut(4) { c.copy_from_slice(&r.w().to_le_bytes()); }
    let asset = r.w() as u8;
    let total = r.u64();
    let publics: [u32; NUM_PUBLIC] = core::array::from_fn(|_| r.w());
    let inputs = core::array::from_fn(|_| Input { sk: r.d(), rho: r.d(), amount: r.u64(), index: r.w(), path: core::array::from_fn::<_, DEPTH, _>(|_| r.d()) });
    let outputs = core::array::from_fn(|_| Output { partial: r.d(), amount: r.u64() });
    let w = Witness { asset, inputs, outputs };
    let proof = zqash_prover::prove::<zqash_core::params::P1, zqash_prover::P5>(&Cells::new(&w, total), &publics, seed);
    zqash_prover::verify_native::<zqash_core::params::P1>(&proof, &publics).expect("own verification");
    std::io::stdout().write_all(&proof.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<_>>()).unwrap();
}
