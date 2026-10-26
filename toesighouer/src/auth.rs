//! API keys: 32 random bytes, sent as `Authorization: Bearer <hex>`. The store keeps only
//! their SHA-256, so a copy of the database holds no usable key.

use std::fmt::Write;

use axum::extract::{Request, State};
use axum::http::header::AUTHORIZATION;
use axum::middleware::Next;
use axum::response::Response;
use sha2::{Digest, Sha256};

use crate::api::AppState;
use crate::error::ApiError;
use crate::store::{KeyHash, Store};

/// A new key as 64 hex characters. Show it once and store only `hash_key` of it.
pub fn new_key() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)?;
    Ok(bytes.iter().fold(String::with_capacity(64), |mut hex, byte| {
        let _ = write!(hex, "{byte:02x}");
        hex
    }))
}

pub fn hash_key(key: &str) -> KeyHash {
    KeyHash(Sha256::digest(key.as_bytes()).into())
}

/// Middleware for the `/v1` routes: answers 401 unless the request carries a stored key.
pub async fn require_key<S: Store>(
    State(state): State<AppState<S>>,
    request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let key = request
        .headers()
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .ok_or(ApiError::Unauthorized)?;
    if !state.store.has_api_key(hash_key(key)).await? {
        return Err(ApiError::Unauthorized);
    }
    Ok(next.run(request).await)
}
