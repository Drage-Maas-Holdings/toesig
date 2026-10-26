//! What only the SQLite adapter does: WAL mode and backups.
#![cfg(feature = "sqlite")]
#![allow(clippy::unwrap_used, clippy::expect_used)]

use toesighouer::store::sqlite::SqliteStore;
use toesighouer::store::{ItemName, Store};

async fn open(dir: &std::path::Path, file: &str) -> SqliteStore {
    let url = format!("sqlite:{}?mode=rwc", dir.join(file).display());
    let store = SqliteStore::open(&url).await.unwrap();
    store.migrate().await.unwrap();
    store
}

#[tokio::test]
async fn the_database_runs_in_wal_mode() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(dir.path(), "app.db").await;
    assert_eq!(store.journal_mode().await.unwrap(), "wal");
}

#[tokio::test]
async fn a_backup_holds_the_data_and_old_copies_are_pruned() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(dir.path(), "app.db").await;
    let item = store.create_item(&ItemName::parse("kept").unwrap()).await.unwrap();

    let backups = dir.path().join("backups");
    std::fs::create_dir_all(&backups).unwrap();
    for old in ["backup-20200101T000000Z.db", "backup-20200102T000000Z.db"] {
        std::fs::write(backups.join(old), b"").unwrap();
    }
    let copy = store.backup(&backups, 2).await.unwrap();

    let mut left: Vec<_> = std::fs::read_dir(&backups)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    left.sort();
    assert_eq!(left.len(), 2);
    assert_eq!(left[0], "backup-20200102T000000Z.db");

    let restored = SqliteStore::open(&format!("sqlite:{}", copy.display())).await.unwrap();
    assert_eq!(restored.list_items().await.unwrap(), vec![item]);
}

#[tokio::test]
async fn a_write_transaction_takes_the_lock_at_the_start() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(dir.path(), "app.db").await;
    let mut tx = store.begin_write().await.unwrap();
    sqlx::query("INSERT INTO items (name) VALUES ('in a transaction')")
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(store.list_items().await.unwrap().len(), 1);
}
