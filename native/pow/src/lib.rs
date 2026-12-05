//! The captcha's proof-of-work: find the smallest `nonce` for which SHA-256(challenge ‖ decimal(nonce)) starts with `difficulty` zero bits.
//! The same rule as `solvePow` in `src/lib/billing.ts` (the JS fallback). Pure: bytes in, a number out. No I/O, no clock.
//!
//! ABI (raw C, no glue): the host writes the challenge into the buffer `input()` points to (at most `INPUT_MAX` bytes), then calls `solve`.

use sha2::{Digest, Sha256};

pub const INPUT_MAX: usize = 512;
static mut INPUT: [u8; INPUT_MAX] = [0; INPUT_MAX];

/// where the host writes the challenge
#[no_mangle]
pub extern "C" fn pow_input() -> *mut u8 {
    core::ptr::addr_of_mut!(INPUT) as *mut u8
}

#[no_mangle]
pub extern "C" fn pow_input_max() -> usize {
    INPUT_MAX
}

/// leading zero bits of a digest
fn leading_zero_bits(h: &[u8]) -> u32 {
    let mut c = 0;
    for b in h {
        if *b == 0 {
            c += 8;
        } else {
            c += b.leading_zeros();
            break;
        }
    }
    c
}

/// The nonce, or `-1` when none was found in `max_tries` tries (or the challenge does not fit). `difficulty` is capped at 256.
pub fn solve_bytes(challenge: &[u8], difficulty: u32, max_tries: u64) -> i64 {
    let difficulty = difficulty.min(256);
    let mut base = Sha256::new();
    base.update(challenge);
    let mut digits = [0u8; 20];
    let mut n: u64 = 0;
    while n < max_tries {
        let mut i = 20;
        let mut x = n;
        if x == 0 {
            i -= 1;
            digits[i] = b'0';
        } else {
            while x > 0 {
                i -= 1;
                digits[i] = b'0' + (x % 10) as u8;
                x /= 10;
            }
        }
        let mut h = base.clone();
        h.update(&digits[i..]);
        if leading_zero_bits(&h.finalize()) >= difficulty {
            return n as i64;
        }
        n += 1;
    }
    -1
}

/// `len` bytes of challenge are in the input buffer; `max_tries` bounds the work (the host decides how long it may take)
#[no_mangle]
pub extern "C" fn pow_solve(len: usize, difficulty: u32, max_tries: u64) -> i64 {
    if len > INPUT_MAX {
        return -1;
    }
    let ch = unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(INPUT) as *const u8, len) };
    solve_bytes(ch, difficulty, max_tries)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bits(challenge: &str, nonce: i64) -> u32 {
        let mut h = Sha256::new();
        h.update(challenge.as_bytes());
        h.update(nonce.to_string().as_bytes());
        leading_zero_bits(&h.finalize())
    }

    #[test]
    fn the_nonce_gives_enough_zero_bits_and_no_smaller_one_does() {
        for d in [1u32, 4, 8, 12, 16] {
            let ch = format!("challenge-{d}-abc");
            let n = solve_bytes(ch.as_bytes(), d, 10_000_000);
            assert!(n >= 0);
            assert!(bits(&ch, n) >= d);
            for m in 0..n {
                assert!(bits(&ch, m) < d, "nonce {m} < {n} would do for difficulty {d}");
            }
        }
    }

    #[test]
    fn difficulty_zero_is_nonce_zero() {
        assert_eq!(solve_bytes(b"x", 0, 10), 0);
    }

    #[test]
    fn it_gives_up_after_max_tries_and_refuses_a_long_challenge() {
        assert_eq!(solve_bytes(b"x", 64, 100), -1);
        assert_eq!(pow_solve(INPUT_MAX + 1, 1, 10), -1);
    }
}
