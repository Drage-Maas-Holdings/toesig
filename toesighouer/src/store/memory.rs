//! An in-memory store for the handler tests. Its data is gone when the process ends, so
//! `main.rs` never serves from it.

use std::sync::{Arc, Mutex, MutexGuard};

use super::{App, AppName, AppRegistry, Store, StoreError, TokenHash};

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

impl AppRegistry for MemoryStore {
    async fn add_app(&self, app: &App, token: TokenHash) -> Result<(), StoreError> {
        let mut inner = self.lock()?;
        if inner.apps.iter().any(|(existing, _)| existing.name == app.name) {
            return Err(StoreError::Duplicate(app.name.as_str().to_owned()));
        }
        inner.apps.push((app.clone(), token));
        Ok(())
    }

    async fn list_apps(&self) -> Result<Vec<App>, StoreError> {
        let mut apps: Vec<App> = self.lock()?.apps.iter().map(|(app, _)| app.clone()).collect();
        apps.sort_by(|a, b| a.name.as_str().cmp(b.name.as_str()));
        Ok(apps)
    }

    async fn remove_app(&self, name: &AppName) -> Result<(), StoreError> {
        self.lock()?.apps.retain(|(app, _)| &app.name != name);
        Ok(())
    }
}

impl Store for MemoryStore {
    async fn token_hashes(&self) -> Result<Vec<(AppName, TokenHash)>, StoreError> {
        let mut hashes: Vec<(AppName, TokenHash)> = self
            .lock()?
            .apps
            .iter()
            .map(|(app, token)| (app.name.clone(), *token))
            .collect();
        hashes.sort_by(|a, b| a.0.as_str().cmp(b.0.as_str()));
        Ok(hashes)
    }
}
