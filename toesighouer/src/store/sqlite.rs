//! The SQLite adapter, the stack's default. WAL mode lets reads run while one write is in
//! progress. All writes go through a pool of one connection, so writers wait their turn in
//! the app instead of failing with SQLITE_BUSY.

use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteSynchronous};
use sqlx::{Sqlite, Transaction};

use super::{Item, ItemName, KeyHash, Store, StoreError};

#[derive(Clone)]
pub struct SqliteStore {
    read: SqlitePool,
    write: SqlitePool,
}

impl From<sqlx::Error> for StoreError {
    fn from(error: sqlx::Error) -> Self {
        StoreError::Backend(error.to_string())
    }
}

impl From<sqlx::migrate::MigrateError> for StoreError {
    fn from(error: sqlx::migrate::MigrateError) -> Self {
        StoreError::Backend(error.to_string())
    }
}

impl SqliteStore {
    /// Opens the database at `url`, such as `sqlite:data/dev.db`. Add `?mode=rwc` to create
    /// the file when it is missing, which only development does.
    pub async fn open(url: &str) -> Result<Self, StoreError> {
        let options = SqliteConnectOptions::from_str(url)?
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(5));
        let write = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options.clone())
            .await?;
        let read = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(options)
            .await?;
        Ok(Self { read, write })
    }

    pub async fn migrate(&self) -> Result<(), StoreError> {
        sqlx::migrate!("migrations/sqlite").run(&self.write).await?;
        Ok(())
    }

    /// Starts a write transaction. BEGIN IMMEDIATE takes the write lock at the start, so a
    /// transaction never fails halfway because another process (a backup, a migration) writes.
    pub async fn begin_write(&self) -> Result<Transaction<'static, Sqlite>, StoreError> {
        Ok(self.write.begin_with("BEGIN IMMEDIATE").await?)
    }

    pub async fn journal_mode(&self) -> Result<String, StoreError> {
        Ok(sqlx::query_scalar::<_, String>("PRAGMA journal_mode")
            .fetch_one(&self.read)
            .await?)
    }

    /// Copies the database into `dir` with VACUUM INTO, which gives a consistent copy while
    /// the app runs, then deletes all but the newest `keep` copies. Returns the new file.
    pub async fn backup(&self, dir: &Path, keep: usize) -> Result<PathBuf, StoreError> {
        let io = |error: std::io::Error| StoreError::Backend(format!("backup folder {}: {error}", dir.display()));
        std::fs::create_dir_all(dir).map_err(io)?;
        let stamp: String = sqlx::query_scalar("SELECT strftime('%Y%m%dT%H%M%SZ', 'now')")
            .fetch_one(&self.read)
            .await?;
        let path = dir.join(format!("backup-{stamp}.db"));
        let target = path
            .to_str()
            .ok_or_else(|| StoreError::Backend("the backup path is not UTF-8".to_owned()))?;
        sqlx::query("VACUUM INTO ?").bind(target).execute(&self.write).await?;

        let mut copies: Vec<PathBuf> = std::fs::read_dir(dir)
            .map_err(io)?
            .filter_map(|entry| entry.ok().map(|e| e.path()))
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("backup-") && n.ends_with(".db"))
            })
            .collect();
        copies.sort();
        let surplus = copies.len().saturating_sub(keep);
        for old in &copies[..surplus] {
            std::fs::remove_file(old).map_err(io)?;
        }
        Ok(path)
    }
}

impl Store for SqliteStore {
    async fn list_items(&self) -> Result<Vec<Item>, StoreError> {
        Ok(sqlx::query_as!(Item, "SELECT id, name FROM items ORDER BY id")
            .fetch_all(&self.read)
            .await?)
    }

    async fn get_item(&self, id: i64) -> Result<Option<Item>, StoreError> {
        Ok(sqlx::query_as!(Item, "SELECT id, name FROM items WHERE id = ?", id)
            .fetch_optional(&self.read)
            .await?)
    }

    async fn create_item(&self, name: &ItemName) -> Result<Item, StoreError> {
        let name = name.as_str();
        let id = sqlx::query_scalar!(
            r#"INSERT INTO items (name) VALUES (?) RETURNING id AS "id!: i64""#,
            name
        )
        .fetch_one(&self.write)
        .await?;
        Ok(Item {
            id,
            name: name.to_owned(),
        })
    }

    async fn add_api_key(&self, hash: KeyHash, label: &str) -> Result<(), StoreError> {
        let hash = &hash.0[..];
        sqlx::query!("INSERT INTO api_keys (hash, label) VALUES (?, ?)", hash, label)
            .execute(&self.write)
            .await?;
        Ok(())
    }

    async fn has_api_key(&self, hash: KeyHash) -> Result<bool, StoreError> {
        let hash = &hash.0[..];
        let count = sqlx::query_scalar!(r#"SELECT COUNT(*) AS "count!: i64" FROM api_keys WHERE hash = ?"#, hash)
            .fetch_one(&self.read)
            .await?;
        Ok(count > 0)
    }
}
