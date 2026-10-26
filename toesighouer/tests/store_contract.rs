//! What every storage adapter must do. Each adapter gets one `store_contract!` line at the
//! bottom, and an adapter is finished when its tests pass. `make check-stack` fails when an
//! adapter in src/store/ has no line here.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use toesighouer::auth;
use toesighouer::store::{ItemName, Store};

macro_rules! store_contract {
    ($backend:ident, $open:expr) => {
        mod $backend {
            use super::*;

            #[tokio::test]
            async fn a_created_item_reads_back() {
                let (store, _guard) = $open.await;
                let item = store
                    .create_item(&ItemName::parse("First").unwrap())
                    .await
                    .unwrap();
                assert_eq!(item.name, "First");
                assert_eq!(store.get_item(item.id).await.unwrap(), Some(item));
            }

            #[tokio::test]
            async fn items_list_oldest_first_with_distinct_ids() {
                let (store, _guard) = $open.await;
                let a = store.create_item(&ItemName::parse("a").unwrap()).await.unwrap();
                let b = store.create_item(&ItemName::parse("b").unwrap()).await.unwrap();
                assert_ne!(a.id, b.id);
                assert_eq!(store.list_items().await.unwrap(), vec![a, b]);
            }

            #[tokio::test]
            async fn a_missing_item_is_none() {
                let (store, _guard) = $open.await;
                assert_eq!(store.get_item(42).await.unwrap(), None);
            }

            #[tokio::test]
            async fn only_a_stored_key_is_known() {
                let (store, _guard) = $open.await;
                let key = auth::new_key().unwrap();
                assert!(!store.has_api_key(auth::hash_key(&key)).await.unwrap());
                store.add_api_key(auth::hash_key(&key), "ci").await.unwrap();
                assert!(store.has_api_key(auth::hash_key(&key)).await.unwrap());
                assert!(!store.has_api_key(auth::hash_key("another")).await.unwrap());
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
