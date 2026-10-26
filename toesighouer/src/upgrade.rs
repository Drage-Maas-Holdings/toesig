//! `toesighouer upgrade`: an upgrade from the inbox. A person copies a release tarball and its
//! `sha256sum` file into `<root>/upgrade/`; the path unit starts this command, which checks the
//! checksum, unpacks the release, runs the new binary's `backup` then `migrate`, points
//! `current` at it and leaves the restart to the unit's `ExecStartPost=+` line.

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::releases::{self, ReleaseError};

/// How many release folders an upgrade leaves on the server, so a rollback has somewhere to go.
const RELEASES_KEPT: usize = 5;

/// The folders an upgrade reads and writes. A server uses `/srv/toesighouer` and systemd's
/// runtime folder; a test points them at a temporary folder.
#[derive(Debug, Clone)]
pub struct UpgradePaths {
    /// The root, holding `releases/`, `data/`, `backups/`, `upgrade/` and `current`.
    pub root: PathBuf,
    /// The inbox the path unit watches, usually `<root>/upgrade`.
    pub inbox: PathBuf,
    /// systemd's runtime folder, where the `switched` marker goes.
    pub runtime: PathBuf,
}

/// Why an upgrade stopped. A failure leaves `current` where it was and writes no `switched`
/// marker.
#[derive(Debug, thiserror::Error)]
pub enum UpgradeError {
    #[error("the inbox {} holds no release tarball", .0.display())]
    NoTarball(PathBuf),
    #[error("the inbox {} holds no checksum file for {}", .0.display(), .1.display())]
    NoChecksum(PathBuf, PathBuf),
    #[error("the inbox {} holds more than one release tarball; drop in one release at a time", .0.display())]
    Ambiguous(PathBuf),
    #[error("the {step} step failed: {status}")]
    Step {
        step: String,
        status: std::process::ExitStatus,
    },
    #[error(transparent)]
    Release(#[from] ReleaseError),
    #[error("cannot {what}: {source}")]
    Io {
        what: String,
        #[source]
        source: std::io::Error,
    },
}

impl UpgradeError {
    fn io(what: impl Into<String>, source: std::io::Error) -> Self {
        Self::Io {
            what: what.into(),
            source,
        }
    }

    /// The one line the command prints after the error, starting with what to do next.
    pub fn next_step(&self) -> String {
        match self {
            UpgradeError::NoTarball(_) | UpgradeError::NoChecksum(_, _) => {
                "copy the release tarball and its .sha256 file into the upgrade inbox together, then try again"
                    .to_owned()
            }
            UpgradeError::Ambiguous(_) => {
                "remove all but one release tarball and its .sha256 file from the upgrade inbox, then try again"
                    .to_owned()
            }
            UpgradeError::Release(ReleaseError::Checksum { .. }) => {
                "check the release's checksum file in its repo, then copy the pair into the upgrade inbox again"
                    .to_owned()
            }
            UpgradeError::Release(ReleaseError::Tag(_)) => {
                "name the tarball toesighouer-v<version>.tar.gz, then copy it into the upgrade inbox again".to_owned()
            }
            UpgradeError::Step { .. } => {
                "read the step's output above, fix it, then copy the pair into the upgrade inbox again".to_owned()
            }
            UpgradeError::Release(ReleaseError::ChecksumFormat(_) | ReleaseError::Io { .. })
            | UpgradeError::Io { .. } => {
                "fix the path or permission in the message above, then copy the pair into the upgrade inbox again"
                    .to_owned()
            }
        }
    }
}

/// Installs the release in the inbox and returns its tag. The inbox is emptied whatever
/// happens, so the path unit does not start the same files again.
pub fn run(paths: &UpgradePaths) -> Result<String, UpgradeError> {
    let result = upgrade(paths);
    let cleared = clear_inbox(&paths.inbox);
    match (result, cleared) {
        (Ok(tag), Ok(())) => Ok(tag),
        (Ok(_), Err(error)) => Err(error),
        (Err(error), _) => Err(error),
    }
}

/// The upgrade itself, before the inbox is emptied.
fn upgrade(paths: &UpgradePaths) -> Result<String, UpgradeError> {
    let (tarball, checksum) = inbox_release(&paths.inbox)?;
    let tag = tag_for(&tarball)?;
    releases::verify(&tarball, &checksum)?;
    let release = releases::unpack(&tarball, &paths.root, &tag)?;
    let binary = release.join("toesighouer");
    run_step(&binary, "backup")?;
    run_step(&binary, "migrate")?;
    releases::switch(&paths.root, &tag)?;
    releases::prune(&paths.root, RELEASES_KEPT)?;
    let marker = paths.runtime.join("switched");
    fs::write(&marker, b"").map_err(|error| UpgradeError::io(format!("write {}", marker.display()), error))?;
    Ok(tag)
}

/// The one tarball in the inbox and its checksum file.
fn inbox_release(inbox: &Path) -> Result<(PathBuf, PathBuf), UpgradeError> {
    let entries = fs::read_dir(inbox).map_err(|error| UpgradeError::io(format!("read {}", inbox.display()), error))?;
    let mut tarballs = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| UpgradeError::io(format!("read {}", inbox.display()), error))?;
        let path = entry.path();
        if path
            .file_name()
            .and_then(OsStr::to_str)
            .is_some_and(|name| name.ends_with(".tar.gz"))
        {
            tarballs.push(path);
        }
    }
    let tarball = match tarballs.len() {
        0 => return Err(UpgradeError::NoTarball(inbox.to_path_buf())),
        1 => tarballs.remove(0),
        _ => return Err(UpgradeError::Ambiguous(inbox.to_path_buf())),
    };
    let checksum = checksum_for(&tarball)?;
    Ok((tarball, checksum))
}

/// The checksum file beside a tarball: the tarball's name with `.sha256` after it.
fn checksum_for(tarball: &Path) -> Result<PathBuf, UpgradeError> {
    let name = tarball.file_name().and_then(OsStr::to_str).ok_or_else(|| {
        UpgradeError::NoChecksum(tarball.parent().unwrap_or(tarball).to_path_buf(), tarball.to_path_buf())
    })?;
    let checksum = tarball.with_file_name(format!("{name}.sha256"));
    if checksum.is_file() {
        Ok(checksum)
    } else {
        Err(UpgradeError::NoChecksum(
            tarball.parent().unwrap_or(tarball).to_path_buf(),
            tarball.to_path_buf(),
        ))
    }
}

/// The release tag a tarball carries: its file name without `.tar.gz`, keeping the
/// `toesighouer-` prefix so the folder matches the GitHub release tag.
fn tag_for(tarball: &Path) -> Result<String, UpgradeError> {
    let name = tarball
        .file_name()
        .and_then(OsStr::to_str)
        .ok_or_else(|| UpgradeError::NoTarball(tarball.to_path_buf()))?;
    let tag = name
        .strip_suffix(".tar.gz")
        .ok_or_else(|| UpgradeError::NoTarball(tarball.to_path_buf()))?;
    releases::check_tag(tag)?;
    Ok(tag.to_owned())
}

/// Runs one command of the new binary, with the environment the unit passes in.
fn run_step(binary: &Path, step: &str) -> Result<(), UpgradeError> {
    let status = Command::new(binary)
        .arg(step)
        .status()
        .map_err(|error| UpgradeError::io(format!("run the {} step", step), error))?;
    if status.success() {
        Ok(())
    } else {
        Err(UpgradeError::Step {
            step: step.to_owned(),
            status,
        })
    }
}

/// Deletes everything in the inbox, ignoring an inbox that is not there.
fn clear_inbox(inbox: &Path) -> Result<(), UpgradeError> {
    let entries = match fs::read_dir(inbox) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(UpgradeError::io(format!("read {}", inbox.display()), error)),
    };
    for entry in entries {
        let entry = entry.map_err(|error| UpgradeError::io(format!("read {}", inbox.display()), error))?;
        let path = entry.path();
        let removed = if entry
            .file_type()
            .map_err(|error| UpgradeError::io(format!("read {}", path.display()), error))?
            .is_dir()
        {
            fs::remove_dir_all(&path)
        } else {
            fs::remove_file(&path)
        };
        removed.map_err(|error| UpgradeError::io(format!("remove {}", path.display()), error))?;
    }
    Ok(())
}
