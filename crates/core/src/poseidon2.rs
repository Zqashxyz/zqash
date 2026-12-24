//! Poseidon2, KoalaBear, width 16, S-box x^3, 8 full and 20 partial rounds (Plonky3 constants).
use crate::field::{Ext, P};
use crate::generated::{DIAG, RC_EXT, RC_INT};

/// External linear layer over u64 without intermediate reductions: input < 2^33, output < 2^40.
#[inline(always)]
pub fn external_raw(s: &mut [u64; 16]) {
    let mut c = 0;
    while c < 16 {
        let (a, b, d, e) = (s[c], s[c + 1], s[c + 2], s[c + 3]);
        let t0 = a + b;
        let t1 = d + e;
        let t2 = t0 + t1;
        let t3 = t2 + b;
        let t4 = t2 + e;
        s[c + 3] = t4 + 2 * a;
        s[c + 1] = t3 + 2 * d;
        s[c] = t3 + t0;
        s[c + 2] = t4 + t1;
        c += 4;
    }
    let mut k = 0;
    while k < 4 {
        let t = s[k] + s[k + 4] + s[k + 8] + s[k + 12];
        s[k] += t;
        s[k + 4] += t;
        s[k + 8] += t;
        s[k + 12] += t;
        k += 1;
    }
}

#[inline(always)]
fn cube(x: u64) -> u64 {
    x * x % P * x % P
}

#[inline(never)]
pub fn permute(s: &mut [u64; 16]) {
    external_raw(s);
    for r in 0..4 {
        full(s, &RC_EXT[r]);
    }
    let mut i = 0;
    while i < 16 {
        s[i] %= P;
        i += 1;
    }
    for rc in RC_INT.iter() {
        let x = cube((s[0] + *rc as u64) % P);
        // The other elements stay < p; the sum of 16 terms is < 2^35.
        let mut sum = x;
        let mut i = 1;
        while i < 16 {
            sum += s[i];
            i += 1;
        }
        s[0] = (sum + x * DIAG[0] as u64) % P;
        let mut i = 1;
        while i < 16 {
            s[i] = (sum + s[i] * DIAG[i] as u64) % P;
            i += 1;
        }
    }
    for r in 4..8 {
        full(s, &RC_EXT[r]);
    }
    let mut i = 0;
    while i < 16 {
        s[i] %= P;
        i += 1;
    }
}
#[inline(always)]
fn full(s: &mut [u64; 16], rc: &[u32; 16]) {
    let mut i = 0;
    while i < 16 {
        s[i] = cube((s[i] + rc[i] as u64) % P);
        i += 1;
    }
    external_raw(s);
}

/// Compression of 16 into 8 with the input added (compression mode from the Poseidon2 paper).
pub fn compress(l: &[u32; 8], r: &[u32; 8]) -> [u32; 8] {
    let mut s = [0u64; 16];
    for i in 0..8 {
        s[i] = l[i] as u64;
        s[8 + i] = r[i] as u64;
    }
    permute(&mut s);
    core::array::from_fn(|i| ((s[i] + l[i] as u64) % P) as u32)
}

/// External layer over extension elements (component-wise).
#[inline(never)]
pub fn external_ext<E: Ext>(v: &mut [E; 16]) {
    for k in 0..E::D {
        let mut s: [u64; 16] = core::array::from_fn(|i| v[i].limbs()[k] as u64);
        external_raw(&mut s);
        for i in 0..16 {
            v[i].limbs_mut()[k] = (s[i] % P) as u32;
        }
    }
}
/// Internal layer over extension elements.
#[inline(never)]
pub fn internal_ext<E: Ext>(v: &mut [E; 16]) {
    for k in 0..E::D {
        let mut sum = 0u64;
        for e in v.iter() {
            sum += e.limbs()[k] as u64;
        }
        for i in 0..16 {
            let l = &mut v[i].limbs_mut()[k];
            *l = ((sum + *l as u64 * DIAG[i] as u64) % P) as u32;
        }
    }
}
