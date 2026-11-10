//! Release folders on the server: unpack a tarball into `<root>/releases/<tag>/`.
//! `deploy` and `upgrade` both use these functions.

use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};

/// How many release folders a deploy or an upgrade leaves on the server, so a rollback has
/// somewhere to go.
pub const RELEASES_KEPT: usize = 5;

/// The file a successful deploy or upgrade leaves in its runtime folder, so the unit's
/// `ExecStartPost=+` line knows to restart. `deploy/toesighouer-deploy@.service` and
/// `deploy/toesighouer-upgrade.service` repeat this name.
pub const SWITCHED_MARKER: &str = "switched";

/// Why a release folder could not be made.
#[derive(Debug, thiserror::Error)]
pub enum ReleaseError {
    #[error("{0:?} is not a safe folder name for a release")]
    Tag(String),
    #[error("the checksum file {0} does not hold a sha256sum line")]
    ChecksumFormat(String),
    #[error("the checksum does not match: the file says {expected}, the tarball is {actual}")]
    Checksum { expected: String, actual: String },
    #[error("cannot {what}: {source}")]
    Io {
        what: String,
        #[source]
        source: std::io::Error,
    },
}

impl ReleaseError {
    fn io(what: impl Into<String>, source: std::io::Error) -> Self {
        Self::Io {
            what: what.into(),
            source,
        }
    }
}

/// Checks `tarball` against the `sha256sum` line in `checksum_file`. The file's name field is
/// ignored: the release API names the asset, and only the hash matters.
pub fn verify(tarball: &Path, checksum_file: &Path) -> Result<(), ReleaseError> {
    let text = fs::read_to_string(checksum_file)
        .map_err(|error| ReleaseError::io(format!("read {}", checksum_file.display()), error))?;
    let expected = match text.split_whitespace().next() {
        Some(line) if line.len() == 64 && line.chars().all(|character| character.is_ascii_hexdigit()) => line,
        _ => return Err(ReleaseError::ChecksumFormat(checksum_file.display().to_string())),
    };
    let actual = sha256_hex(tarball)?;
    if actual.eq_ignore_ascii_case(expected) {
        Ok(())
    } else {
        Err(ReleaseError::Checksum {
            expected: expected.to_owned(),
            actual,
        })
    }
}

/// The SHA-256 of `path`, as 64 lowercase hex characters.
fn sha256_hex(path: &Path) -> Result<String, ReleaseError> {
    let mut file = File::open(path).map_err(|error| ReleaseError::io(format!("open {}", path.display()), error))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| ReleaseError::io(format!("read {}", path.display()), error))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(crate::auth::hex(&hasher.finalize()))
}

/// The tag `current` points at, if it points at a release folder.
pub fn current_tag(root: &Path) -> Option<String> {
    let target = fs::read_link(root.join("current")).ok()?;
    target.file_name()?.to_str().map(str::to_owned)
}

/// Points `current` at `releases/<tag>`. The new link is made beside it and renamed over the
/// old one, so a reader never sees a missing or half-made `current`.
pub fn switch(root: &Path, tag: &str) -> Result<(), ReleaseError> {
    check_tag(tag)?;
    let next = root.join("current.new");
    match fs::remove_file(&next) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(ReleaseError::io(format!("remove {}", next.display()), error)),
    }
    std::os::unix::fs::symlink(Path::new("releases").join(tag), &next)
        .map_err(|error| ReleaseError::io(format!("link {}", next.display()), error))?;
    fs::rename(&next, root.join("current"))
        .map_err(|error| ReleaseError::io(format!("rename {} to current", next.display()), error))
}

/// Finishes a release: points `current` at `tag`, prunes to `RELEASES_KEPT` folders, then writes
/// the marker in `runtime`. The switch comes first, so the prune always sees the new `current`.
pub fn switch_and_mark(root: &Path, tag: &str, runtime: &Path) -> Result<(), ReleaseError> {
    switch(root, tag)?;
    prune(root, RELEASES_KEPT)?;
    let marker = runtime.join(SWITCHED_MARKER);
    fs::write(&marker, b"").map_err(|error| ReleaseError::io(format!("write {}", marker.display()), error))
}

/// Removes the oldest release folders, keeping the newest `keep` and always `current`'s
/// target, so a rollback never loses the release it points at.
pub fn prune(root: &Path, keep: usize) -> Result<(), ReleaseError> {
    let releases = root.join("releases");
    let entries = match fs::read_dir(&releases) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(ReleaseError::io(format!("read {}", releases.display()), error)),
    };
    let mut folders: Vec<(String, std::time::SystemTime)> = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| ReleaseError::io(format!("read {}", releases.display()), error))?;
        let file_type = entry
            .file_type()
            .map_err(|error| ReleaseError::io(format!("read {}", entry.path().display()), error))?;
        if !file_type.is_dir() {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
        folders.push((entry.file_name().to_string_lossy().into_owned(), modified));
    }
    folders.sort_by_key(|left| std::cmp::Reverse(left.1));
    let mut protected: Vec<String> = folders.iter().take(keep).map(|(tag, _)| tag.clone()).collect();
    if let Some(current) = current_tag(root) {
        protected.push(current);
    }
    for (tag, _) in &folders {
        if protected.contains(tag) {
            continue;
        }
        let path = releases.join(tag);
        fs::remove_dir_all(&path).map_err(|error| ReleaseError::io(format!("remove {}", path.display()), error))?;
    }
    Ok(())
}

/// Unpacks `tarball` into `<root>/releases/<tag>/` and returns that folder. A folder left by
/// an earlier failed run is replaced, so the release starts clean.
pub fn unpack(tarball: &Path, root: &Path, tag: &str) -> Result<PathBuf, ReleaseError> {
    check_tag(tag)?;
    let release = root.join("releases").join(tag);
    match fs::remove_dir_all(&release) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(ReleaseError::io(format!("remove {}", release.display()), error)),
    }
    fs::create_dir_all(&release).map_err(|error| ReleaseError::io(format!("create {}", release.display()), error))?;
    // The deploy jobs run as each app's account and execute this binary, so every app account
    // must be able to traverse the release folder. The database, backups and inbox stay private.
    fs::set_permissions(&release, fs::Permissions::from_mode(0o755))
        .map_err(|error| ReleaseError::io(format!("set the mode of {}", release.display()), error))?;
    let file = File::open(tarball).map_err(|error| ReleaseError::io(format!("open {}", tarball.display()), error))?;
    let mut archive = tar::Archive::new(GzDecoder::new(BufReader::new(file)));
    archive.unpack(&release).map_err(|error| {
        ReleaseError::io(
            format!("unpack {} into {}", tarball.display(), release.display()),
            error,
        )
    })?;
    Ok(release)
}

/// A release tag becomes a folder name, so it may hold only letters, digits, `.`, `_` and `-`,
/// and never reach outside `releases/`.
pub fn check_tag(tag: &str) -> Result<(), ReleaseError> {
    let safe = !tag.is_empty()
        && tag != "."
        && tag != ".."
        && tag
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-'));
    if safe {
        Ok(())
    } else {
        Err(ReleaseError::Tag(tag.to_owned()))
    }
}
