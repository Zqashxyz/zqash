//! Verification of the whole proof from one buffer.
//!
//! Format (u32 LE words, field elements in Montgomery form, the way Plonky3 hashes them):
//!   roots: trace, quotient, random
//!   values at z: random | trace(z) | trace(gz) | 8 quotient chunks (rnd masks after each group)
//!   [pow_batch] ; per FRI layer: root [pow_commit] ; final poly ; [pow_query]
//!   leaves of the three trees for every unique query, then siblings of the three trees
//!   per FRI layer: rows (without the value itself) with salt, then siblings
//! The proof contains no lengths at all, extra or missing words are rejected.
use crate::air::{self, folded, quotient, CHUNKS, ROW_POINTS, WIDTH};
use crate::field::{mul, Ext, GEN, P, R, R_INV, W, W_INV};
use crate::merkle;
use crate::params::{Set, LOG_N, SALT};
use crate::transcript::Transcript;
use crate::Host;
use alloc::vec;
use alloc::vec::Vec;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Error {
    Length = 1,
    NonCanonical = 2,
    Pow = 3,
    ZetaInDomain = 4,
    Constraints = 5,
    MerkleRandom = 6,
    MerkleTrace = 7,
    MerkleQuotient = 8,
    MerkleFri = 9,
    FriRow = 10,
    FinalPoly = 11,
    ZeroDenominator = 12,
}

/// CU by part.
#[derive(Default, Clone, Copy, Debug)]
pub struct Profile {
    pub transcript: u64,
    pub constraints: u64,
    pub deep: u64,
    pub leaves: u64,
    pub merkle: u64,
    pub fri: u64,
}

struct Reader<'a> {
    w: &'a [u32],
}
impl<'a> Reader<'a> {
    #[inline(always)]
    fn take(&mut self, n: usize) -> Result<&'a [u32], Error> {
        if n > self.w.len() {
            return Err(Error::Length);
        }
        let (a, b) = self.w.split_at(n);
        self.w = b;
        Ok(a)
    }
    fn siblings<H: Host>(&mut self, idx: &mut [u32], dig: &mut [[u8; 32]], depth: usize) -> Option<[u8; 32]> {
        let mut s = bytes(self.w);
        let r = merkle::root::<H>(idx, dig, depth, &mut s);
        self.w = &self.w[self.w.len() - s.len() / 4..];
        r
    }
}
#[inline(always)]
pub fn bytes(w: &[u32]) -> &[u8] {
    // SAFETY: u32 is read as bytes, the order is little-endian on SBF and on x86/wasm.
    unsafe { core::slice::from_raw_parts(w.as_ptr() as *const u8, w.len() * 4) }
}
#[inline(always)]
fn exts<E: Ext>(w: &[u32]) -> &[E] {
    // SAFETY: E is repr(transparent) over [u32; D].
    unsafe { core::slice::from_raw_parts(w.as_ptr() as *const E, w.len() / E::D) }
}
fn canonical(w: &[u32]) -> Result<(), Error> {
    let mut bad = 0u64;
    for &x in w {
        bad |= (P - 1).wrapping_sub(x as u64);
    }
    if bad >> 63 != 0 {
        Err(Error::NonCanonical)
    } else {
        Ok(())
    }
}
/// product of t[i + 1] over the set bits i of the index: w_L^rev_L(idx).
#[inline(always)]
fn root_pow(t: &[u64; 25], mut bits: u32, mut at: usize) -> u64 {
    let mut r = 1;
    while bits != 0 {
        if bits & 1 == 1 {
            r = r * t[at + 1] % P;
        }
        bits >>= 1;
        at += 1;
    }
    r
}

/// Inverse powers for pairs inside an FRI row: TW[m] = prod over bits i of m of w_{i+2}^-1.
const TW: [u64; 16] = {
    let mut t = [1u64; 16];
    let mut m = 0;
    while m < 16 {
        let mut i = 0;
        while i < 4 {
            if (m >> i) & 1 == 1 {
                t[m] = t[m] * W_INV[i + 2] % P;
            }
            i += 1;
        }
        m += 1;
    }
    t
};

/// Folds a row of arity 2^la at point beta. `s_inv` is the inverse of the coset start.
#[inline(never)]
fn fold_row<E: Ext>(row: &mut [E], la: usize, betas: &[E; 4], s_inv: u64) -> E {
    let mut s = s_inv;
    let mut half = 1u64;
    for k in 0..la {
        let b = betas[k].scale(s);
        let pairs = 1usize << (la - k - 1);
        for m in 0..pairs {
            let (lo, hi) = (row[2 * m], row[2 * m + 1]);
            let mut d = lo.sub(&hi);
            if m > 0 {
                d = d.scale(TW[m]);
            }
            row[m] = d.mul_add(&b, &lo.add(&hi));
        }
        s = s * s % P;
        half = half * ((P + 1) / 2) % P;
    }
    row[0].scale(half)
}

#[inline(never)]
pub fn verify<T: Set, H: Host>(proof: &[u32], publics: &[u32; air::NUM_PUBLIC], prof: &mut Profile) -> Result<(), Error> {
    let c = T::C;
    let d = <T::E as Ext>::D;
    let rnd = c.rnd();
    let (sw, tw) = (d + rnd, WIDTH + rnd); // opening width: chunk / trace
    let log_h = c.log_h();
    let layers = c.layers();
    let mut rd = Reader { w: proof };
    let t0 = H::cu();

    // ---- The whole transcript
    let seeds = T::SEEDS;
    let mut ts = Transcript::<H>::new();
    let roots = rd.take(24)?;
    ts.observe(seeds[0]);
    ts.observe(bytes(&roots[..8]));
    let mut pm = [0u32; air::NUM_PUBLIC];
    for (a, &b) in pm.iter_mut().zip(publics) {
        if b as u64 >= P {
            return Err(Error::NonCanonical);
        }
        *a = mul(b as u64, R) as u32;
    }
    ts.observe(bytes(&pm));
    let alpha: T::E = ts.ext();
    ts.observe(bytes(&roots[8..24]));
    let z: T::E = ts.ext();

    let n_ood = sw + 2 * tw + CHUNKS * sw;
    let ood_w = rd.take(n_ood * d)?;
    canonical(ood_w)?;
    ts.observe(seeds[1]);
    ts.observe(bytes(ood_w));
    if c.pow_batch > 0 {
        let w = rd.take(1)?;
        canonical(w)?;
        if !ts.check_pow(c.pow_batch, bytes(w)) {
            return Err(Error::Pow);
        }
    }
    let a_pcs: T::E = ts.ext();
    ts.observe(seeds[2]);
    let mut fri_roots: Vec<&[u32]> = Vec::with_capacity(layers);
    let mut betas: Vec<[T::E; 4]> = Vec::with_capacity(layers);
    for _ in 0..layers {
        let r = rd.take(8)?;
        ts.observe(bytes(r));
        if c.pow_commit > 0 {
            let w = rd.take(1)?;
            canonical(w)?;
            if !ts.check_pow(c.pow_commit, bytes(w)) {
                return Err(Error::Pow);
            }
        }
        let b: T::E = ts.ext();
        let b2 = b.mul(&b);
        let b4 = b2.mul(&b2);
        fri_roots.push(r);
        betas.push([b, b2, b4, b4.mul(&b4)]);
    }
    let fin_w = rd.take(d << c.log_final)?;
    canonical(fin_w)?;
    ts.observe(bytes(fin_w));
    if c.pow_query > 0 {
        let w = rd.take(1)?;
        canonical(w)?;
        if !ts.check_pow(c.pow_query, bytes(w)) {
            return Err(Error::Pow);
        }
    }
    let mut idx: Vec<u32> = Vec::with_capacity(c.queries);
    for _ in 0..c.queries {
        // Insertion sort that drops repeats.
        let v = ts.bits(log_h);
        let mut j = idx.len();
        while j > 0 && idx[j - 1] > v {
            j -= 1;
        }
        if j == 0 || idx[j - 1] != v {
            idx.insert(j, v);
        }
    }
    let nq = idx.len();
    let t1 = H::cu();
    prof.transcript = t0 - t1;

    // ---- All inversions in one batch
    let zn = z.pow2k(LOG_N);
    let zg = z.scale(W[LOG_N]);
    const HEAD: usize = 1 + ROW_POINTS.len();
    let mut den: Vec<T::E> = Vec::with_capacity(HEAD + nq);
    den.push(zn.sub_base(1));
    for &p in &ROW_POINTS {
        den.push(z.sub_base(p));
    }
    let mut xs: Vec<u64> = Vec::with_capacity(nq);
    for &i in &idx {
        let x = GEN * root_pow(&W, i, 0) % P;
        xs.push(x);
        den.push(z.sub_base(x).mul(&zg.sub_base(x)));
    }
    batch_inverse(&mut den)?;
    let t2 = H::cu();
    prof.deep += t1 - t2;

    // ---- Constraints at point z
    let ood: &[T::E] = exts(ood_w);
    {
        let canon = |s: &[T::E]| -> Vec<T::E> { s.iter().map(|v| v.scale(R_INV)).collect() };
        let cur = canon(&ood[sw..sw + WIDTH]);
        let nxt = canon(&ood[sw + tw..sw + tw + WIDTH]);
        let f = folded(&cur, &nxt, publics, &z, &zn, &alpha, &den[1..HEAD]);
        let q = quotient(&ood[sw + 2 * tw..], sw, &zn).scale(R_INV);
        if f.mul(&den[0]) != q {
            return Err(Error::Constraints);
        }
    }
    let t3 = H::cu();
    prof.constraints = t2 - t3;

    // ---- Opening sums: powers of alpha and folds of the values at z (everything multiplied by R)
    let np = sw + if tw > CHUNKS * sw { tw } else { CHUNKS * sw };
    let mut pw: Vec<T::E> = Vec::with_capacity(np);
    let mut p = T::E::one();
    for _ in 0..np {
        pw.push(p);
        p = p.mul(&a_pcs);
    }
    let a_tw = pw[tw];
    let a_2tw = a_tw.mul(&a_tw);
    let horner = |s: &[T::E]| {
        let mut a = T::E::zero();
        for v in s.iter().rev() {
            a = a.mul_add(&a_pcs, v);
        }
        a
    };
    let sum_q = horner(&ood[sw + 2 * tw..]).mul(&pw[sw]);
    let sum_z = horner(&ood[..sw + tw]).add(&sum_q.mul(&a_2tw));
    let sum_n = horner(&ood[sw + tw..sw + 2 * tw]).mul(&pw[sw]).mul(&a_tw);
    let t4 = H::cu();
    prof.deep += t3 - t4;

    // ---- Leaves of the three trees
    let (l_r, l_t, l_q) = (sw + SALT, tw + SALT, CHUNKS * (sw + SALT));
    let mut dig: [Vec<[u8; 32]>; 3] = core::array::from_fn(|_| vec![[0u8; 32]; nq]);
    let mut val: Vec<T::E> = Vec::with_capacity(nq);
    let nc = Error::NonCanonical;
    for q in 0..nq {
        let r = rd.take(l_r)?;
        let t = rd.take(l_t)?;
        let k = rd.take(l_q)?;
        H::sha256(&[bytes(r)], &mut dig[0][q]);
        H::sha256(&[bytes(t)], &mut dig[1][q]);
        H::sha256(&[bytes(k)], &mut dig[2][q]);
        canonical(&r[sw..])?;
        canonical(&t[tw..])?;
        let x_r = T::E::dot(&pw, &r[..sw]).ok_or(nc)?;
        let x_t = T::E::dot(&pw[sw..], &t[..tw]).ok_or(nc)?;
        let mut x_q = T::E::zero();
        for i in 0..CHUNKS {
            let row = &k[i * (sw + SALT)..(i + 1) * (sw + SALT)];
            canonical(&row[sw..])?;
            x_q = x_q.add(&T::E::dot(&pw[sw + i * sw..], &row[..sw]).ok_or(nc)?);
        }
        let d1 = z.sub_base(xs[q]);
        let d2 = zg.sub_base(xs[q]);
        let at_z = sum_z.sub(&x_r).sub(&x_t).sub(&x_q.mul(&a_2tw));
        let at_n = sum_n.sub(&x_t.mul(&a_tw));
        let num = at_z.mul(&d2).add(&at_n.mul(&d1));
        val.push(num.mul(&den[HEAD + q]));
    }
    let t5 = H::cu();
    prof.leaves = t4 - t5;

    // ---- Paths of the three trees
    let mut tmp: Vec<u32> = Vec::with_capacity(nq);
    for (t, (at, e)) in [(16, Error::MerkleRandom), (0, Error::MerkleTrace), (8, Error::MerkleQuotient)].into_iter().enumerate() {
        tmp.clear();
        tmp.extend_from_slice(&idx);
        let root = rd.siblings::<H>(&mut tmp, &mut dig[t], log_h).ok_or(e)?;
        if root != bytes(&roots[at..at + 8]) {
            return Err(e);
        }
    }
    let t6 = H::cu();
    prof.merkle = t5 - t6;

    // ---- FRI layers
    let mut depth = log_h;
    let mut shift = 0;
    let dig = &mut dig[0];
    for l in 0..layers {
        let ta = H::cu();
        let la = c.arity(l);
        let ar = 1usize << la;
        depth -= la;
        let mut row = [T::E::zero(); 16];
        tmp.clear();
        let mut q = 0;
        let mut out = 0;
        while q < idx.len() {
            // All queries that hit the same row come one after another.
            let parent = idx[q] >> la;
            let pos = (idx[q] & (ar as u32 - 1)) as usize;
            let w = rd.take((ar - 1) * d + SALT)?;
            canonical(w)?;
            let sib: &[T::E] = exts(&w[..(ar - 1) * d]);
            row[..pos].copy_from_slice(&sib[..pos]);
            row[pos] = val[q];
            row[pos + 1..ar].copy_from_slice(&sib[pos..]);
            H::sha256(&[bytes(&w[..pos * d]), bytes(val[q].limbs()), bytes(&w[pos * d..])], &mut dig[out]);
            q += 1;
            while q < idx.len() && idx[q] >> la == parent {
                if row[(idx[q] & (ar as u32 - 1)) as usize] != val[q] {
                    return Err(Error::FriRow);
                }
                q += 1;
            }
            let s_inv = root_pow(&W_INV, parent, la);
            val[out] = fold_row(&mut row[..ar], la, &betas[l], s_inv);
            tmp.push(parent);
            out += 1;
        }
        idx.clear();
        idx.extend_from_slice(&tmp);
        shift += la;
        let tb = H::cu();
        prof.fri += ta - tb;
        let root = rd.siblings::<H>(&mut tmp, &mut dig[..out], depth).ok_or(Error::MerkleFri)?;
        if root != bytes(fri_roots[l]) {
            return Err(Error::MerkleFri);
        }
        prof.merkle += tb - H::cu();
    }
    let t7 = H::cu();
    let _ = shift;
    let fin: &[T::E] = exts(fin_w);
    for (q, &i) in idx.iter().enumerate() {
        if T::E::horner_base(fin, root_pow(&W, i, 0)) != val[q] {
            return Err(Error::FinalPoly);
        }
    }
    prof.fri += t7 - H::cu();
    if !rd.w.is_empty() {
        return Err(Error::Length);
    }
    Ok(())
}

/// Montgomery trick: one inversion for the whole list.
fn batch_inverse<E: Ext>(v: &mut [E]) -> Result<(), Error> {
    let mut pre: Vec<E> = Vec::with_capacity(v.len());
    let mut a = E::one();
    for x in v.iter() {
        pre.push(a);
        a = a.mul(x);
    }
    if a.is_zero() {
        return Err(Error::ZeroDenominator);
    }
    let mut i = a.inverse();
    for k in (0..v.len()).rev() {
        let t = i.mul(&pre[k]);
        i = i.mul(&v[k]);
        v[k] = t;
    }
    Ok(())
}
