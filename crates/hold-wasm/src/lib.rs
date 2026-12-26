//! Proof of holding without wasm-bindgen: input and output through linear memory. Wrapper: js/hold.mjs.
//!
//! Input, little-endian:
//!   publics [71] u32     zqash_hold::air::publics
//!   seed [32]            from crypto.getRandomValues, new for every proof
//!   4 x note:  sk [32], rho [32], amount u64, index u32, 0 u32, path [24][32], spent [31][32]
//! For `verify` only the public values are read, and the proof lies in `reserve`.
use zqash_core::air::DEPTH;
use zqash_core::note::{Digest, digest};
use zqash_hold::air::{Input, NOTES, NUM_PUBLIC, SPENT_DEPTH, Witness};

const NOTE_LEN: usize = 80 + 32 * (DEPTH + SPENT_DEPTH);
const IN_LEN: usize = 4 * NUM_PUBLIC + 32 + NOTES * NOTE_LEN;
static mut IN: [u8; IN_LEN] = [0; IN_LEN];
static mut OUT: Vec<u8> = Vec::new();

const BAD_INPUT: i32 = -1;
/// The witness does not fit the statement: the proof would not pass.
const BAD_WITNESS: i32 = -3;

#[unsafe(no_mangle)]
pub extern "C" fn input() -> *mut u8 {
    &raw mut IN as *mut u8
}
#[unsafe(no_mangle)]
pub extern "C" fn input_len() -> usize {
    IN_LEN
}
#[unsafe(no_mangle)]
pub extern "C" fn output() -> *const u8 {
    // SAFETY: one thread, JS makes the calls one at a time.
    unsafe { (*(&raw const OUT)).as_ptr() }
}
#[unsafe(no_mangle)]
pub extern "C" fn reserve(n: usize) -> *mut u8 {
    // SAFETY: see output().
    unsafe {
        let o = &mut *(&raw mut OUT);
        o.clear();
        o.resize(n.min(1 << 20), 0);
        o.as_mut_ptr()
    }
}
fn publics(b: &[u8]) -> [u32; NUM_PUBLIC] {
    core::array::from_fn(|i| u32::from_le_bytes(b[4 * i..4 * i + 4].try_into().unwrap()))
}
fn note(b: &[u8]) -> Option<Input> {
    let d = |i: usize| digest(&b[i..i + 32]);
    let index = u32::from_le_bytes(b[72..76].try_into().unwrap());
    let mut x = Input { sk: d(0)?, rho: d(32)?, amount: u64::from_le_bytes(b[64..72].try_into().unwrap()), index, path: [[0; 8]; DEPTH], spent: [[0; 8]; SPENT_DEPTH] };
    let all: Option<Vec<Digest>> = (0..DEPTH + SPENT_DEPTH).map(|i| d(80 + 32 * i)).collect();
    let all = all?;
    x.path.copy_from_slice(&all[..DEPTH]);
    x.spent.copy_from_slice(&all[DEPTH..]);
    (index >> DEPTH == 0).then_some(x)
}
/// Proves, verifies and returns the length in bytes. Below 0: an error. The input is erased so that secrets do not stay in memory.
#[unsafe(no_mangle)]
pub extern "C" fn run_prover() -> i32 {
    // SAFETY: see output().
    let b = unsafe { &mut *(&raw mut IN) };
    let p = publics(b);
    let at = 4 * NUM_PUBLIC;
    let seed: [u8; 32] = b[at..at + 32].try_into().unwrap();
    let list: Option<Vec<Input>> = b[at + 32..].chunks_exact(NOTE_LEN).map(note).collect();
    b.fill(0);
    core::hint::black_box(b);
    let Some(inputs) = list.and_then(|l| l.try_into().ok()) else { return BAD_INPUT };
    if p.iter().any(|&x| x as u64 >= zqash_core::field::P) {
        return BAD_INPUT;
    }
    let out = zqash_hold::prove(&Witness { inputs }, &p, seed);
    if zqash_hold::verify(&out, &p).is_err() {
        return BAD_WITNESS;
    }
    let n = out.len() as i32;
    // SAFETY: see output().
    unsafe { *(&raw mut OUT) = out };
    n
}
/// 0: valid, otherwise `zqash_hold::Error`.
#[unsafe(no_mangle)]
pub extern "C" fn verify() -> i32 {
    // SAFETY: see output().
    let (b, proof) = unsafe { (&*(&raw const IN), &*(&raw const OUT)) };
    zqash_hold::verify(proof, &publics(b)).map_or_else(|e| e as i32, |_| 0)
}
