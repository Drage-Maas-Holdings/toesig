//! The deploy job: `toesighouer deploy <app>` runs once for each request file the webhook
//! spooled, as the app's account. It fetches the repo's latest release, checks it, unpacks it,
//! runs the stack's steps, points `current` at the new release and leaves the restart to the
//! unit's `ExecStartPost=+` line.

use std::ffi::OsString;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::releases::{self, ReleaseError};
use crate::store::{AppName, AppRoot, RepoSlug, Stack};

/// The GitHub release a deploy installs: its tag, and the API URLs of its tarball and the
/// `sha256sum` file beside it.
#[derive(Debug, Clone)]
pub struct Release {
    pub tag: String,
    pub tarball: String,
    pub checksum: String,
}

/// Where a deploy gets its release from. Production uses `github::GitHub`; the tests use an
/// in-process source, so no test reaches GitHub.
pub trait ReleaseSource {
    /// The repo's latest release.
    fn latest(&self, repo: &str) -> impl Future<Output = Result<Release, DeployError>> + Send;

    /// Writes the asset at `url` to `dest`.
    fn download(&self, url: &str, dest: &Path) -> impl Future<Output = Result<(), DeployError>> + Send;
}

/// Everything one deploy needs, from the drop-in's environment. `spool` is the app's own
/// folder, and `path` is the `PATH` the stack's commands run with.
#[derive(Debug, Clone)]
pub struct Config {
    pub app: AppName,
    pub repo: RepoSlug,
    pub stack: Stack,
    pub root: AppRoot,
    pub spool: PathBuf,
    pub runtime: PathBuf,
    pub path: OsString,
}

/// What a run did, so the caller can say so.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Deployed(String),
    AlreadyCurrent,
}

/// Why a deploy stopped. A failure leaves `current` where it was and writes no `switched`
/// marker.
#[derive(Debug, thiserror::Error)]
pub enum DeployError {
    #[error("{0}")]
    Source(String),
    #[error(transparent)]
    Release(#[from] ReleaseError),
    #[error("cannot {what}: {source}")]
    Io {
        what: String,
        #[source]
        source: std::io::Error,
    },
    #[error("the Classic app's settings file {} does not exist", .0.display())]
    MissingEnv(PathBuf),
    #[error("the {step} step failed: {status}")]
    Step {
        step: String,
        status: std::process::ExitStatus,
    },
}

impl DeployError {
    pub(crate) fn io(what: impl Into<String>, source: std::io::Error) -> Self {
        Self::Io {
            what: what.into(),
            source,
        }
    }

    /// The one line the command prints after the error, starting with what to do next.
    pub fn next_step(&self) -> String {
        match self {
            DeployError::MissingEnv(path) => format!(
                "create {} with the app's SECRET_KEY and SQLITE_PATH, mode 0600, as the app's account, then call the webhook again",
                path.display()
            ),
            DeployError::Step { .. } => "read the step's output above, fix it, then call the webhook again".to_owned(),
            DeployError::Release(ReleaseError::Checksum { .. }) => {
                "check the release's checksum file in its repo, then call the webhook again".to_owned()
            }
            DeployError::Release(ReleaseError::Tag(_)) => {
                "tag the release with a plain version such as v1.2.3, then call the webhook again".to_owned()
            }
            DeployError::Source(_) | DeployError::Release(ReleaseError::ChecksumFormat(_)) => {
                "check the repo's GitHub token and the release's assets, then call the webhook again".to_owned()
            }
            DeployError::Io { .. } | DeployError::Release(ReleaseError::Io { .. }) => {
                "fix the path or permission in the message above, then call the webhook again".to_owned()
            }
        }
    }
}

/// Runs one deploy for `config`. It clears the spool first, so overlapping webhook calls
/// collapse into this one run.
pub async fn run(config: &Config, source: &impl ReleaseSource) -> Result<Outcome, DeployError> {
    clear_spool(&config.spool)?;
    let release = source.latest(config.repo.as_str()).await?;
    // The tag names folders and files below the app's root, so check it before it is used.
    releases::check_tag(&release.tag)?;
    if releases::current_tag(config.root.as_path()).as_deref() == Some(release.tag.as_str()) {
        tracing::info!("{} is already current", release.tag);
        return Ok(Outcome::AlreadyCurrent);
    }
    let tarball = config.runtime.join(format!("{}.tar.gz", release.tag));
    let checksum = config.runtime.join(format!("{}.tar.gz.sha256", release.tag));
    source.download(&release.tarball, &tarball).await?;
    source.download(&release.checksum, &checksum).await?;
    releases::verify(&tarball, &checksum)?;
    let release_dir = releases::unpack(&tarball, config.root.as_path(), &release.tag)?;
    if config.stack == Stack::Classic {
        link_env_file(config.root.as_path(), &release_dir)?;
    }
    for step in &steps_for(config, &release_dir, &release.tag) {
        run_step(config, step)?;
    }
    releases::switch_and_mark(config.root.as_path(), &release.tag, &config.runtime)?;
    Ok(Outcome::Deployed(release.tag))
}

/// Classic only: Classic settings read `BASE_DIR / '.env'`, and a new release folder has none.
/// Links it to the app's own `<root>/.env`, which the app's service reads through `current`. A
/// missing file stops the deploy before any step runs.
fn link_env_file(root: &Path, release: &Path) -> Result<(), DeployError> {
    let env = root.join(".env");
    if !env.is_file() {
        return Err(DeployError::MissingEnv(env));
    }
    let link = release.join(".env");
    std::os::unix::fs::symlink(&env, &link)
        .map_err(|error| DeployError::io(format!("link {} to {}", link.display(), env.display()), error))
}

/// One program a deploy runs, in the release folder or from `PATH`.
struct Step {
    label: &'static str,
    program: PathBuf,
    args: Vec<OsString>,
    dir: Option<PathBuf>,
}

/// The steps the app's stack runs after unpacking, in order.
fn steps_for(config: &Config, release: &Path, tag: &str) -> Vec<Step> {
    match config.stack {
        Stack::Api => api_steps(config, release),
        Stack::Classic => classic_steps(config, release, tag),
        Stack::Seo => seo_steps(release),
    }
}

/// The Standalone API steps: the app's own `backup`, then its `migrate`. The first deploy has
/// no database to back up, so it runs `migrate` alone, with `mode=rwc` to create the file.
fn api_steps(config: &Config, release: &Path) -> Vec<Step> {
    let name = config.app.as_str();
    let database = config.root.as_path().join("data").join(format!("{name}.db"));
    let program = release.join(name);
    let first_deploy = !database.exists();
    let database_url = if first_deploy {
        format!("sqlite:{}?mode=rwc", database.display())
    } else {
        format!("sqlite:{}", database.display())
    };
    let migrate = Step {
        label: "migrate",
        program: program.clone(),
        args: vec![
            OsString::from("migrate"),
            OsString::from("--database-url"),
            OsString::from(&database_url),
        ],
        dir: None,
    };
    if first_deploy {
        return vec![migrate];
    }
    vec![
        Step {
            label: "backup",
            program,
            args: vec![
                OsString::from("backup"),
                OsString::from("--database-url"),
                OsString::from(&database_url),
                OsString::from("--dir"),
                config.root.as_path().join("backups").into_os_string(),
            ],
            dir: None,
        },
        migrate,
    ]
}

/// The SEO steps: `seo-forms check` on the new release, in the release folder.
fn seo_steps(release: &Path) -> Vec<Step> {
    vec![Step {
        label: "seo-forms check",
        program: PathBuf::from("seo-forms"),
        args: vec![
            OsString::from("check"),
            OsString::from("--config"),
            OsString::from("forms.toml"),
            OsString::from("--site"),
            OsString::from("public/"),
        ],
        dir: Some(release.to_path_buf()),
    }]
}

/// The Classic steps: a venv from the hashed wheels, a copy of the database, `migrate`,
/// then `collectstatic`.
fn classic_steps(config: &Config, release: &Path, tag: &str) -> Vec<Step> {
    let venv = release.join(".venv");
    let database = config
        .root
        .as_path()
        .join("data")
        .join(format!("{}.sqlite3", config.app.as_str()));
    let backup = config.root.as_path().join("backups").join(format!("pre-{tag}.sqlite3"));
    vec![
        Step {
            label: "venv",
            program: PathBuf::from("python3"),
            args: vec![
                OsString::from("-m"),
                OsString::from("venv"),
                venv.clone().into_os_string(),
            ],
            dir: None,
        },
        Step {
            label: "pip install",
            program: venv.join("bin/pip"),
            args: vec![
                OsString::from("install"),
                OsString::from("--no-index"),
                OsString::from("--find-links"),
                release.join("wheels").into_os_string(),
                OsString::from("--require-hashes"),
                OsString::from("-r"),
                release.join("requirements.txt").into_os_string(),
            ],
            dir: Some(release.to_path_buf()),
        },
        Step {
            label: "database backup",
            program: PathBuf::from("sqlite3"),
            args: vec![
                database.into_os_string(),
                OsString::from(".backup"),
                backup.into_os_string(),
            ],
            dir: None,
        },
        Step {
            label: "migrate",
            program: venv.join("bin/python"),
            args: vec![
                OsString::from("manage.py"),
                OsString::from("migrate"),
                OsString::from("--noinput"),
            ],
            dir: Some(release.to_path_buf()),
        },
        Step {
            label: "collectstatic",
            program: venv.join("bin/python"),
            args: vec![
                OsString::from("manage.py"),
                OsString::from("collectstatic"),
                OsString::from("--noinput"),
            ],
            dir: Some(release.to_path_buf()),
        },
    ]
}

/// Runs one step as the app's account, with the deploy's `PATH`.
fn run_step(config: &Config, step: &Step) -> Result<(), DeployError> {
    let mut command = Command::new(&step.program);
    command.args(&step.args).env("PATH", &config.path);
    if let Some(dir) = &step.dir {
        command.current_dir(dir);
    }
    let status = command
        .status()
        .map_err(|error| DeployError::io(format!("run the {} step", step.label), error))?;
    if status.success() {
        Ok(())
    } else {
        Err(DeployError::Step {
            step: step.label.to_owned(),
            status,
        })
    }
}

/// Deletes every request file the webhook spooled for this app.
fn clear_spool(spool: &Path) -> Result<(), DeployError> {
    let entries = match std::fs::read_dir(spool) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(DeployError::io(format!("read {}", spool.display()), error)),
    };
    for entry in entries {
        let entry = entry.map_err(|error| DeployError::io(format!("read {}", spool.display()), error))?;
        let path = entry.path();
        if entry
            .file_type()
            .map_err(|error| DeployError::io(format!("read {}", path.display()), error))?
            .is_file()
        {
            std::fs::remove_file(&path)
                .map_err(|error| DeployError::io(format!("remove {}", path.display()), error))?;
        }
    }
    Ok(())
}
