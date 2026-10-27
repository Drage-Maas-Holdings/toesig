//! `admin::add` and `admin::remove` against temporary folders, the memory store and a stand-in
//! `systemctl`. Runs as the current account, so it does not prove the `runuser` drop to
//! `toesighouer`: #19 proves that on `mock-it-trust`.
#![allow(clippy::unwrap_used, clippy::expect_used)]
// The tests hold `SERIAL` across `.await` on purpose. Each runs on its own current-thread runtime.
#![allow(clippy::await_holding_lock)]

use std::fs::Permissions;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use toesighouer::admin::{self, Paths};
use toesighouer::store::memory::MemoryStore;
use toesighouer::store::{AccountName, App, AppName, AppRegistry, AppRoot, RepoSlug, Stack, UnitName};

/// Tests in this file run on parallel threads. A thread that starts a child while another
/// holds a freshly written script open for writing makes that run fail with ETXTBSY, so the
/// tests that write and then run an executable take this lock one at a time.
static SERIAL: Mutex<()> = Mutex::new(());

fn serial() -> MutexGuard<'static, ()> {
    SERIAL.lock().unwrap_or_else(PoisonError::into_inner)
}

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
        repo: RepoSlug::parse("Drage-Maas-Holdings/demo").unwrap(),
        account: AccountName::parse(&current_user()).unwrap(),
        stack: Stack::Api,
        root: AppRoot::parse("/srv/demo").unwrap(),
        unit: UnitName::parse("demo.service").unwrap(),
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
    let _serial = serial();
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
    assert!(drop_in.contains(&format!("Environment=TOESIGHOUER_ACCOUNT={}", current_user())));
    assert!(drop_in.contains("Environment=TOESIGHOUER_APP=demo"));
    assert!(drop_in.contains("Environment=TOESIGHOUER_REPO=Drage-Maas-Holdings/demo"));
    assert!(drop_in.contains("Environment=TOESIGHOUER_STACK=api"));
    assert!(drop_in.contains("Environment=TOESIGHOUER_APP_ROOT=/srv/demo"));
    assert!(
        !drop_in
            .lines()
            .any(|line| line.starts_with("Environment=TOESIGHOUER_ROOT=")),
        "TOESIGHOUER_ROOT is Toesighouer's own root"
    );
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
    let _serial = serial();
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
async fn remove_reports_a_file_it_cannot_delete() {
    let _serial = serial();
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
    let token_folder = paths.etc.join("demo");
    std::fs::set_permissions(&token_folder, Permissions::from_mode(0o500)).unwrap();

    let result = admin::remove(&store, &paths, &app.name, &systemctl).await;

    std::fs::set_permissions(&token_folder, Permissions::from_mode(0o700)).unwrap();
    let error = result.expect_err("a file stayed behind, so remove must fail");
    assert!(
        error.to_string().contains(&token_folder.display().to_string()),
        "the error names the path it could not delete: {error}"
    );
}

#[tokio::test]
async fn add_reports_a_rollback_it_cannot_finish() {
    let _serial = serial();
    let dir = tempfile::tempdir().unwrap();
    let paths = temporary_paths(dir.path());
    // A systemctl that makes the clean-up impossible (the token folder's parent turns read-only),
    // then fails, so `add` has to roll back and cannot finish the job.
    let systemctl = dir.path().join("systemctl");
    let script = format!("#!/bin/sh\nchmod 0500 '{}'\nexit 1\n", paths.etc.display());
    std::fs::write(&systemctl, script).unwrap();
    std::fs::set_permissions(&systemctl, Permissions::from_mode(0o755)).unwrap();
    let app = demo_app();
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

    std::fs::set_permissions(&paths.etc, Permissions::from_mode(0o700)).unwrap();
    let error = result.expect_err("systemctl failed, so add must fail");
    assert!(
        matches!(error, admin::AdminError::RollbackFailed { .. }),
        "a failed clean-up is reported as RollbackFailed: {error:?}"
    );
    let message = error.to_string();
    assert!(
        message.contains("systemctl"),
        "the message holds the systemctl failure: {message}"
    );
    assert!(
        message.contains(&paths.etc.join("demo").display().to_string()),
        "the message names the path it could not delete: {message}"
    );
}

#[test]
fn unsafe_app_settings_do_not_parse() {
    assert!(RepoSlug::parse("owner/name\nUser=root").is_err());
    assert!(RepoSlug::parse("../name").is_err());
    assert!(UnitName::parse("demo service").is_err());
    assert!(AppRoot::parse("srv/demo").is_err());
    assert!(AppRoot::parse("/srv/%i").is_err());
    assert!(AppRoot::parse("/srv/\"demo").is_err());

    assert!(AccountName::parse("").is_err());
    assert!(AccountName::parse("deploy\nUser=root").is_err());
    assert!(AccountName::parse("Deploy").is_err());
    assert!(AccountName::parse("1deploy").is_err());
    assert!(AccountName::parse(&"a".repeat(33)).is_err());

    assert!(AccountName::parse("deploy").is_ok());
    assert!(AccountName::parse("toesig-mock-app").is_ok());
    assert!(RepoSlug::parse("Drage-Maas-Holdings/toesig-mock-app").is_ok());
    assert!(UnitName::parse("toesig-mock-app.service").is_ok());
    assert!(AppRoot::parse("/srv/toesig-mock-app").is_ok());
}
