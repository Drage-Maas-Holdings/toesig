//! Deploy tokens: 32 random bytes, sent as `Authorization: Bearer <hex>`. The store keeps
//! only their SHA-256, so a copy of the database holds no usable token.

use std::fmt::Write;

use sha2::{Digest, Sha256};

use crate::store::TokenHash;

/// A new token as 64 hex characters. Show it once and store only `hash_token` of it.
pub fn new_token() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)?;
    Ok(bytes.iter().fold(String::with_capacity(64), |mut hex, byte| {
        let _ = write!(hex, "{byte:02x}");
        hex
    }))
}

pub fn hash_token(token: &str) -> TokenHash {
    TokenHash(Sha256::digest(token.as_bytes()).into())
}
