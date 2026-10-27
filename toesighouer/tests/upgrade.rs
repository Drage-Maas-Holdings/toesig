//! `upgrade::run` against a temporary `/srv/toesighouer` layout and an inbox holding a tarball
//! built in the test. The tarball's `toesighouer` is a stand-in script that logs where it ran,
//! so nothing here starts a unit or touches a real database.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use flate2::Compression;
use flate2::write::GzEncoder;
use sha2::{Digest, Sha256};
use tar::Builder;
use tempfile::TempDir;

use toesighouer::upgrade::{self, UpgradePaths};

/// Tests in this file run on parallel threads. A thread that starts a child while another
/// holds a freshly written script open for writing makes that run fail with ETXTBSY, so the
/// tests that write and then run an executable take this lock one at a time.
static SERIAL: Mutex<()> = Mutex::new(());

/// A temporary root, upgrade inbox, runtime folder and command log.
struct Fixture {
    _dir: TempDir,
    root: PathBuf,
    inbox: PathBuf,
    runtime: PathBuf,
    log: PathBuf,
    _serial: MutexGuard<'static, ()>,
}

impl Fixture {
    fn new() -> Self {
        let serial = SERIAL.lock().unwrap_or_else(PoisonError::into_inner);
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        let inbox = root.join("upgrade");
        let runtime = dir.path().join("runtime");
        for folder in [&root, &inbox, &runtime] {
            fs::create_dir_all(folder).unwrap();
        }
        fs::create_dir_all(root.join("releases")).unwrap();
        let log = dir.path().join("commands.log");
        fs::write(&log, "").unwrap();
        Self {
            _dir: dir,
            root,
            inbox,
            runtime,
            log,
            _serial: serial,
        }
    }

    fn paths(&self) -> UpgradePaths {
        UpgradePaths {
            root: self.root.clone(),
            inbox: self.inbox.clone(),
            runtime: self.runtime.clone(),
        }
    }

    /// Points `current` at `releases/<tag>`, as an earlier install left it.
    fn set_current(&self, tag: &str) {
        let release = self.root.join("releases").join(tag);
        fs::create_dir_all(&release).unwrap();
        let current = self.root.join("current");
        if current.symlink_metadata().is_ok() {
            fs::remove_file(&current).unwrap();
        }
        std::os::unix::fs::symlink(Path::new("releases").join(tag), &current).unwrap();
    }

    /// Where `current` points, as a release tag.
    fn current(&self) -> Option<String> {
        let target = fs::read_link(self.root.join("current")).ok()?;
        target.file_name()?.to_str().map(str::to_owned)
    }

    /// Drops a release tarball into the inbox with a stand-in `toesighouer` that logs its
    /// arguments. `checksum` replaces the correct `sha256sum` line when given.
    fn drop_release(&self, tag: &str, checksum: Option<String>) {
        let script = format!(
            "#!/bin/sh\nprintf '%s %s\\n' \"$0\" \"$*\" >> '{}'\n",
            self.log.display()
        )
        .into_bytes();
        let bytes = tarball(&[("toesighouer", &script)]);
        let name = format!("{tag}.tar.gz");
        fs::write(self.inbox.join(&name), &bytes).unwrap();
        let line = checksum.unwrap_or_else(|| checksum_line(&bytes, &name));
        fs::write(self.inbox.join(format!("{name}.sha256")), line).unwrap();
    }

    /// Every line the stand-in `toesighouer` logged.
    fn commands(&self) -> Vec<String> {
        fs::read_to_string(&self.log)
            .unwrap()
            .lines()
            .map(|line| line.trim_end().to_owned())
            .collect()
    }

    /// What is left in the inbox.
    fn inbox_files(&self) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(&self.inbox)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    fn marker(&self) -> bool {
        self.runtime.join("switched").exists()
    }

    fn binary(&self, tag: &str) -> PathBuf {
        self.root.join("releases").join(tag).join("toesighouer")
    }
}

/// A release tarball holding `files`, built in memory.
fn tarball(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut builder = Builder::new(GzEncoder::new(Vec::new(), Compression::default()));
    for (name, contents) in files {
        let mut header = tar::Header::new_gnu();
        header.set_size(contents.len() as u64);
        header.set_mode(0o755);
        header.set_cksum();
        builder.append_data(&mut header, name, *contents).unwrap();
    }
    builder.into_inner().unwrap().finish().unwrap()
}

/// A `sha256sum` line for `bytes`, naming `name`.
fn checksum_line(bytes: &[u8], name: &str) -> String {
    let digest: [u8; 32] = Sha256::digest(bytes).into();
    let mut hash = String::new();
    for byte in digest {
        hash.push_str(&format!("{byte:02x}"));
    }
    format!("{hash}  {name}\n")
}

#[test]
fn an_upgrade_backs_up_migrates_and_switches() {
    let fixture = Fixture::new();
    fixture.set_current("toesighouer-v0.1.0");
    fixture.drop_release("toesighouer-v0.2.0", None);

    let tag = upgrade::run(&fixture.paths()).unwrap();

    assert_eq!(tag, "toesighouer-v0.2.0");
    let binary = fixture.binary("toesighouer-v0.2.0");
    assert_eq!(
        fixture.commands(),
        vec![
            format!("{} backup", binary.display()),
            format!("{} migrate", binary.display()),
        ],
        "the new release's binary backs up, then migrates"
    );
    assert_eq!(
        fixture.current().as_deref(),
        Some("toesighouer-v0.2.0"),
        "current points at the new release"
    );
    assert!(fixture.inbox_files().is_empty(), "the inbox is emptied");
    assert!(fixture.marker(), "the unit restarts only when the marker exists");
}

#[test]
fn a_bad_upgrade_checksum_changes_nothing() {
    let fixture = Fixture::new();
    fixture.set_current("toesighouer-v0.1.0");
    fixture.drop_release(
        "toesighouer-v0.2.0",
        Some(format!("{}  toesighouer-v0.2.0.tar.gz\n", "0".repeat(64))),
    );

    let error = upgrade::run(&fixture.paths()).expect_err("a checksum that does not match stops the upgrade");

    assert!(error.to_string().contains("checksum"), "error: {error}");
    assert_eq!(
        fixture.current().as_deref(),
        Some("toesighouer-v0.1.0"),
        "current is unchanged"
    );
    assert!(fixture.inbox_files().is_empty(), "the inbox is emptied");
    assert!(!fixture.marker(), "no restart marker was written");
    assert!(fixture.commands().is_empty(), "no step ran");
    assert!(
        !fixture.root.join("releases/toesighouer-v0.2.0").exists(),
        "the release was not unpacked"
    );
}
