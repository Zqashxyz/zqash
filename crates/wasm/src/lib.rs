//! Prover in the browser without wasm-bindgen: input and output through linear memory. Wrapper: js/prover.mjs.
//!
//! Input, 2060 bytes, little-endian:
//!   seed [32]            from crypto.getRandomValues, new for every proof
//!   params u32
//!   publics [61] u32     SPEC.md, section 4
//!   asset u32            the real asset of the notes (the public one may be 0)
//!   2 x input:  sk [32], rho [32], amount u64, index u32, 0 u32, path [24][32]
//!   2 x output: partial [32], amount u64
use zqash_core::air::{DEPTH, NUM_PUBLIC, PUB_TOTAL};
use zqash_core::note::{Digest, digest};
use zqash_core::params::{self, Set};
use zqash_core::poseidon2::compress;
use p3_field::{BasedVectorSpace, ExtensionField, TwoAdicField};
use zqash_prover::air::{F, Cells, Input, Output, Witness};
use zqash_prover::{P5, prove, verify_native};

const IN_LEN: usize = 32 + 4 + 4 * NUM_PUBLIC + 4 + 2 * (80 + 32 * DEPTH) + 2 * 40;
const _: () = assert!(IN_LEN == 2060);
static mut IN: [u8; IN_LEN] = [0; IN_LEN];
static mut OUT: Vec<u32> = Vec::new();

pub const BAD_INPUT: i32 = -1;
pub const BAD_PARAMS: i32 = -2;
/// The witness does not fit the statement: the proof would not pass verification.
pub const BAD_WITNESS: i32 = -3;

#[unsafe(no_mangle)]
pub extern "C" fn input() -> *mut u8 {
    &raw mut IN as *mut u8
}
#[unsafe(no_mangle)]
pub extern "C" fn input_len() -> usize {
    IN_LEN
}
#[unsafe(no_mangle)]
pub extern "C" fn output() -> *const u32 {
    // SAFETY: one thread, JS makes the calls one at a time.
    unsafe { (*(&raw const OUT)).as_ptr() }
}

struct Reader<'a>(&'a [u8]);
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> &'a [u8] {
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        a
    }
    fn u32(&mut self) -> u32 {
        u32::from_le_bytes(self.take(4).try_into().unwrap())
    }
    fn u64(&mut self) -> u64 {
        u64::from_le_bytes(self.take(8).try_into().unwrap())
    }
    fn digest(&mut self) -> Option<Digest> {
        digest(self.take(32))
    }
}
struct Request {
    seed: [u8; 32],
    params: u32,
    publics: [u32; NUM_PUBLIC],
    cells: Cells,
}
fn parse(b: &[u8]) -> Option<Request> {
    let mut r = Reader(b);
    let seed = r.take(32).try_into().unwrap();
    let params = r.u32();
    let publics: [u32; NUM_PUBLIC] = core::array::from_fn(|_| r.u32());
    let asset = r.u32();
    if asset as u64 >= zqash_core::field::P {
        return None;
    }
    let mut input = || {
        let (sk, rho, amount, index) = (r.digest()?, r.digest()?, r.u64(), r.u32());
        r.u32();
        let mut path = [[0; 8]; DEPTH];
        for p in &mut path {
            *p = r.digest()?;
        }
        (index >> DEPTH == 0).then_some(Input { sk, rho, amount, index, path })
    };
    let inputs = [input()?, input()?];
    let mut output = || Some(Output { partial: r.digest()?, amount: r.u64() });
    let outputs = [output()?, output()?];
    let total = (0..4).map(|i| (publics[PUB_TOTAL + i] as u64 & 0xffff) << (16 * i)).sum();
    Some(Request { seed, params, publics, cells: Cells::new(&Witness { asset, inputs, outputs }, total) })
}
fn run<T: Set, X: ExtensionField<F> + TwoAdicField + BasedVectorSpace<F>>(q: &Request) -> i32 {
    let out = prove::<T, X>(&q.cells, &q.publics, q.seed);
    // We verify with the same code as in the program: an invalid proof never gets out.
    if verify_native::<T>(&out, &q.publics).is_err() {
        return BAD_WITNESS;
    }
    let n = out.len() as i32;
    // SAFETY: see output().
    unsafe { *(&raw mut OUT) = out };
    n
}
/// Proves, verifies and returns the length in u32 words. Below 0: an error.
/// The input is erased so that secrets do not stay in memory.
#[unsafe(no_mangle)]
pub extern "C" fn run_prover() -> i32 {
    // SAFETY: see output().
    let q = unsafe {
        let b = &mut *(&raw mut IN);
        let q = parse(b);
        b.fill(0);
        core::hint::black_box(b);
        q
    };
    let Some(q) = q else { return BAD_INPUT };
    match q.params {
        1 => run::<params::P1, P5>(&q),
        2 => run::<params::P2, P5>(&q),
        3 => run::<params::P3, P5>(&q),
        #[cfg(feature = "bench")]
        101 => run::<params::L4, P5>(&q),
        #[cfg(feature = "bench")]
        104 => run::<params::L5M110, P5>(&q),
        #[cfg(feature = "bench")]
        105 => run::<params::L4M110, P5>(&q),
        #[cfg(feature = "bench")]
        106 => run::<params::Q128, zqash_prover::P8>(&q),
        #[cfg(feature = "bench")]
        107 => run::<params::Q160, zqash_prover::P8>(&q),
        _ => BAD_PARAMS,
    }
}
/// Verification of a foreign proof (relayer). Input: params u32, publics [61] u32 at the start of IN, the proof in `reserve`.
#[unsafe(no_mangle)]
pub extern "C" fn reserve(words: usize) -> *mut u32 {
    // SAFETY: see output().
    unsafe {
        let o = &mut *(&raw mut OUT);
        o.clear();
        o.resize(words.min(1 << 16), 0);
        o.as_mut_ptr()
    }
}
/// 0: valid, otherwise a verifier error code (SPEC.md, section 10) or below 0.
#[unsafe(no_mangle)]
pub extern "C" fn verify() -> i32 {
    // SAFETY: see output().
    let (b, proof) = unsafe { (&*(&raw const IN), &*(&raw const OUT)) };
    let mut r = Reader(b);
    let set = r.u32();
    let publics: [u32; NUM_PUBLIC] = core::array::from_fn(|_| r.u32());
    match set {
        1 => verify_native::<params::P1>(proof, &publics).map_or_else(|e| e as i32, |_| 0),
        2 => verify_native::<params::P2>(proof, &publics).map_or_else(|e| e as i32, |_| 0),
        3 => verify_native::<params::P3>(proof, &publics).map_or_else(|e| e as i32, |_| 0),
        _ => BAD_PARAMS,
    }
}
/// Poseidon2 compression: 64 bytes at the start of IN, the answer in their place. 0 on success.
#[unsafe(no_mangle)]
pub extern "C" fn hash_pair() -> i32 {
    // SAFETY: see output().
    let b = unsafe { &mut *(&raw mut IN) };
    let (Some(l), Some(r)) = (digest(&b[..32]), digest(&b[32..64])) else { return BAD_INPUT };
    b[..32].copy_from_slice(&zqash_core::note::to_bytes(&compress(&l, &r)));
    0
}

/// A ready input for measurements. Everyone knows the secrets in it.
#[cfg(feature = "bench")]
#[unsafe(no_mangle)]
pub extern "C" fn sample(set: u32) {
    use zqash_core::note::to_bytes;
    use zqash_prover::testkit::{sample_witness, statement};
    let (w, root, total) = sample_witness(1);
    let p = statement(&w, &root, w.asset, total, &[1; 32]);
    let mut o = vec![];
    o.extend_from_slice(&set.to_le_bytes());
    p.iter().for_each(|x| o.extend_from_slice(&x.to_le_bytes()));
    o.extend_from_slice(&w.asset.to_le_bytes());
    for i in &w.inputs {
        o.extend_from_slice(&to_bytes(&i.sk));
        o.extend_from_slice(&to_bytes(&i.rho));
        o.extend_from_slice(&i.amount.to_le_bytes());
        o.extend_from_slice(&(i.index as u64).to_le_bytes());
        i.path.iter().for_each(|d| o.extend_from_slice(&to_bytes(d)));
    }
    for i in &w.outputs {
        o.extend_from_slice(&to_bytes(&i.partial));
        o.extend_from_slice(&i.amount.to_le_bytes());
    }
    // SAFETY: see output(). JS fills the leading 32 bytes (seed).
    unsafe { (&mut *(&raw mut IN))[32..].copy_from_slice(&o) };
}
