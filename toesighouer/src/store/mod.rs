//! Storage behind one trait. Handlers call `Store` methods and never name a backend. Each
//! backend is a file in this folder behind a Cargo feature, and every backend passes
//! `tests/store_contract.rs`.

use std::future::Future;

use serde::Serialize;
use utoipa::ToSchema;

pub mod memory;
#[cfg(feature = "sqlite")]
pub mod sqlite;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct Item {
    pub id: i64,
    pub name: String,
}

/// An item name that passed validation: trimmed, 1 to 200 characters.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ItemName(String);

impl ItemName {
    pub const MAX_CHARS: usize = 200;

    pub fn parse(raw: &str) -> Result<Self, String> {
        let name = raw.trim();
        let chars = name.chars().count();
        if chars == 0 {
            return Err("name must not be blank".to_owned());
        }
        if chars > Self::MAX_CHARS {
            return Err(format!("name must be at most {} characters", Self::MAX_CHARS));
        }
        Ok(Self(name.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// The SHA-256 of an API key. Only the hash is stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct KeyHash(pub [u8; 32]);

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("storage failed: {0}")]
    Backend(String),
}

/// Every read and write the API needs. Add a method here, then implement it in each adapter
/// and add its test to `tests/store_contract.rs`.
pub trait Store: Clone + Send + Sync + 'static {
    /// Every item, oldest first.
    fn list_items(&self) -> impl Future<Output = Result<Vec<Item>, StoreError>> + Send;

    fn get_item(&self, id: i64) -> impl Future<Output = Result<Option<Item>, StoreError>> + Send;

    fn create_item(&self, name: &ItemName) -> impl Future<Output = Result<Item, StoreError>> + Send;

    fn add_api_key(&self, hash: KeyHash, label: &str) -> impl Future<Output = Result<(), StoreError>> + Send;

    fn has_api_key(&self, hash: KeyHash) -> impl Future<Output = Result<bool, StoreError>> + Send;
}
