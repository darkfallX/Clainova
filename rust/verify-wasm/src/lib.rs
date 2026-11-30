//! ML-DSA-87 verification compiled to WebAssembly, so a browser can check a
//! Clainova receipt with code that shares nothing with the JavaScript library
//! that made it (@qorechain/pqc, built on noble-post-quantum).
//!
//! No wasm-bindgen: the module exports three plain functions and its memory.
//!   alloc(len) -> ptr            reserve `len` bytes for the caller to fill
//!   dealloc(ptr, len)            give them back
//!   verify(pk, pk_len, msg, msg_len, sig, sig_len) -> 1 valid, 0 not valid
//! `web/wasm-verify.js` is the loader that copies bytes in and calls `verify`.

use ml_dsa::{EncodedVerifyingKey, MlDsa87, Signature, VerifyingKey};

/// FIPS 204 sizes for ML-DSA-87.
pub const PUBLIC_KEY_BYTES: usize = 2592;
pub const SIGNATURE_BYTES: usize = 4627;

/// Verify `signature` over `message` under `public_key`, with the empty context
/// string, exactly like `mldsa87.verify(publicKey, message, signature)` in
/// @qorechain/pqc. Any malformed input is simply "not valid".
pub fn verify_bytes(public_key: &[u8], message: &[u8], signature: &[u8]) -> bool {
    if public_key.len() != PUBLIC_KEY_BYTES || signature.len() != SIGNATURE_BYTES {
        return false;
    }
    let Ok(encoded) = EncodedVerifyingKey::<MlDsa87>::try_from(public_key) else {
        return false;
    };
    let key = VerifyingKey::<MlDsa87>::decode(&encoded);
    // Decoding rejects signatures whose hint is malformed, as FIPS 204 requires.
    let Ok(signature) = Signature::<MlDsa87>::try_from(signature) else {
        return false;
    };
    key.verify_with_context(message, &[], &signature)
}

/// Reserve `len` bytes inside wasm memory and hand the pointer to JavaScript.
#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len);
    let pointer = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    pointer
}

/// Free memory from `alloc`. `len` must be the same length that was reserved.
///
/// # Safety
/// `pointer` must come from `alloc(len)` and not have been freed already.
#[no_mangle]
pub unsafe extern "C" fn dealloc(pointer: *mut u8, len: usize) {
    if !pointer.is_null() {
        drop(Vec::from_raw_parts(pointer, 0, len));
    }
}

/// Turn a (pointer, length) pair from JavaScript into a slice.
///
/// # Safety
/// The caller must have written `len` bytes at `pointer` (from `alloc`).
unsafe fn bytes<'a>(pointer: *const u8, len: usize) -> &'a [u8] {
    if len == 0 || pointer.is_null() {
        &[]
    } else {
        std::slice::from_raw_parts(pointer, len)
    }
}

/// The exported check. Returns 1 when the signature is valid, otherwise 0.
///
/// # Safety
/// Each pointer must point at its length of initialised bytes inside wasm memory.
#[no_mangle]
pub unsafe extern "C" fn verify(
    public_key: *const u8,
    public_key_len: usize,
    message: *const u8,
    message_len: usize,
    signature: *const u8,
    signature_len: usize,
) -> u32 {
    let ok = verify_bytes(
        bytes(public_key, public_key_len),
        bytes(message, message_len),
        bytes(signature, signature_len),
    );
    u32::from(ok)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ml_dsa::{Keypair, Seed, SigningKey};

    fn pair(seed_byte: u8) -> (Vec<u8>, SigningKey<MlDsa87>) {
        let key = SigningKey::<MlDsa87>::from_seed(&Seed::from([seed_byte; 32]));
        (key.verifying_key().encode().to_vec(), key)
    }

    fn sign(key: &SigningKey<MlDsa87>, message: &[u8]) -> Vec<u8> {
        key.expanded_key().sign_deterministic(message, &[]).unwrap().encode().to_vec()
    }

    #[test]
    fn accepts_a_valid_signature() {
        let (public_key, key) = pair(7);
        let signature = sign(&key, b"Clainova receipt");
        assert!(verify_bytes(&public_key, b"Clainova receipt", &signature));
    }

    #[test]
    fn refuses_a_flipped_bit_another_key_or_message() {
        let (public_key, key) = pair(7);
        let (other_key, _) = pair(8);
        let signature = sign(&key, b"Clainova receipt");
        let mut flipped = signature.clone();
        flipped[100] ^= 1;
        assert!(!verify_bytes(&public_key, b"Clainova receipt", &flipped));
        assert!(!verify_bytes(&other_key, b"Clainova receipt", &signature));
        assert!(!verify_bytes(&public_key, b"Clainova receipT", &signature));
    }

    #[test]
    fn refuses_wrong_lengths() {
        let (public_key, key) = pair(7);
        let signature = sign(&key, b"x");
        assert!(!verify_bytes(&public_key[1..], b"x", &signature));
        assert!(!verify_bytes(&public_key, b"x", &signature[1..]));
        assert!(!verify_bytes(&[], b"x", &[]));
    }

    #[test]
    fn exported_function_matches() {
        let (public_key, key) = pair(9);
        let signature = sign(&key, b"");
        let ok = unsafe {
            verify(public_key.as_ptr(), public_key.len(), std::ptr::null(), 0, signature.as_ptr(), signature.len())
        };
        assert_eq!(ok, 1);
    }
}
