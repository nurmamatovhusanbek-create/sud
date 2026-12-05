use sha2::{Digest, Sha256};
static mut BUF: [u8; 256] = [0; 256];
#[no_mangle] pub extern "C" fn buf() -> *mut u8 { core::ptr::addr_of_mut!(BUF) as *mut u8 }
/// challenge in BUF[..len]; returns the nonce that gives `difficulty` leading zero bits, or -1 after `max` tries
#[no_mangle] pub extern "C" fn solve(len: usize, difficulty: u32, max: u64) -> i64 {
    let ch = unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(BUF) as *const u8, len) };
    let mut base = Sha256::new(); base.update(ch);
    let mut n: u64 = 0;
    let mut digits = [0u8; 20];
    while n < max {
        let mut x = n; let mut i = 20;
        if x == 0 { i -= 1; digits[i] = b'0'; } else { while x > 0 { i -= 1; digits[i] = b'0' + (x % 10) as u8; x /= 10; } }
        let mut h = base.clone(); h.update(&digits[i..]);
        let r = h.finalize();
        let mut c = 0u32; for b in r.iter() { if *b == 0 { c += 8 } else { c += b.leading_zeros(); break } }
        if c >= difficulty { return n as i64 }
        n += 1;
    }
    -1
}
