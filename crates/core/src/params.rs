//! Proof parameter sets. The set number is part of the context and of the Transact data:
//! a new set strengthens the proof and does not change the note format.
#[cfg(feature = "bench-sets")]
use crate::field::E8;
use crate::field::{Ext, E5};
use crate::generated as g;

/// Salt elements per leaf (`SALT_ELEMS` in Plonky3).
pub const SALT: usize = 4;
pub const LOG_N: usize = 10;

#[derive(Clone, Copy, Debug)]
pub struct Params {
    pub id: u8,
    /// Extension degree.
    pub ext: usize,
    pub log_blowup: usize,
    pub queries: usize,
    pub max_log_arity: usize,
    pub log_final: usize,
    pub pow_batch: usize,
    pub pow_commit: usize,
    pub pow_query: usize,
}
impl Params {
    /// log of the LDE height: trace, doubling for zero-knowledge, blowup.
    pub const fn log_h(&self) -> usize {
        LOG_N + 1 + self.log_blowup
    }
    /// Random codewords per matrix (Plonky3 minimum: the extension degree).
    pub const fn rnd(&self) -> usize {
        self.ext
    }
    pub const fn layers(&self) -> usize {
        (LOG_N + 1 - self.log_final).div_ceil(self.max_log_arity)
    }
    pub const fn arity(&self, l: usize) -> usize {
        let left = LOG_N + 1 - self.log_final - l * self.max_log_arity;
        if left < self.max_log_arity {
            left
        } else {
            self.max_log_arity
        }
    }
}
pub trait Set {
    type E: Ext;
    const C: Params;
    /// Constant transcript prefixes.
    const SEEDS: &'static [&'static [u8]; 3];
}
const fn c(id: u8, ext: usize, log_blowup: usize, queries: usize, log_final: usize, pow: [usize; 3]) -> Params {
    Params { id, ext, log_blowup, queries, max_log_arity: 3, log_final, pow_batch: pow[0], pow_commit: pow[1], pow_query: pow[2] }
}

macro_rules! sets {
    ($($(#[$m:meta])* $name:ident, $e:ty, $seeds:ident, $c:expr;)*) => {
        $($(#[$m])* pub struct $name;
        $(#[$m])* impl Set for $name {
            type E = $e;
            const C: Params = $c;
            const SEEDS: &'static [&'static [u8]; 3] = &g::$seeds;
        })*
        /// All sets of this build: name, parameters, name of the prefix constant.
        pub const ALL: &[(&str, Params, &str)] = &[$($(#[$m])* (stringify!($name), $c, stringify!($seeds)),)*];
    };
}
sets! {
    // Desktop.
    P1, E5, SEEDS_P1, c(1, 5, 6, 28, 5, [0, 0, 20]);
    // Phone: half the memory and time, the proof is 10% larger.
    P2, E5, SEEDS_P2, c(2, 5, 5, 34, 5, [0, 0, 20]);
    // 110+ proven bits, for mainnet. The program accepts it only in the `set3` and `mainnet` builds.
    P3, E5, SEEDS_P3, c(3, 5, 6, 33, 5, [0, 0, 20]);
    #[cfg(feature = "bench-sets")]
    L4, E5, SEEDS_L4, c(101, 5, 4, 41, 5, [0, 0, 20]);
    #[cfg(feature = "bench-sets")]
    L5M110, E5, SEEDS_L5M110, c(104, 5, 5, 39, 5, [0, 0, 20]);
    #[cfg(feature = "bench-sets")]
    L4M110, E5, SEEDS_L4M110, c(105, 5, 4, 48, 5, [0, 0, 20]);
    #[cfg(feature = "bench-sets")]
    Q128, E8, SEEDS_Q128, c(106, 8, 6, 37, 5, [0, 0, 20]);
    #[cfg(feature = "bench-sets")]
    Q160, E8, SEEDS_Q160, c(107, 8, 6, 47, 5, [0, 0, 20]);
}
