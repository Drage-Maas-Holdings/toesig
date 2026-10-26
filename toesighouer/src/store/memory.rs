//! An in-memory store for the handler tests. Its data is gone when the process ends, so
//! `main.rs` never serves from it.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use super::{Item, ItemName, KeyHash, Store, StoreError};

#[derive(Clone, Default)]
pub struct MemoryStore {
    inner: Arc<Mutex<Inner>>,
}

#[derive(Default)]
struct Inner {
    items: Vec<Item>,
    keys: HashMap<KeyHash, String>,
}

impl MemoryStore {
    fn lock(&self) -> Result<MutexGuard<'_, Inner>, StoreError> {
        self.inner
            .lock()
            .map_err(|_| StoreError::Backend("the memory store's lock is poisoned".to_owned()))
    }
}

impl Store for MemoryStore {
    async fn list_items(&self) -> Result<Vec<Item>, StoreError> {
        Ok(self.lock()?.items.clone())
    }

    async fn get_item(&self, id: i64) -> Result<Option<Item>, StoreError> {
        Ok(self.lock()?.items.iter().find(|item| item.id == id).cloned())
    }

    async fn create_item(&self, name: &ItemName) -> Result<Item, StoreError> {
        let mut inner = self.lock()?;
        let id = inner.items.last().map_or(1, |item| item.id + 1);
        let item = Item {
            id,
            name: name.as_str().to_owned(),
        };
        inner.items.push(item.clone());
        Ok(item)
    }

    async fn add_api_key(&self, hash: KeyHash, label: &str) -> Result<(), StoreError> {
        self.lock()?.keys.insert(hash, label.to_owned());
        Ok(())
    }

    async fn has_api_key(&self, hash: KeyHash) -> Result<bool, StoreError> {
        Ok(self.lock()?.keys.contains_key(&hash))
    }
}
