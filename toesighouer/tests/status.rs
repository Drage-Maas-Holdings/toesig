//! `status::read` against a temporary root and the memory store, so it reads a real `current`
//! link and a real app list without a database.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::path::Path;

use toesighouer::auth;
use toesighouer::status;
use toesighouer::store::memory::MemoryStore;
use toesighouer::store::{App, AppName, Stack, Store};

/// An app called `name`, with the fields a test needs.
fn app(name: &str) -> App {
    App {
        name: AppName::parse(name).unwrap(),
        repo: "Drage-Maas-Holdings/demo".to_owned(),
        account: "demo".to_owned(),
        stack: Stack::Api,
        root: Path::new("/srv/demo").to_path_buf(),
        unit: "demo.service".to_owned(),
    }
}

#[tokio::test]
async fn status_reports_the_current_tag() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("root");
    fs::create_dir_all(root.join("releases/toesighouer-v0.2.0")).unwrap();
    std::os::unix::fs::symlink(Path::new("releases/toesighouer-v0.2.0"), root.join("current")).unwrap();
    let store = MemoryStore::default();
    for name in ["demo", "shop"] {
        store
            .add_app(&app(name), auth::hash_token("deploy-token"))
            .await
            .unwrap();
    }

    let status = status::read(&root, &store).await.unwrap();

    assert_eq!(status.tag.as_deref(), Some("toesighouer-v0.2.0"));
    assert_eq!(status.apps, 2);
    let json = serde_json::to_string(&status).unwrap();
    assert_eq!(json, r#"{"tag":"toesighouer-v0.2.0","apps":2}"#);
}
