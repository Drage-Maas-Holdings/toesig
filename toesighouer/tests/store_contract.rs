//! What every storage adapter must do. Each adapter gets one `store_contract!` line at the
//! bottom, and an adapter is finished when its tests pass. `make check-stack` fails when an
//! adapter in src/store/ has no line here.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::path::PathBuf;

use toesighouer::auth;
use toesighouer::store::{App, AppName, Stack, Store, StoreError};

/// The app the end-to-end test deploys: the fixture repo on `mock-it-trust`.
fn mock_app() -> App {
    App {
        name: AppName::parse("toesig-mock-app").unwrap(),
        repo: "Drage-Maas-Holdings/toesig-mock-app".to_owned(),
        account: "toesig-mock-app".to_owned(),
        stack: Stack::Api,
        root: PathBuf::from("/srv/toesig-mock-app"),
        unit: "toesig-mock-app.service".to_owned(),
    }
}

macro_rules! store_contract {
    ($backend:ident, $open:expr) => {
        mod $backend {
            use super::*;

            #[tokio::test]
            async fn an_added_app_lists_without_its_hash() {
                let (store, _guard) = $open.await;
                let app = mock_app();
                store
                    .add_app(&app, auth::hash_token("deploy-token"))
                    .await
                    .unwrap();
                assert_eq!(store.list_apps().await.unwrap(), vec![app]);
            }

            #[tokio::test]
            async fn a_duplicate_name_is_refused() {
                let (store, _guard) = $open.await;
                let app = mock_app();
                store
                    .add_app(&app, auth::hash_token("first-token"))
                    .await
                    .unwrap();
                let error = store
                    .add_app(&app, auth::hash_token("second-token"))
                    .await
                    .unwrap_err();
                assert!(
                    matches!(error, StoreError::Duplicate(ref name) if name == "toesig-mock-app"),
                    "got {error:?}"
                );
                assert_eq!(store.list_apps().await.unwrap(), vec![app]);
            }
        }
    };
}

store_contract!(memory, async {
    (toesighouer::store::memory::MemoryStore::default(), ())
});

#[cfg(feature = "sqlite")]
store_contract!(sqlite, async {
    let dir = tempfile::tempdir().unwrap();
    let url = format!("sqlite:{}?mode=rwc", dir.path().join("test.db").display());
    let store = toesighouer::store::sqlite::SqliteStore::open(&url).await.unwrap();
    store.migrate().await.unwrap();
    (store, dir)
});
