//! Storage behind one trait. Handlers call `Store` methods and never name a backend. Each
//! backend is a file in this folder behind a Cargo feature, and every backend passes
//! `tests/store_contract.rs`.

use std::future::Future;
use std::path::PathBuf;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

pub mod memory;
#[cfg(feature = "sqlite")]
pub mod sqlite;

/// An app registered on this server: the repo it deploys from, the account its deploy job
/// runs as, its stack, its root folder and the unit a deploy restarts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct App {
    pub name: AppName,
    pub repo: String,
    pub account: String,
    pub stack: Stack,
    pub root: PathBuf,
    pub unit: String,
}

/// An app name that passed validation: lowercase letters, digits, `-` and `_`, starting with
/// a letter, at most 40 characters.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct AppName(String);

impl AppName {
    pub const MAX_CHARS: usize = 40;

    pub fn parse(raw: &str) -> Result<Self, String> {
        let Some(first) = raw.chars().next() else {
            return Err("name must not be blank".to_owned());
        };
        if !first.is_ascii_lowercase() {
            return Err("name must start with a lowercase letter".to_owned());
        }
        if raw.chars().count() > Self::MAX_CHARS {
            return Err(format!("name must be at most {} characters", Self::MAX_CHARS));
        }
        if let Some(bad) = raw
            .chars()
            .find(|c| !(c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '-' || *c == '_'))
        {
            return Err(format!("name must not contain {bad:?}"));
        }
        Ok(Self(raw.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl FromStr for AppName {
    type Err = String;

    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        Self::parse(raw)
    }
}

/// The stack an app runs on, which decides the steps its deploy job runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stack {
    Seo,
    Classic,
    Api,
}

impl Stack {
    pub fn as_str(self) -> &'static str {
        match self {
            Stack::Seo => "seo",
            Stack::Classic => "classic",
            Stack::Api => "api",
        }
    }
}

impl FromStr for Stack {
    type Err = String;

    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        match raw {
            "seo" => Ok(Stack::Seo),
            "classic" => Ok(Stack::Classic),
            "api" => Ok(Stack::Api),
            other => Err(format!("unknown stack {other:?}")),
        }
    }
}

/// The SHA-256 of a deploy token. Only the hash is stored, and only the hash reaches a store.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TokenHash(pub [u8; 32]);

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("an app named {0} is already registered")]
    Duplicate(String),
    #[error("storage failed: {0}")]
    Backend(String),
}

/// Every read and write the API needs. Add a method here, then implement it in each adapter
/// and add its test to `tests/store_contract.rs`.
pub trait Store: Clone + Send + Sync + 'static {
    /// Registers `app` and the hash of its deploy token.
    fn add_app(&self, app: &App, token: TokenHash) -> impl Future<Output = Result<(), StoreError>> + Send;

    /// Every registered app, ordered by name.
    fn list_apps(&self) -> impl Future<Output = Result<Vec<App>, StoreError>> + Send;

    /// Removes the app called `name`. Removing a name that is not registered does nothing.
    fn remove_app(&self, name: &AppName) -> impl Future<Output = Result<(), StoreError>> + Send;

    /// Every app's name and token hash, ordered by name. The webhook compares a token against
    /// all of them, so a lookup costs the same however many apps there are.
    fn token_hashes(&self) -> impl Future<Output = Result<Vec<(AppName, TokenHash)>, StoreError>> + Send;
}
