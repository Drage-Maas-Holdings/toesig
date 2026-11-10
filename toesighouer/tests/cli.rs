//! The command line, run as the real binary against a temporary SQLite file.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use assert_cmd::Command;

use toesighouer::auth;
use toesighouer::store::sqlite::SqliteStore;
use toesighouer::store::{AccountName, App, AppName, AppRegistry, AppRoot, RepoSlug, Stack, UnitName};

/// An app called `demo`, with the fields a test needs.
fn demo() -> App {
    App {
        name: AppName::parse("demo").unwrap(),
        repo: RepoSlug::parse("Drage-Maas-Holdings/demo").unwrap(),
        account: AccountName::parse("demo").unwrap(),
        stack: Stack::Api,
        root: AppRoot::parse("/srv/demo").unwrap(),
        unit: UnitName::parse("demo.service").unwrap(),
    }
}

/// A migrated database holding `demo`, and its URL.
async fn database_with_demo() -> (tempfile::TempDir, String) {
    let dir = tempfile::tempdir().unwrap();
    let url = format!("sqlite:{}?mode=rwc", dir.path().join("test.db").display());
    let store = SqliteStore::open(&url).await.unwrap();
    store.migrate().await.unwrap();
    store.add_app(&demo(), auth::hash_token("deploy-token")).await.unwrap();
    (dir, url)
}

#[tokio::test]
async fn app_list_json_has_no_hash() {
    let (_dir, url) = database_with_demo().await;
    let output = Command::cargo_bin("toesighouer")
        .unwrap()
        .env("DATABASE_URL", &url)
        .args(["app", "list", "--json"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let apps: Vec<serde_json::Value> = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(apps.len(), 1, "one app is registered");
    let mut keys: Vec<&str> = apps[0].as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["account", "name", "repo", "root", "stack", "unit"]);
    assert_eq!(apps[0]["name"], "demo");
    assert_eq!(apps[0]["stack"], "api");
}

#[tokio::test]
async fn errors_end_with_a_next_step() {
    let (_dir, url) = database_with_demo().await;
    let output = Command::cargo_bin("toesighouer")
        .unwrap()
        .env("DATABASE_URL", &url)
        .args(["app", "remove", "nosuch"])
        .output()
        .unwrap();
    assert!(!output.status.success(), "removing an unknown app fails");
    let stderr = String::from_utf8_lossy(&output.stderr);
    let last = stderr.lines().last().unwrap_or_default();
    assert!(last.starts_with("Next:"), "stderr: {stderr}");
}

#[test]
fn deploy_refuses_a_relative_app_root() {
    let dir = tempfile::tempdir().unwrap();
    let spool = dir.path().join("spool");
    let runtime = dir.path().join("runtime");
    std::fs::create_dir_all(spool.join("demo")).unwrap();
    std::fs::create_dir_all(&runtime).unwrap();
    let output = Command::cargo_bin("toesighouer")
        .unwrap()
        .env("TOESIGHOUER_APP", "demo")
        .env("TOESIGHOUER_REPO", "Drage-Maas-Holdings/demo")
        .env("TOESIGHOUER_STACK", "api")
        .env("TOESIGHOUER_APP_ROOT", "srv/demo")
        .env("TOESIGHOUER_SPOOL", &spool)
        .env("RUNTIME_DIRECTORY", &runtime)
        .args(["deploy", "demo"])
        .output()
        .unwrap();
    assert!(!output.status.success(), "a relative app root fails");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("TOESIGHOUER_APP_ROOT"), "stderr: {stderr}");
    let last = stderr.lines().last().unwrap_or_default();
    assert!(last.starts_with("Next:"), "stderr: {stderr}");
    assert_eq!(std::fs::read_dir(spool.join("demo")).unwrap().count(), 0);
    assert_eq!(std::fs::read_dir(&runtime).unwrap().count(), 0);
    assert!(!dir.path().join("srv").exists());
}
