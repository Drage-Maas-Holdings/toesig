//! The deploy job against a fake release source, a temporary app root and spool, and stand-in
//! commands on a test `PATH`. Nothing here reaches GitHub or restarts a unit; #19 proves that.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::ffi::OsString;
use std::fs;
use std::fs::File;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use flate2::Compression;
use flate2::write::GzEncoder;
use sha2::{Digest, Sha256};
use tar::Builder;
use tempfile::TempDir;

use toesighouer::deploy::{self, Config, DeployError, Outcome, Release, ReleaseSource};
use toesighouer::store::{AppName, AppRoot, RepoSlug, Stack};

const REPO: &str = "Drage-Maas-Holdings/demo";

/// Tests in this file run on parallel threads. A thread that starts a child while another
/// holds a freshly written script open for writing makes that run fail with ETXTBSY, so the
/// tests that write and then run an executable take this lock one at a time.
static SERIAL: Mutex<()> = Mutex::new(());

/// A temporary app root, runtime folder, spool folder and folder of stand-in commands.
struct Fixture {
    _dir: TempDir,
    root: PathBuf,
    runtime: PathBuf,
    spool: PathBuf,
    bin: PathBuf,
    log: PathBuf,
    _serial: MutexGuard<'static, ()>,
}

impl Fixture {
    fn new() -> Self {
        let serial = SERIAL.lock().unwrap_or_else(PoisonError::into_inner);
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        let runtime = dir.path().join("runtime");
        let spool = dir.path().join("spool");
        let bin = dir.path().join("bin");
        for folder in [&root, &runtime, &spool, &bin] {
            fs::create_dir_all(folder).unwrap();
        }
        fs::create_dir_all(root.join("releases")).unwrap();
        let log = dir.path().join("commands.log");
        fs::write(&log, "").unwrap();
        Self {
            _dir: dir,
            root,
            runtime,
            spool,
            bin,
            log,
            _serial: serial,
        }
    }

    fn config(&self, stack: Stack, app: &str) -> Config {
        Config {
            app: AppName::parse(app).unwrap(),
            repo: RepoSlug::parse(REPO).unwrap(),
            stack,
            root: AppRoot::parse(self.root.to_str().unwrap()).unwrap(),
            spool: self.spool.clone(),
            runtime: self.runtime.clone(),
            path: OsString::from(format!("{}:/usr/bin:/bin", self.bin.display())),
        }
    }

    /// Points `current` at `releases/<tag>`, as a successful deploy leaves it.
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

    /// A stand-in command that logs its name and arguments, then runs `body`.
    fn stand_in(&self, name: &str, body: &str) {
        let path = self.bin.join(name);
        let script = format!(
            "#!/bin/sh\nname=${{0##*/}}\nprintf '%s %s\\n' \"$name\" \"$*\" >> '{}'\n{body}\n",
            self.log.display()
        );
        fs::write(&path, script).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    /// Every line the stand-in commands logged.
    fn commands(&self) -> Vec<String> {
        fs::read_to_string(&self.log)
            .unwrap()
            .lines()
            .map(|line| line.trim_end().to_owned())
            .collect()
    }

    /// An existing database file in `<root>/data/`, as a first deploy leaves it.
    fn create_database(&self, name: &str) {
        fs::create_dir_all(self.root.join("data")).unwrap();
        fs::write(self.root.join("data").join(name), "").unwrap();
    }

    fn marker(&self) -> bool {
        self.runtime.join("switched").exists()
    }

    fn dir(&self) -> &Path {
        self._dir.path()
    }
}

/// The release a fake source serves, with asset URLs shaped like GitHub's.
fn release(tag: &str) -> Release {
    Release {
        tag: tag.to_owned(),
        tarball: format!("https://api.github.com/repos/{REPO}/releases/assets/1"),
        checksum: format!("https://api.github.com/repos/{REPO}/releases/assets/2"),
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

/// A release source that serves a tarball and checksum built by the test.
struct FakeSource {
    release: Release,
    tarball: Vec<u8>,
    checksum: String,
    spool: PathBuf,
    require_empty_spool: bool,
}

impl ReleaseSource for FakeSource {
    async fn latest(&self, repo: &str) -> Result<Release, DeployError> {
        assert_eq!(repo, REPO, "the job asks for the app's repo");
        if self.require_empty_spool {
            let left: Vec<PathBuf> = fs::read_dir(&self.spool)
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .collect();
            if !left.is_empty() {
                return Err(DeployError::Source(format!(
                    "the spool still held {left:?} when the release was fetched"
                )));
            }
        }
        Ok(self.release.clone())
    }

    async fn download(&self, url: &str, dest: &Path) -> Result<(), DeployError> {
        let bytes = if url == self.release.checksum {
            self.checksum.as_bytes().to_vec()
        } else if url == self.release.tarball {
            self.tarball.clone()
        } else {
            return Err(DeployError::Source(format!("no such asset {url}")));
        };
        fs::write(dest, bytes).unwrap();
        Ok(())
    }
}

#[tokio::test]
async fn the_spool_is_emptied_first() {
    let fixture = Fixture::new();
    fixture.set_current("v1");
    for name in ["one.json", "two.json", "three.json"] {
        fs::write(fixture.spool.join(name), "{}").unwrap();
    }
    let source = FakeSource {
        release: release("v1"),
        tarball: Vec::new(),
        checksum: String::new(),
        spool: fixture.spool.clone(),
        require_empty_spool: true,
    };

    let outcome = deploy::run(&fixture.config(Stack::Api, "demo"), &source).await.unwrap();

    assert_eq!(outcome, Outcome::AlreadyCurrent);
    let left: Vec<PathBuf> = fs::read_dir(&fixture.spool)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    assert!(left.is_empty(), "the spool still holds {left:?}");
}

#[tokio::test]
async fn a_bad_checksum_changes_nothing() {
    let fixture = Fixture::new();
    fixture.set_current("v1");
    let tarball = tarball(&[("demo", b"#!/bin/sh\n")]);
    let source = FakeSource {
        release: release("v2"),
        checksum: format!("{}  demo-v2.tar.gz\n", "0".repeat(64)),
        tarball,
        spool: fixture.spool.clone(),
        require_empty_spool: false,
    };

    let result = deploy::run(&fixture.config(Stack::Api, "demo"), &source).await;

    assert_eq!(fixture.current().as_deref(), Some("v1"), "current is unchanged");
    assert!(
        !fixture.root.join("releases/v2").exists(),
        "the release folder was not created"
    );
    let error = result.expect_err("a checksum that does not match stops the deploy");
    assert!(error.to_string().contains("checksum"), "error: {error}");
    assert!(!fixture.marker(), "no restart marker was written");
}

#[tokio::test]
async fn the_current_release_is_not_redeployed() {
    let fixture = Fixture::new();
    fixture.set_current("v1");
    let tarball = tarball(&[("demo", b"#!/bin/sh\n")]);
    let source = FakeSource {
        release: release("v1"),
        checksum: checksum_line(&tarball, "demo-v1.tar.gz"),
        tarball,
        spool: fixture.spool.clone(),
        require_empty_spool: false,
    };

    let outcome = deploy::run(&fixture.config(Stack::Api, "demo"), &source).await.unwrap();

    assert_eq!(outcome, Outcome::AlreadyCurrent);
    assert!(fixture.commands().is_empty(), "no step ran: {:?}", fixture.commands());
    assert!(!fixture.marker(), "no restart marker was written");
}

/// A stand-in program for a release tarball: it logs its name and arguments, like the
/// stand-ins on `PATH`.
fn logging_script(log: &Path) -> Vec<u8> {
    format!(
        "#!/bin/sh\nname=${{0##*/}}\nprintf '%s %s\\n' \"$name\" \"$*\" >> '{}'\n",
        log.display()
    )
    .into_bytes()
}

#[tokio::test]
async fn an_api_release_backs_up_migrates_and_switches() {
    let fixture = Fixture::new();
    fixture.set_current("v1");
    fixture.create_database("demo.db");
    let demo = logging_script(&fixture.log);
    let tarball = tarball(&[("demo", &demo)]);
    let source = FakeSource {
        release: release("v2"),
        checksum: checksum_line(&tarball, "demo-v2.tar.gz"),
        tarball,
        spool: fixture.spool.clone(),
        require_empty_spool: false,
    };

    let outcome = deploy::run(&fixture.config(Stack::Api, "demo"), &source).await.unwrap();

    assert_eq!(outcome, Outcome::Deployed("v2".to_owned()));
    let database_url = format!("sqlite:{}", fixture.root.join("data/demo.db").display());
    let backups = fixture.root.join("backups");
    assert_eq!(
        fixture.commands(),
        vec![
            format!("demo backup --database-url {database_url} --dir {}", backups.display()),
            format!("demo migrate --database-url {database_url}"),
        ]
    );
    assert_eq!(fixture.current().as_deref(), Some("v2"));
    assert!(fixture.marker(), "the unit restarts only when the marker exists");
}

#[tokio::test]
async fn a_first_api_release_creates_the_database() {
    let fixture = Fixture::new();
    fixture.set_current("v1");
    let demo = logging_script(&fixture.log);
    let tarball = tarball(&[("demo", &demo)]);
    let source = FakeSource {
        release: release("v2"),
        checksum: checksum_line(&tarball, "demo-v2.tar.gz"),
        tarball,
        spool: fixture.spool.clone(),
        require_empty_spool: false,
    };

    deploy::run(&fixture.config(Stack::Api, "demo"), &source).await.unwrap();

    let database = fixture.root.join("data/demo.db");
    assert_eq!(
        fixture.commands(),
        vec![format!(
            "demo migrate --database-url sqlite:{}?mode=rwc",
            database.display()
        )]
    );
    assert_eq!(fixture.current().as_deref(), Some("v2"));
}

/// A stand-in `python3` that makes the venv's `python` and `pip` into logging stand-ins too.
fn venv_stand_in(log: &Path) -> String {
    format!(
        r#"mkdir -p "$3/bin"
cat > "$3/bin/pip" <<'TOOL'
#!/bin/sh
name=${{0##*/}}
printf '%s %s\n' "$name" "$*" >> '{log}'
TOOL
cp "$3/bin/pip" "$3/bin/python"
chmod 755 "$3/bin/pip" "$3/bin/python"
"#,
        log = log.display()
    )
}

#[tokio::test]
async fn a_classic_release_copies_the_database_before_migrating() {
    let fixture = Fixture::new();
    fixture.set_current("v1");
    fixture.stand_in("python3", &venv_stand_in(&fixture.log));
    fixture.stand_in("sqlite3", "");
    fs::write(fixture.root.join(".env"), "SECRET_KEY=x\n").unwrap();
    let tarball = tarball(&[
        ("requirements.txt", b""),
        ("wheels/demo-1.0-py3-none-any.whl", b""),
        ("manage.py", b""),
    ]);
    let source = FakeSource {
        release: release("v2"),
        checksum: checksum_line(&tarball, "demo-v2.tar.gz"),
        tarball,
        spool: fixture.spool.clone(),
        require_empty_spool: false,
    };

    let outcome = deploy::run(&fixture.config(Stack::Classic, "demo"), &source)
        .await
        .unwrap();

    assert_eq!(outcome, Outcome::Deployed("v2".to_owned()));
    let release = fixture.root.join("releases/v2");
    let venv = release.join(".venv");
    let database = fixture.root.join("data/demo.sqlite3");
    let backup = fixture.root.join("backups/pre-v2.sqlite3");
    let commands = fixture.commands();
    assert_eq!(commands.len(), 5, "{commands:#?}");
    assert_eq!(commands[0], format!("python3 -m venv {}", venv.display()));
    assert_eq!(
        commands[1],
        format!(
            "pip install --no-index --find-links {} --require-hashes -r {}",
            release.join("wheels").display(),
            release.join("requirements.txt").display()
        )
    );
    assert_eq!(
        commands[2],
        format!("sqlite3 {} .backup {}", database.display(), backup.display())
    );
    assert_eq!(commands[3], "python manage.py migrate --noinput");
    assert_eq!(commands[4], "python manage.py collectstatic --noinput");
    assert_eq!(
        fs::read_link(release.join(".env")).unwrap(),
        fixture.root.join(".env"),
        "the release reads the app's own .env through a link"
    );
    assert_eq!(fixture.current().as_deref(), Some("v2"));
}

#[tokio::test]
async fn a_classic_release_without_an_env_file_changes_nothing() {
    let fixture = Fixture::new();
    fixture.set_current("v1");
    fixture.stand_in("python3", &venv_stand_in(&fixture.log));
    fixture.stand_in("sqlite3", "");
    let tarball = tarball(&[("requirements.txt", b""), ("manage.py", b"")]);
    let source = FakeSource {
        release: release("v2"),
        checksum: checksum_line(&tarball, "demo-v2.tar.gz"),
        tarball,
        spool: fixture.spool.clone(),
        require_empty_spool: false,
    };

    let error = deploy::run(&fixture.config(Stack::Classic, "demo"), &source)
        .await
        .expect_err("a Classic deploy needs the app's .env");

    let env = fixture.root.join(".env");
    assert!(error.to_string().contains(&env.display().to_string()), "error: {error}");
    assert!(fixture.commands().is_empty(), "no step ran: {:?}", fixture.commands());
    assert_eq!(fixture.current().as_deref(), Some("v1"), "current is unchanged");
    assert!(!fixture.marker(), "no restart marker was written");
}

#[tokio::test]
async fn an_seo_release_is_checked_before_the_switch() {
    let fixture = Fixture::new();
    fixture.set_current("v1");
    let working_folder = fixture.dir().join("seo-folder");
    let seen_current = fixture.dir().join("seo-current");
    let body = format!(
        "pwd > '{}'\nreadlink '{}' > '{}'\n",
        working_folder.display(),
        fixture.root.join("current").display(),
        seen_current.display()
    );
    fixture.stand_in("seo-forms", &body);
    let tarball = tarball(&[("public/index.html", b"<h1>demo</h1>"), ("forms.toml", b"")]);
    let source = FakeSource {
        release: release("v2"),
        checksum: checksum_line(&tarball, "demo-v2.tar.gz"),
        tarball,
        spool: fixture.spool.clone(),
        require_empty_spool: false,
    };

    let outcome = deploy::run(&fixture.config(Stack::Seo, "demo"), &source).await.unwrap();

    assert_eq!(outcome, Outcome::Deployed("v2".to_owned()));
    assert_eq!(
        fixture.commands(),
        vec!["seo-forms check --config forms.toml --site public/".to_owned()]
    );
    let release = fixture.root.join("releases/v2");
    assert_eq!(
        fs::read_to_string(&working_folder).unwrap().trim(),
        release.display().to_string(),
        "the check runs in the new release"
    );
    assert_eq!(
        fs::read_to_string(&seen_current).unwrap().trim(),
        "releases/v1",
        "the check ran before current moved"
    );
    assert_eq!(fixture.current().as_deref(), Some("v2"));
}

#[tokio::test]
async fn a_failed_migration_keeps_the_old_release() {
    let fixture = Fixture::new();
    fixture.set_current("v1");
    let demo = format!(
        "#!/bin/sh\nname=${{0##*/}}\nprintf '%s %s\\n' \"$name\" \"$*\" >> '{}'\n\
         if [ \"$1\" = migrate ]; then exit 1; fi\n",
        fixture.log.display()
    )
    .into_bytes();
    let tarball = tarball(&[("demo", &demo)]);
    let source = FakeSource {
        release: release("v2"),
        checksum: checksum_line(&tarball, "demo-v2.tar.gz"),
        tarball,
        spool: fixture.spool.clone(),
        require_empty_spool: false,
    };

    let error = deploy::run(&fixture.config(Stack::Api, "demo"), &source)
        .await
        .expect_err("a failing step stops the deploy");

    assert!(error.to_string().contains("migrate"), "error: {error}");
    assert_eq!(fixture.current().as_deref(), Some("v1"), "current is unchanged");
    assert!(!fixture.marker(), "no restart marker was written");
}

#[tokio::test]
async fn five_releases_are_kept() {
    let fixture = Fixture::new();
    let base = SystemTime::now() - Duration::from_secs(3600);
    for index in 1..=6 {
        let release = fixture.root.join("releases").join(format!("r{index}"));
        fs::create_dir_all(&release).unwrap();
        let modified = base + Duration::from_secs(index * 10);
        File::open(&release)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(modified))
            .unwrap();
    }
    fixture.set_current("r6");
    let demo = logging_script(&fixture.log);
    let tarball = tarball(&[("demo", &demo)]);
    let source = FakeSource {
        release: release("r7"),
        checksum: checksum_line(&tarball, "demo-r7.tar.gz"),
        tarball,
        spool: fixture.spool.clone(),
        require_empty_spool: false,
    };

    deploy::run(&fixture.config(Stack::Api, "demo"), &source).await.unwrap();

    let mut left: Vec<String> = fs::read_dir(fixture.root.join("releases"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    left.sort();
    assert_eq!(left, vec!["r3", "r4", "r5", "r6", "r7"]);
    assert_eq!(fixture.current().as_deref(), Some("r7"));
}
