//! KoalaBear (p = 2^31 - 2^24 + 1) and the degree 5 extension (X^5 + X^2 - 1).
//! Numbers are kept in canonical form: in sBPF one `%` operation costs 1 CU.
pub const P: u64 = 0x7f00_0001;
/// R = 2^32 mod p (on the wire Plonky3 sends elements in Montgomery form).
pub const R: u64 = (1u64 << 32) % P;
pub const R_INV: u64 = pow(R, P - 2);
pub const GEN: u64 = 3;

#[inline(always)]
pub const fn mul(a: u64, b: u64) -> u64 {
    a * b % P
}
pub const fn pow(mut a: u64, mut e: u64) -> u64 {
    let mut r = 1;
    while e > 0 {
        if e & 1 == 1 {
            r = r * a % P;
        }
        a = a * a % P;
        e >>= 1;
    }
    r
}
pub const fn inv(a: u64) -> u64 {
    pow(a, P - 2)
}

/// W[k]: generator of the subgroup of order 2^k (the value for 2^24 is the one in Plonky3, checked by a test).
pub const W: [u64; 25] = two_adic();
pub const W_INV: [u64; 25] = two_adic_inv();
const fn two_adic() -> [u64; 25] {
    let mut t = [1u64; 25];
    t[24] = 0x6ac4_9f88;
    let mut k = 24;
    while k > 0 {
        t[k - 1] = t[k] * t[k] % P;
        k -= 1;
    }
    t
}
const fn two_adic_inv() -> [u64; 25] {
    let mut t = [1u64; 25];
    let mut k = 0;
    while k < 25 {
        t[k] = inv(W[k]);
        k += 1;
    }
    t
}

pub trait Ext: Copy + PartialEq + Default {
    const D: usize;
    fn zero() -> Self;
    fn one() -> Self;
    fn limbs(&self) -> &[u32];
    fn limbs_mut(&mut self) -> &mut [u32];
    fn add(&self, o: &Self) -> Self;
    fn sub(&self, o: &Self) -> Self;
    fn mul(&self, o: &Self) -> Self;
    /// self * a + b
    fn mul_add(&self, a: &Self, b: &Self) -> Self;
    fn scale(&self, k: u64) -> Self;
    /// sum(pow[i] * words[i]). Words must be < p, otherwise None.
    fn dot(pow: &[Self], words: &[u32]) -> Option<Self>;
    /// c[0] + x c[1] + ...
    fn horner_base(c: &[Self], x: u64) -> Self;
    #[inline(always)]
    fn from_limbs(l: &[u32]) -> Self {
        let mut r = Self::zero();
        r.limbs_mut().copy_from_slice(&l[..Self::D]);
        r
    }
    #[inline(always)]
    fn sub_base(&self, k: u64) -> Self {
        let mut r = *self;
        let l = r.limbs_mut();
        l[0] = ((l[0] as u64 + P - k) % P) as u32;
        r
    }
    fn is_zero(&self) -> bool {
        self.limbs().iter().all(|&x| x == 0)
    }
    fn pow2k(&self, k: usize) -> Self {
        let mut r = *self;
        for _ in 0..k {
            r = r.mul(&r);
        }
        r
    }
    /// Solves a * y = 1 by Gaussian elimination (called once per proof).
    #[inline(never)]
    fn inverse(&self) -> Self {
        let d = Self::D;
        let mut m = [[0u64; 9]; 8];
        let mut col = *self;
        let mut x = Self::zero();
        x.limbs_mut()[1] = 1;
        for j in 0..d {
            for i in 0..d {
                m[i][j] = col.limbs()[i] as u64;
            }
            col = col.mul(&x);
        }
        m[0][d] = 1;
        for c in 0..d {
            let mut p = c;
            while p < d && m[p][c] == 0 {
                p += 1;
            }
            if p == d {
                return Self::zero();
            }
            m.swap(p, c);
            let iv = inv(m[c][c]);
            for k in c..=d {
                m[c][k] = mul(m[c][k], iv);
            }
            let row = m[c];
            for r in 0..d {
                if r != c && m[r][c] != 0 {
                    let f = P - m[r][c];
                    for k in c..=d {
                        m[r][k] = (m[r][k] + f * row[k]) % P;
                    }
                }
            }
        }
        let mut out = Self::zero();
        for i in 0..d {
            out.limbs_mut()[i] = m[i][d] as u32;
        }
        out
    }
}

macro_rules! ext_common {
    ($t:ident, $d:expr) => {
        #[derive(Clone, Copy, PartialEq, Debug, Default)]
        #[repr(transparent)]
        pub struct $t(pub [u32; $d]);
        impl Ext for $t {
            const D: usize = $d;
            #[inline(always)]
            fn zero() -> Self {
                Self([0; $d])
            }
            #[inline(always)]
            fn one() -> Self {
                let mut r = [0; $d];
                r[0] = 1;
                Self(r)
            }
            #[inline(always)]
            fn limbs(&self) -> &[u32] {
                &self.0
            }
            #[inline(always)]
            fn limbs_mut(&mut self) -> &mut [u32] {
                &mut self.0
            }
            #[inline(never)]
            fn add(&self, o: &Self) -> Self {
                Self(core::array::from_fn(|i| ((self.0[i] as u64 + o.0[i] as u64) % P) as u32))
            }
            #[inline(never)]
            fn sub(&self, o: &Self) -> Self {
                Self(core::array::from_fn(|i| ((self.0[i] as u64 + P - o.0[i] as u64) % P) as u32))
            }
            #[inline(always)]
            fn scale(&self, k: u64) -> Self {
                Self(core::array::from_fn(|i| (self.0[i] as u64 * k % P) as u32))
            }
            #[inline(never)]
            fn mul(&self, o: &Self) -> Self {
                self.mul_add_inline(o, &Self([0; $d]))
            }
            #[inline(never)]
            fn mul_add(&self, a: &Self, b: &Self) -> Self {
                self.mul_add_inline(a, b)
            }
            #[inline(never)]
            fn dot(pow: &[Self], words: &[u32]) -> Option<Self> {
                let n = words.len();
                if pow.len() < n {
                    return None;
                }
                let mut acc = [0u64; $d];
                let mut i = 0;
                // 4 p^2 + p < 2^64, so we reduce once per 4 terms.
                while i + 4 <= n {
                    // SAFETY: i + 4 <= n <= pow.len() and words.len().
                    let (w0, w1, w2, w3, q) = unsafe {
                        let w = words.as_ptr().add(i);
                        (*w as u64, *w.add(1) as u64, *w.add(2) as u64, *w.add(3) as u64, &*(pow.as_ptr().add(i) as *const [Self; 4]))
                    };
                    let m = P - 1;
                    if (m.wrapping_sub(w0) | m.wrapping_sub(w1) | m.wrapping_sub(w2) | m.wrapping_sub(w3)) >> 63 != 0 {
                        return None;
                    }
                    let mut k = 0;
                    while k < $d {
                        acc[k] = (acc[k] + q[0].0[k] as u64 * w0 + q[1].0[k] as u64 * w1 + q[2].0[k] as u64 * w2 + q[3].0[k] as u64 * w3) % P;
                        k += 1;
                    }
                    i += 4;
                }
                while i < n {
                    let w = words[i] as u64;
                    if w >= P {
                        return None;
                    }
                    let mut k = 0;
                    while k < $d {
                        acc[k] = (acc[k] + pow[i].0[k] as u64 * w) % P;
                        k += 1;
                    }
                    i += 1;
                }
                Some(Self(acc.map(|x| x as u32)))
            }
            #[inline(never)]
            fn horner_base(c: &[Self], x: u64) -> Self {
                let mut a = [0u64; $d];
                for e in c.iter().rev() {
                    let mut k = 0;
                    while k < $d {
                        a[k] = (a[k] * x + e.0[k] as u64) % P;
                        k += 1;
                    }
                }
                Self(a.map(|x| x as u32))
            }
        }
    };
}
ext_common!(E5, 5);
#[cfg(feature = "bench-sets")]
ext_common!(E8, 8);

impl E5 {
    #[inline(always)]
    fn mul_add_inline(&self, o: &Self, c: &Self) -> Self {
        let [a0, a1, a2, a3, a4] = self.0.map(|x| x as u64);
        let [b0, b1, b2, b3, b4] = o.0.map(|x| x as u64);
        // X^5 = 1 - X^2, X^6 = X - X^3, X^7 = X^2 - X^4, X^8 = X^3 + X^2 - 1
        let c5 = (a1 * b4 + a2 * b3 + a3 * b2 + a4 * b1) % P;
        let c6 = (a2 * b4 + a3 * b3 + a4 * b2) % P;
        let c7 = (a3 * b4 + a4 * b3) % P;
        let c8 = a4 * b4 % P;
        Self([
            ((a0 * b0 + c5 + P - c8 + c.0[0] as u64) % P) as u32,
            ((a0 * b1 + a1 * b0 + c6 + c.0[1] as u64) % P) as u32,
            ((a0 * b2 + a1 * b1 + a2 * b0 + c7 + c8 + P - c5 + c.0[2] as u64) % P) as u32,
            ((a0 * b3 + a1 * b2 + a2 * b1 + a3 * b0 + c8 + P - c6 + c.0[3] as u64) % P) as u32,
            (((a0 * b4 + a1 * b3 + a2 * b2 + a3 * b1) % P + a4 * b0 + P - c7 + c.0[4] as u64) % P) as u32,
        ])
    }
}

/// Degree 8 (X^8 - 3): only to measure the variant with a quantum margin.
#[cfg(feature = "bench-sets")]
impl E8 {
    #[inline(always)]
    fn mul_add_inline(&self, o: &Self, c: &Self) -> Self {
        let a = self.0.map(|x| x as u64);
        let b = o.0.map(|x| x as u64);
        // Products are up to p^2, 4 of them fit into one sum.
        let mut lo = [0u64; 8];
        let mut hi = [0u64; 8];
        let mut i = 0;
        while i < 8 {
            let mut j = 0;
            while j < 8 {
                let t = a[i] * b[j];
                if i + j < 8 {
                    lo[i + j] += t;
                } else {
                    hi[i + j - 8] += t;
                }
                j += 1;
            }
            if i % 2 == 1 {
                let mut k = 0;
                while k < 8 {
                    lo[k] %= P;
                    hi[k] %= P;
                    k += 1;
                }
            }
            i += 1;
        }
        Self(core::array::from_fn(|k| ((lo[k] + 3 * hi[k] + c.0[k] as u64) % P) as u32))
    }
}
