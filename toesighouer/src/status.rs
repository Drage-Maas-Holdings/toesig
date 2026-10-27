//! `toesighouer status`: what is installed on this server and what it has registered.

use std::path::Path;

use serde::Serialize;

use crate::releases;
use crate::store::{AppRegistry, StoreError};

/// The release `current` points at and the number of registered apps. A server with no
/// `current` yet reports no tag, which is what a fresh install prints before its first release.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Status {
    pub tag: Option<String>,
    pub apps: usize,
}

/// Reads the tag from `root` and the apps from the database.
pub async fn read<S: AppRegistry>(root: &Path, store: &S) -> Result<Status, StoreError> {
    let tag = releases::current_tag(root);
    let apps = store.list_apps().await?.len();
    Ok(Status { tag, apps })
}
