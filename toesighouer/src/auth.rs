//! Deploy tokens: 32 random bytes, sent as `Authorization: Bearer <hex>`. The store keeps
//! only their SHA-256, so a copy of the database holds no usable token.

use std::fmt::Write;

use sha2::{Digest, Sha256};

use crate::store::{AppName, TokenHash};

/// A new token as 64 hex characters. Show it once and store only `hash_token` of it.
pub fn new_token() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)?;
    Ok(hex(&bytes))
}

pub fn hash_token(token: &str) -> TokenHash {
    TokenHash(Sha256::digest(token.as_bytes()).into())
}

/// The hash as 64 hex characters, the form `store add` reads on stdin.
pub fn hash_hex(hash: TokenHash) -> String {
    hex(&hash.0)
}

/// A token hash from the 64 hex characters `hash_hex` writes.
pub fn parse_hash(text: &str) -> Result<TokenHash, String> {
    if text.len() != 64 {
        return Err(format!("a token hash is 64 hex characters, not {}", text.len()));
    }
    let mut bytes = [0u8; 32];
    let (pairs, _) = text.as_bytes().as_chunks::<2>();
    for (index, pair) in pairs.iter().enumerate() {
        let pair = std::str::from_utf8(pair).map_err(|_| "a token hash is hex".to_owned())?;
        bytes[index] = u8::from_str_radix(pair, 16).map_err(|_| format!("{pair:?} is not a hex pair"))?;
    }
    Ok(TokenHash(bytes))
}

/// `bytes` as lowercase hex.
pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut out, byte| {
            let _ = write!(out, "{byte:02x}");
            out
        })
}

/// The app whose stored hash matches `token`. Every entry is compared, with no early return,
/// so the time taken says nothing about which app, if any, the token belongs to.
pub fn find_app(hashes: &[(AppName, TokenHash)], token: &str) -> Option<AppName> {
    let wanted = hash_token(token);
    let mut found: Option<&AppName> = None;
    for (name, stored) in hashes {
        if same_hash(&stored.0, &wanted.0) && found.is_none() {
            found = Some(name);
        }
    }
    found.cloned()
}

/// Equality of two hashes that always reads all 32 bytes.
fn same_hash(left: &[u8; 32], right: &[u8; 32]) -> bool {
    let mut difference = 0u8;
    for (a, b) in left.iter().zip(right.iter()) {
        difference |= a ^ b;
    }
    difference == 0
}
