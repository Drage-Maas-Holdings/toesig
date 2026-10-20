use crate::error::AppError;
use crate::paths::Paths;
use serde::Serialize;
use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::Arc;

pub const KEYRING_SERVICE: &str = "com.petrusjohannesmaas.toesig";
pub const ADMIN_API_KEY: &str = "admin-api-key";

/// Where secrets live. A missing secret is `None`, and deleting one that is
/// not there is not an error.
pub trait SecretStore: Send + Sync {
    fn get(&self, name: &str) -> Result<Option<String>, String>;
    fn set(&self, name: &str, value: &str) -> Result<(), String>;
    fn delete(&self, name: &str) -> Result<(), String>;
}

pub type SharedSecrets = Arc<dyn SecretStore>;

/// The system keyring, through the Secret Service on Linux.
pub struct KeyringStore {
    service: String,
}

impl KeyringStore {
    pub fn new(service: &str) -> Self {
        Self { service: service.to_string() }
    }
}

impl KeyringStore {
    fn entry(&self, name: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(&self.service, name).map_err(|e| format!("Could not reach the system keyring: {e}"))
    }
}

fn keyring_error(error: keyring::Error) -> String {
    format!("The system keyring failed: {error}")
}

impl SecretStore for KeyringStore {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        match self.entry(name)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(keyring_error(e)),
        }
    }

    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        self.entry(name)?.set_password(value).map_err(keyring_error)
    }

    fn delete(&self, name: &str) -> Result<(), String> {
        match self.entry(name)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(keyring_error(e)),
        }
    }
}

/// One plain file per secret. Only e2e builds use it, because a headless run
/// can't count on a keyring.
pub struct FileStore {
    folder: PathBuf,
}

impl FileStore {
    pub fn new(folder: PathBuf) -> Self {
        Self { folder }
    }
}

impl FileStore {
    fn file(&self, name: &str) -> PathBuf {
        self.folder.join(format!("{name}.secret"))
    }
}

impl SecretStore for FileStore {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        match std::fs::read_to_string(self.file(name)) {
            Ok(value) => Ok(Some(value)),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("Could not read the secret file: {e}")),
        }
    }

    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        std::fs::create_dir_all(&self.folder).map_err(|e| format!("Could not create the secret folder: {e}"))?;
        std::fs::write(self.file(name), value).map_err(|e| format!("Could not write the secret file: {e}"))
    }

    fn delete(&self, name: &str) -> Result<(), String> {
        match std::fs::remove_file(self.file(name)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("Could not delete the secret file: {e}")),
        }
    }
}

/// The e2e file store in an e2e build, and the keyring otherwise.
pub fn open_store(paths: &Paths) -> SharedSecrets {
    if paths.e2e {
        Arc::new(FileStore::new(paths.data_dir.clone()))
    } else {
        Arc::new(KeyringStore::new(KEYRING_SERVICE))
    }
}

/// Whether a key is saved. It never carries the key.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct KeyStatus {
    pub saved: bool,
}

pub fn key_status(store: &dyn SecretStore) -> Result<KeyStatus, AppError> {
    Ok(KeyStatus { saved: store.get(ADMIN_API_KEY)?.is_some() })
}

/// Trims the key and writes it to the store, and nowhere else.
pub fn save_key(store: &dyn SecretStore, key: &str) -> Result<(), AppError> {
    let key = key.trim();
    if key.is_empty() {
        return Err(AppError::invalid("Enter the admin API key first."));
    }
    Ok(store.set(ADMIN_API_KEY, key)?)
}

#[cfg(test)]
pub mod testing {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    /// A store in memory. It can also be told to fail, like an unreachable keyring.
    #[derive(Default)]
    pub struct MemoryStore {
        pub secrets: Mutex<HashMap<String, String>>,
        pub failure: Option<String>,
    }

    impl MemoryStore {
        pub fn with_key(key: &str) -> Self {
            let store = Self::default();
            store.secrets.lock().unwrap().insert(ADMIN_API_KEY.to_string(), key.to_string());
            store
        }

        pub fn failing(message: &str) -> Self {
            Self { failure: Some(message.to_string()), ..Self::default() }
        }

        fn check(&self) -> Result<(), String> {
            self.failure.clone().map_or(Ok(()), Err)
        }
    }

    impl SecretStore for MemoryStore {
        fn get(&self, name: &str) -> Result<Option<String>, String> {
            self.check()?;
            Ok(self.secrets.lock().unwrap().get(name).cloned())
        }

        fn set(&self, name: &str, value: &str) -> Result<(), String> {
            self.check()?;
            self.secrets.lock().unwrap().insert(name.to_string(), value.to_string());
            Ok(())
        }

        fn delete(&self, name: &str) -> Result<(), String> {
            self.check()?;
            self.secrets.lock().unwrap().remove(name);
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testing::MemoryStore;
    use super::*;
    use crate::error::ErrorKind;
    use tempfile::tempdir;

    #[test]
    fn status_says_no_key_is_saved_at_first() {
        assert_eq!(key_status(&MemoryStore::default()).unwrap(), KeyStatus { saved: false });
    }

    #[test]
    fn saving_a_key_makes_the_status_saved() {
        let store = MemoryStore::default();
        save_key(&store, "abc123").unwrap();
        assert_eq!(key_status(&store).unwrap(), KeyStatus { saved: true });
        assert_eq!(store.get(ADMIN_API_KEY).unwrap().as_deref(), Some("abc123"));
    }

    #[test]
    fn the_status_never_contains_the_key() {
        let store = MemoryStore::with_key("super-secret-key");
        let json = serde_json::to_string(&key_status(&store).unwrap()).unwrap();
        assert_eq!(json, r#"{"saved":true}"#);
        assert!(!json.contains("super-secret-key"));
    }

    #[test]
    fn the_key_is_trimmed_before_it_is_saved() {
        let store = MemoryStore::default();
        save_key(&store, "  abc123 \n").unwrap();
        assert_eq!(store.get(ADMIN_API_KEY).unwrap().as_deref(), Some("abc123"));
    }

    #[test]
    fn an_empty_key_is_refused_and_saves_nothing() {
        let store = MemoryStore::default();
        let error = save_key(&store, "  \t").unwrap_err();
        assert_eq!(error.kind, ErrorKind::Invalid);
        assert!(store.secrets.lock().unwrap().is_empty());
    }

    #[test]
    fn saving_writes_one_secret_and_nothing_else() {
        let store = MemoryStore::default();
        save_key(&store, "abc123").unwrap();
        let secrets = store.secrets.lock().unwrap();
        assert_eq!(secrets.keys().collect::<Vec<_>>(), [ADMIN_API_KEY]);
    }

    #[test]
    fn saving_again_replaces_the_key() {
        let store = MemoryStore::with_key("old");
        save_key(&store, "new").unwrap();
        assert_eq!(store.get(ADMIN_API_KEY).unwrap().as_deref(), Some("new"));
    }

    #[test]
    fn an_unreachable_store_returns_its_error_and_saves_nothing() {
        let store = MemoryStore::failing("The keyring is locked");
        let error = save_key(&store, "abc123").unwrap_err();
        assert_eq!(error.kind, ErrorKind::Storage);
        assert!(error.message.contains("The keyring is locked"), "{}", error.message);
        assert_eq!(key_status(&store).unwrap_err().kind, ErrorKind::Storage);
    }

    #[test]
    fn the_file_store_keeps_a_secret_and_forgets_it() {
        let dir = tempdir().unwrap();
        let store = FileStore::new(dir.path().to_path_buf());
        assert_eq!(store.get("k").unwrap(), None);
        store.set("k", "value").unwrap();
        assert_eq!(store.get("k").unwrap().as_deref(), Some("value"));
        store.delete("k").unwrap();
        assert_eq!(store.get("k").unwrap(), None);
        store.delete("k").unwrap();
    }

    #[test]
    fn the_file_store_creates_its_folder() {
        let dir = tempdir().unwrap();
        let store = FileStore::new(dir.path().join("data"));
        store.set("k", "value").unwrap();
        assert_eq!(store.get("k").unwrap().as_deref(), Some("value"));
    }

    #[test]
    fn an_e2e_build_uses_the_file_store_in_the_data_folder() {
        let dir = tempdir().unwrap();
        let paths = Paths { data_dir: dir.path().join("data"), e2e: true };
        open_store(&paths).set(ADMIN_API_KEY, "abc").unwrap();
        assert!(paths.data_dir.is_dir());
        assert_eq!(std::fs::read_dir(&paths.data_dir).unwrap().count(), 1);
    }

    // Needs a running keyring, so it runs with `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn the_real_keyring_saves_reads_and_deletes_a_key() {
        let store = KeyringStore::new("com.petrusjohannesmaas.toesig.test");
        store.delete("test-key").unwrap();
        assert_eq!(store.get("test-key").unwrap(), None);
        store.set("test-key", "abc123").unwrap();
        assert_eq!(store.get("test-key").unwrap().as_deref(), Some("abc123"));
        store.delete("test-key").unwrap();
        assert_eq!(store.get("test-key").unwrap(), None);
    }

    // The app calls the keyring from a blocking task inside the Tokio runtime
    // that Tauri runs on, so this checks that path too.
    #[tokio::test]
    #[ignore]
    async fn the_real_keyring_works_from_a_blocking_task_in_a_runtime() {
        tokio::task::spawn_blocking(|| {
            let store = KeyringStore::new("com.petrusjohannesmaas.toesig.test");
            store.set("test-key-async", "abc123").unwrap();
            assert_eq!(store.get("test-key-async").unwrap().as_deref(), Some("abc123"));
            store.delete("test-key-async").unwrap();
        })
        .await
        .unwrap();
    }
}
