//! An in-memory store for the handler tests. Its data is gone when the process ends, so
//! `main.rs` never serves from it.

use std::sync::{Arc, Mutex, MutexGuard};

use super::{App, Store, StoreError, TokenHash};

#[derive(Clone, Default)]
pub struct MemoryStore {
    inner: Arc<Mutex<Inner>>,
}

#[derive(Default)]
struct Inner {
    apps: Vec<(App, TokenHash)>,
}

impl MemoryStore {
    fn lock(&self) -> Result<MutexGuard<'_, Inner>, StoreError> {
        self.inner
            .lock()
            .map_err(|_| StoreError::Backend("the memory store's lock is poisoned".to_owned()))
    }
}

impl Store for MemoryStore {
    async fn add_app(&self, app: &App, token: TokenHash) -> Result<(), StoreError> {
        self.lock()?.apps.push((app.clone(), token));
        Ok(())
    }

    async fn list_apps(&self) -> Result<Vec<App>, StoreError> {
        let mut apps: Vec<App> = self.lock()?.apps.iter().map(|(app, _)| app.clone()).collect();
        apps.sort_by(|a, b| a.name.as_str().cmp(b.name.as_str()));
        Ok(apps)
    }
}
