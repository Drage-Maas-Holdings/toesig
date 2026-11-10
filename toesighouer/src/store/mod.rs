//! Storage behind one trait. Handlers call `Store` methods and never name a backend. Each
//! backend is a file in this folder behind a Cargo feature, and every backend passes
//! `tests/store_contract.rs`.

use std::future::Future;
use std::path::Path;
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
    pub repo: RepoSlug,
    pub account: AccountName,
    pub stack: Stack,
    pub root: AppRoot,
    pub unit: UnitName,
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

/// A Linux account name as `useradd` accepts it by default: 1 to 32 characters of lowercase
/// letters, digits, `_` and `-`, starting with a lowercase letter or `_`, with an optional
/// trailing `$`. The value is one word, so a drop-in line holds it as one setting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct AccountName(String);

impl AccountName {
    pub const MAX_CHARS: usize = 32;

    pub fn parse(raw: &str) -> Result<Self, String> {
        let invalid = || format!("the account {raw:?} is not a Linux account name such as `deploy`");
        let body = raw.strip_suffix('$').unwrap_or(raw);
        let mut characters = body.chars();
        let starts_well = characters
            .next()
            .is_some_and(|first| first.is_ascii_lowercase() || first == '_');
        let rest_ok = characters.all(|character| {
            character.is_ascii_lowercase() || character.is_ascii_digit() || matches!(character, '_' | '-')
        });
        if starts_well && rest_ok && raw.chars().count() <= Self::MAX_CHARS {
            Ok(Self(raw.to_owned()))
        } else {
            Err(invalid())
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl FromStr for AccountName {
    type Err = String;

    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        Self::parse(raw)
    }
}

/// A GitHub repo as `owner/name`. Each part is letters, digits, `-`, `_` and `.`, and is not
/// `.` or `..`, so the value is one setting and never a path that leaves its folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct RepoSlug(String);

impl RepoSlug {
    pub fn parse(raw: &str) -> Result<Self, String> {
        let part_ok = |part: &str| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && part
                    .chars()
                    .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.'))
        };
        match raw.split_once('/') {
            Some((owner, name)) if part_ok(owner) && part_ok(name) => Ok(Self(raw.to_owned())),
            _ => Err(format!(
                "the repo {raw:?} is not owner/name made of letters, digits, `-`, `_` and `.`"
            )),
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl FromStr for RepoSlug {
    type Err = String;

    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        Self::parse(raw)
    }
}

/// A systemd service unit name: letters, digits, `-`, `_`, `.`, `@` and `:`, ending in `.service`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct UnitName(String);

impl UnitName {
    pub fn parse(raw: &str) -> Result<Self, String> {
        let ok = raw.len() > ".service".len()
            && raw.ends_with(".service")
            && raw
                .chars()
                .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.' | '@' | ':'));
        if ok {
            Ok(Self(raw.to_owned()))
        } else {
            Err(format!(
                "the unit {raw:?} is not a systemd unit name ending in .service"
            ))
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl FromStr for UnitName {
    type Err = String;

    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        Self::parse(raw)
    }
}

/// An app's root folder: an absolute path with no whitespace, `%`, `"` or `\\`, so a drop-in
/// line holds it as one value.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct AppRoot(String);

impl AppRoot {
    pub fn parse(raw: &str) -> Result<Self, String> {
        let ok = raw.starts_with('/')
            && !raw
                .chars()
                .any(|character| character.is_whitespace() || matches!(character, '%' | '"' | '\\'));
        if ok {
            Ok(Self(raw.to_owned()))
        } else {
            Err(format!(
                "the root {raw:?} is not an absolute path without whitespace, `%`, `\"` or `\\`"
            ))
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn as_path(&self) -> &Path {
        Path::new(&self.0)
    }
}

impl FromStr for AppRoot {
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

/// The app rows `app add`, `app remove` and `app list` read and write. A store that cannot read
/// token hashes, such as the root-side store that runs every call as `toesighouer`, implements
/// only this trait.
pub trait AppRegistry: Clone + Send + Sync + 'static {
    /// Registers `app` and the hash of its deploy token.
    fn add_app(&self, app: &App, token: TokenHash) -> impl Future<Output = Result<(), StoreError>> + Send;

    /// Every registered app, ordered by name.
    fn list_apps(&self) -> impl Future<Output = Result<Vec<App>, StoreError>> + Send;

    /// Removes the app called `name`. Removing a name that is not registered does nothing.
    fn remove_app(&self, name: &AppName) -> impl Future<Output = Result<(), StoreError>> + Send;
}

/// Every read and write the API needs, on top of `AppRegistry`. Add a method here, then implement it in each adapter
/// and add its test to `tests/store_contract.rs`.
pub trait Store: AppRegistry {
    /// Every app's name and token hash, ordered by name. The webhook compares a token against
    /// all of them, so a lookup costs the same however many apps there are.
    fn token_hashes(&self) -> impl Future<Output = Result<Vec<(AppName, TokenHash)>, StoreError>> + Send;
}
