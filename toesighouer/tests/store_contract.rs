//! What every storage adapter must do. Each adapter gets one `store_contract!` line at the
//! bottom, and an adapter is finished when its tests pass. `make check-stack` fails when an
//! adapter in src/store/ has no line here.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use toesighouer::auth;
use toesighouer::store::{
    AccountName, App, AppName, AppRegistry, AppRoot, RepoSlug, Stack, Store, StoreError, UnitName,
};

/// An app with the fields a test needs, named after the fixture repo pattern.
fn named_app(name: &str) -> App {
    App {
        name: AppName::parse(name).unwrap(),
        repo: RepoSlug::parse(&format!("Drage-Maas-Holdings/{name}")).unwrap(),
        account: AccountName::parse(name).unwrap(),
        stack: Stack::Api,
        root: AppRoot::parse(&format!("/srv/{name}")).unwrap(),
        unit: UnitName::parse(&format!("{name}.service")).unwrap(),
    }
}

/// The app the end-to-end test deploys: the fixture repo on `mock-it-trust`.
fn mock_app() -> App {
    named_app("toesig-mock-app")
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

            #[tokio::test]
            async fn a_removed_app_has_no_token() {
                let (store, _guard) = $open.await;
                let alpha = named_app("alpha-app");
                let beta = named_app("beta-app");
                store.add_app(&alpha, auth::hash_token("alpha-token")).await.unwrap();
                store.add_app(&beta, auth::hash_token("beta-token")).await.unwrap();
                store.remove_app(&alpha.name).await.unwrap();
                assert_eq!(
                    store.token_hashes().await.unwrap(),
                    vec![(beta.name.clone(), auth::hash_token("beta-token"))]
                );
            }

            #[tokio::test]
            async fn token_hashes_returns_every_app() {
                let (store, _guard) = $open.await;
                let alpha = named_app("alpha-app");
                let beta = named_app("beta-app");
                store.add_app(&alpha, auth::hash_token("alpha-token")).await.unwrap();
                store.add_app(&beta, auth::hash_token("beta-token")).await.unwrap();
                assert_eq!(
                    store.token_hashes().await.unwrap(),
                    vec![
                        (alpha.name.clone(), auth::hash_token("alpha-token")),
                        (beta.name.clone(), auth::hash_token("beta-token")),
                    ]
                );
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
