//! The SQLite adapter, the stack's default. WAL mode lets reads run while one write is in
//! progress. All writes go through a pool of one connection, so writers wait their turn in
//! the app instead of failing with SQLITE_BUSY.

use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteSynchronous};
use sqlx::{Sqlite, Transaction};

use super::{AccountName, App, AppName, AppRegistry, AppRoot, RepoSlug, Stack, Store, StoreError, TokenHash, UnitName};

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

/// A row of `apps` before the stack text and the path are parsed.
struct AppRow {
    name: String,
    repo: String,
    account: String,
    stack: String,
    root: String,
    unit: String,
}

/// A row of `apps` holding only the token hash.
struct TokenRow {
    name: String,
    token_hash: Vec<u8>,
}

impl TryFrom<AppRow> for App {
    type Error = StoreError;

    fn try_from(row: AppRow) -> Result<Self, Self::Error> {
        Ok(Self {
            name: AppName::parse(&row.name).map_err(StoreError::Backend)?,
            repo: RepoSlug::parse(&row.repo).map_err(StoreError::Backend)?,
            account: AccountName::parse(&row.account).map_err(StoreError::Backend)?,
            stack: Stack::from_str(&row.stack).map_err(StoreError::Backend)?,
            root: AppRoot::parse(&row.root).map_err(StoreError::Backend)?,
            unit: UnitName::parse(&row.unit).map_err(StoreError::Backend)?,
        })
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

impl AppRegistry for SqliteStore {
    async fn add_app(&self, app: &App, token: TokenHash) -> Result<(), StoreError> {
        let name = app.name.as_str();
        let root = app.root.as_str();
        let (repo, unit) = (app.repo.as_str(), app.unit.as_str());
        let account = app.account.as_str();
        let token = &token.0[..];
        let result = sqlx::query!(
            r#"INSERT INTO apps (name, repo, account, stack, root, unit, token_hash)
               VALUES (?, ?, ?, ?, ?, ?, ?)"#,
            name,
            repo,
            account,
            app.stack.as_str(),
            root,
            unit,
            token
        )
        .execute(&self.write)
        .await;
        match result {
            Ok(_) => Ok(()),
            // The primary key on `name` refuses a second app with the same name.
            Err(sqlx::Error::Database(error))
                if error.is_unique_violation() && error.message().contains("apps.name") =>
            {
                Err(StoreError::Duplicate(name.to_owned()))
            }
            Err(error) => Err(error.into()),
        }
    }

    async fn list_apps(&self) -> Result<Vec<App>, StoreError> {
        let rows = sqlx::query_as!(
            AppRow,
            "SELECT name, repo, account, stack, root, unit FROM apps ORDER BY name"
        )
        .fetch_all(&self.read)
        .await?;
        rows.into_iter().map(App::try_from).collect()
    }

    async fn remove_app(&self, name: &AppName) -> Result<(), StoreError> {
        sqlx::query!("DELETE FROM apps WHERE name = ?", name.as_str())
            .execute(&self.write)
            .await?;
        Ok(())
    }
}

impl Store for SqliteStore {
    async fn token_hashes(&self) -> Result<Vec<(AppName, TokenHash)>, StoreError> {
        let rows = sqlx::query_as!(TokenRow, "SELECT name, token_hash FROM apps ORDER BY name")
            .fetch_all(&self.read)
            .await?;
        rows.into_iter()
            .map(|row| {
                let name = AppName::parse(&row.name).map_err(StoreError::Backend)?;
                let hash: [u8; 32] = row
                    .token_hash
                    .try_into()
                    .map_err(|_| StoreError::Backend("a stored token hash is not 32 bytes".to_owned()))?;
                Ok((name, TokenHash(hash)))
            })
            .collect()
    }
}
