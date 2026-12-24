//! One multiproof for all queries at once: sibling order as in Plonky3 (`pruning.rs`).
use crate::Host;

/// `idx` is sorted and has no repeats, `dig[i]` is the hash of leaf `idx[i]`. Returns the root.
/// `sib` is the stream of missing siblings, exactly as many as needed are taken from it.
#[inline(never)]
pub fn root<H: Host>(idx: &mut [u32], dig: &mut [[u8; 32]], depth: usize, sib: &mut &[u8]) -> Option<[u8; 32]> {
    let mut n = idx.len();
    if n == 0 || dig.len() < n {
        return None;
    }
    let mut out = [0u8; 32];
    for _ in 0..depth {
        let mut i = 0;
        let mut j = 0;
        while i < n {
            let u = idx[i];
            if u & 1 == 0 && i + 1 < n && idx[i + 1] == u + 1 {
                H::sha256(&[&dig[i], &dig[i + 1]], &mut out);
                i += 2;
            } else {
                if sib.len() < 32 {
                    return None;
                }
                let (s, rest) = sib.split_at(32);
                *sib = rest;
                if u & 1 == 0 {
                    H::sha256(&[&dig[i], s], &mut out);
                } else {
                    H::sha256(&[s, &dig[i]], &mut out);
                }
                i += 1;
            }
            dig[j] = out;
            idx[j] = u >> 1;
            j += 1;
        }
        n = j;
    }
    if n == 1 && idx[0] == 0 {
        Some(dig[0])
    } else {
        None
    }
}
