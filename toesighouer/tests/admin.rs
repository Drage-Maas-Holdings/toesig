//! `admin::add` and `admin::remove` against temporary folders, the memory store and a stand-in
//! `systemctl`. Runs as the current account, so it does not prove the `runuser` drop to
//! `toesighouer`: #19 proves that on `mock-it-trust`.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs::Permissions;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};

use toesighouer::admin::{self, Paths};
use toesighouer::store::memory::MemoryStore;
use toesighouer::store::{App, AppName, Stack, Store};

/// The account the test process runs as, which is the account `add` gives the spool folder to.
fn current_user() -> String {
    let output = std::process::Command::new("id").arg("-un").output().unwrap();
    assert!(output.status.success(), "cannot read the current account");
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

/// The current account's uid or gid, as `id` reports it.
fn current_id(flag: &str) -> u32 {
    let output = std::process::Command::new("id").arg(flag).output().unwrap();
    assert!(output.status.success(), "cannot read the current account");
    String::from_utf8(output.stdout).unwrap().trim().parse().unwrap()
}

/// A stand-in `systemctl` that appends its arguments to a log file beside it.
fn stand_in_systemctl(dir: &Path) -> PathBuf {
    let systemctl = dir.join("systemctl");
    let log = dir.join("systemctl.log");
    let script = format!("#!/bin/sh\nprintf '%s\\n' \"$*\" >> '{}'\n", log.display());
    std::fs::write(&systemctl, script).unwrap();
    std::fs::set_permissions(&systemctl, Permissions::from_mode(0o755)).unwrap();
    systemctl
}

fn temporary_paths(dir: &Path) -> Paths {
    Paths {
        spool: dir.join("spool"),
        etc: dir.join("etc"),
        systemd: dir.join("systemd"),
    }
}

fn demo_app() -> App {
    App {
        name: AppName::parse("demo").unwrap(),
        repo: "Drage-Maas-Holdings/demo".to_owned(),
        account: current_user(),
        stack: Stack::Api,
        root: PathBuf::from("/srv/demo"),
        unit: "demo.service".to_owned(),
    }
}

/// The token file `--github-token-file` points at, holding the repo's read-only token.
fn github_token_file(dir: &Path) -> PathBuf {
    let path = dir.join("github-token");
    std::fs::write(&path, "ghp_test\n").unwrap();
    path
}

#[tokio::test]
async fn add_writes_everything_the_deploy_needs() {
    let dir = tempfile::tempdir().unwrap();
    let systemctl = stand_in_systemctl(dir.path());
    let paths = temporary_paths(dir.path());
    let app = demo_app();
    let store = MemoryStore::default();

    let token = admin::add(
        &store,
        &paths,
        &app,
        &github_token_file(dir.path()),
        &systemctl,
        &current_user(),
    )
    .await
    .unwrap();

    assert_eq!(token.len(), 64, "the deploy token is 32 bytes as hex");
    assert!(token.chars().all(|character| character.is_ascii_hexdigit()));

    let spool = paths.spool.join("demo");
    assert!(spool.is_dir(), "the app's spool folder is missing");
    let mode = std::fs::metadata(&spool).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o770, "the spool folder belongs to the app's group");
    let metadata = std::fs::metadata(&spool).unwrap();
    assert_eq!(
        metadata.uid(),
        current_id("-u"),
        "the service account owns the spool folder"
    );
    assert_eq!(
        metadata.gid(),
        current_id("-g"),
        "the spool folder's group is the app account's primary group"
    );

    let drop_in = paths.systemd.join("toesighouer-deploy@demo.service.d/app.conf");
    let drop_in = std::fs::read_to_string(drop_in).unwrap();
    assert!(drop_in.contains(&format!("User={}", current_user())));
    assert!(drop_in.contains("Environment=TOESIGHOUER_APP=demo"));
    assert!(drop_in.contains("Environment=TOESIGHOUER_REPO=Drage-Maas-Holdings/demo"));
    assert!(drop_in.contains("Environment=TOESIGHOUER_STACK=api"));
    assert!(drop_in.contains("Environment=TOESIGHOUER_ROOT=/srv/demo"));
    assert!(drop_in.contains("Environment=TOESIGHOUER_UNIT=demo.service"));
    assert!(
        !drop_in.contains("LoadCredential="),
        "the template unit carries the one copy of the credential line"
    );

    let token_file = paths.etc.join("demo/github-token");
    assert_eq!(std::fs::read_to_string(&token_file).unwrap(), "ghp_test");
    let mode = std::fs::metadata(&token_file).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600, "only root reads the GitHub token");

    let log = std::fs::read_to_string(dir.path().join("systemctl.log")).unwrap();
    assert_eq!(
        log, "daemon-reload\nenable --now toesighouer-deploy@demo.path\n",
        "the unit is enabled after systemd reads the drop-in"
    );
}

#[tokio::test]
async fn remove_undoes_add() {
    let dir = tempfile::tempdir().unwrap();
    let systemctl = stand_in_systemctl(dir.path());
    let paths = temporary_paths(dir.path());
    let app = demo_app();
    let store = MemoryStore::default();
    admin::add(
        &store,
        &paths,
        &app,
        &github_token_file(dir.path()),
        &systemctl,
        &current_user(),
    )
    .await
    .unwrap();

    admin::remove(&store, &paths, &app.name, &systemctl).await.unwrap();

    assert!(
        !paths.systemd.join("toesighouer-deploy@demo.service.d").exists(),
        "the drop-in is gone"
    );
    assert!(!paths.etc.join("demo").exists(), "the token folder is gone");
    assert!(!paths.spool.join("demo").exists(), "the spool folder is gone");
    assert!(store.list_apps().await.unwrap().is_empty(), "the row is gone");
    let log = std::fs::read_to_string(dir.path().join("systemctl.log")).unwrap();
    assert!(
        log.ends_with("disable --now toesighouer-deploy@demo.path\ndaemon-reload\n"),
        "log: {log}"
    );
}

#[tokio::test]
async fn add_refuses_unsafe_settings() {
    let unsafe_settings = [
        ("owner/name\nUser=root", "demo.service", "/srv/demo"),
        ("owner/name", "demo service", "/srv/demo"),
        ("owner/name", "demo.service", "srv/demo"),
        ("owner/name", "demo.service", "/srv/%i"),
    ];
    for (repo, unit, root) in unsafe_settings {
        let dir = tempfile::tempdir().unwrap();
        let systemctl = stand_in_systemctl(dir.path());
        let paths = temporary_paths(dir.path());
        let mut app = demo_app();
        app.repo = repo.to_owned();
        app.unit = unit.to_owned();
        app.root = PathBuf::from(root);
        let store = MemoryStore::default();

        let result = admin::add(
            &store,
            &paths,
            &app,
            &github_token_file(dir.path()),
            &systemctl,
            &current_user(),
        )
        .await;

        let error = result.expect_err(&format!("{repo:?} {unit:?} {root:?} must be refused"));
        assert!(
            error.next_step().starts_with("fix --"),
            "next step: {}",
            error.next_step()
        );
        assert!(
            !paths.spool.join("demo").exists(),
            "no spool folder for {repo:?} {unit:?} {root:?}"
        );
        assert!(
            !paths.etc.join("demo").exists(),
            "no token file for {repo:?} {unit:?} {root:?}"
        );
        assert!(!paths.systemd.exists(), "no drop-in for {repo:?} {unit:?} {root:?}");
    }
}
