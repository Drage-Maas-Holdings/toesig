//! `app add` and `app remove`: the commands a person runs as root to register a repo on this
//! server. `app add` writes the row, the app's spool folder, its root-owned GitHub token and
//! its systemd drop-in, then starts the deploy path unit. `app remove` undoes all of it.

use std::fs;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use clap::Args;

use crate::auth;
use crate::store::{App, AppName, AppRegistry, StoreError};

/// The folders `app add` and `app remove` write to. A server uses the defaults; a test points
/// them at a temporary folder.
#[derive(Debug, Clone, Args)]
pub struct Paths {
    /// Where each app's spool folder lives
    #[arg(long, env = "TOESIGHOUER_SPOOL", default_value = "/var/spool/toesighouer")]
    pub spool: PathBuf,
    /// Where each app's root-owned GitHub token lives
    #[arg(long, env = "TOESIGHOUER_ETC", default_value = "/etc/toesighouer")]
    pub etc: PathBuf,
    /// Where systemd's unit files live
    #[arg(long, env = "TOESIGHOUER_SYSTEMD_DIR", default_value = "/etc/systemd/system")]
    pub systemd: PathBuf,
}

/// Why `app add` or `app remove` stopped, and what the person should do next.
#[derive(Debug, thiserror::Error)]
pub enum AdminError {
    #[error("an app named {0} is already registered")]
    Duplicate(String),
    #[error("no app named {0} is registered")]
    NotRegistered(String),
    #[error("the account {0} does not exist")]
    UnknownAccount(String),
    #[error("cannot create a deploy token: {0}")]
    Token(String),
    #[error("the GitHub token file {0} is empty")]
    EmptyTokenFile(String),
    #[error("{what}: {source}")]
    Io {
        what: String,
        #[source]
        source: std::io::Error,
    },
    #[error("`systemctl {args}` failed")]
    Systemctl { args: String },
    #[error("{original}, and the clean-up failed too: {leftovers}")]
    RollbackFailed { original: String, leftovers: String },
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl AdminError {
    fn io(what: impl Into<String>, source: std::io::Error) -> Self {
        Self::Io {
            what: what.into(),
            source,
        }
    }

    /// The one line the command prints after the error, starting with "Next:".
    pub fn next_step(&self) -> String {
        match self {
            AdminError::Duplicate(_) | AdminError::NotRegistered(_) => {
                "run `toesighouer app list` to see the registered names".to_owned()
            }
            AdminError::UnknownAccount(_) => {
                "create the account first, then run `toesighouer app add` again".to_owned()
            }
            AdminError::Token(_) => "run the command again".to_owned(),
            AdminError::EmptyTokenFile(_) => {
                "put the repo's read-only GitHub token in the file and run the command again".to_owned()
            }
            AdminError::Io { .. } => {
                "fix the path or permission in the message above and run the command again".to_owned()
            }
            AdminError::Systemctl { .. } => "read the reason above, fix it, then run the command again".to_owned(),
            AdminError::RollbackFailed { .. } => {
                "remove the leftovers named above by hand, run `toesighouer app list`, then run the command again"
                    .to_owned()
            }
            AdminError::Store(_) => "check that the database is reachable, then run the command again".to_owned(),
        }
    }
}

/// Registers `app`, writes everything its deploy job needs and starts its path unit, then
/// returns the deploy token to show once. `systemctl` is the program to run: `systemctl` on a
/// server, and a stand-in script in tests. `service_account` owns the spool folder because it
/// writes the request files: `toesighouer` on a server.
pub async fn add<S: AppRegistry>(
    store: &S,
    paths: &Paths,
    app: &App,
    github_token_file: &Path,
    systemctl: &Path,
    service_account: &str,
) -> Result<String, AdminError> {
    if registered(store, &app.name).await? {
        return Err(AdminError::Duplicate(app.name.as_str().to_owned()));
    }
    let github_token = fs::read_to_string(github_token_file)
        .map_err(|error| AdminError::io(format!("cannot read {}", github_token_file.display()), error))?
        .trim()
        .to_owned();
    if github_token.is_empty() {
        return Err(AdminError::EmptyTokenFile(github_token_file.display().to_string()));
    }
    let (owner, _) = account_ids(service_account)?;
    let (_, group) = account_ids(app.account.as_str())?;
    let token = auth::new_token().map_err(|error| AdminError::Token(error.to_string()))?;
    store.add_app(app, auth::hash_token(&token)).await?;
    if let Err(error) = write_files(paths, app, &github_token, owner, group, systemctl) {
        // A failed add leaves nothing behind, including its row.
        let mut leftovers = Vec::new();
        if let Err(cleanup) = remove_files(paths, &app.name) {
            leftovers.push(cleanup.to_string());
        }
        if let Err(cleanup) = store.remove_app(&app.name).await {
            leftovers.push(format!("cannot remove the row: {cleanup}"));
        }
        if leftovers.is_empty() {
            return Err(error);
        }
        return Err(AdminError::RollbackFailed {
            original: error.to_string(),
            leftovers: leftovers.join("; "),
        });
    }
    Ok(token)
}

/// Removes the row and every file `add` wrote for it, then stops its path unit.
pub async fn remove<S: AppRegistry>(
    store: &S,
    paths: &Paths,
    name: &AppName,
    systemctl: &Path,
) -> Result<(), AdminError> {
    if !registered(store, name).await? {
        return Err(AdminError::NotRegistered(name.as_str().to_owned()));
    }
    systemctl_run(
        systemctl,
        &[
            "disable",
            "--now",
            &format!("toesighouer-deploy@{}.path", name.as_str()),
        ],
    )?;
    remove_files(paths, name)?;
    store.remove_app(name).await?;
    systemctl_run(systemctl, &["daemon-reload"])
}

/// Whether `name` is already registered.
async fn registered<S: AppRegistry>(store: &S, name: &AppName) -> Result<bool, StoreError> {
    Ok(store.list_apps().await?.iter().any(|app| &app.name == name))
}

/// Writes the spool folder, the GitHub token and the drop-in, then starts the path unit.
fn write_files(
    paths: &Paths,
    app: &App,
    github_token: &str,
    owner: u32,
    group: u32,
    systemctl: &Path,
) -> Result<(), AdminError> {
    let name = app.name.as_str();
    let spool = paths.spool.join(name);
    fs::create_dir_all(&spool).map_err(|error| AdminError::io(format!("cannot create {}", spool.display()), error))?;
    fs::set_permissions(&spool, fs::Permissions::from_mode(0o770))
        .map_err(|error| AdminError::io(format!("cannot set the mode of {}", spool.display()), error))?;
    std::os::unix::fs::chown(&spool, Some(owner), Some(group))
        .map_err(|error| AdminError::io(format!("cannot set the owner and group of {}", spool.display()), error))?;

    let etc = paths.etc.join(name);
    fs::create_dir_all(&etc).map_err(|error| AdminError::io(format!("cannot create {}", etc.display()), error))?;
    fs::set_permissions(&etc, fs::Permissions::from_mode(0o750))
        .map_err(|error| AdminError::io(format!("cannot set the mode of {}", etc.display()), error))?;
    write_private(&etc.join("github-token"), github_token)?;

    let drop_in = paths.systemd.join(format!("toesighouer-deploy@{name}.service.d"));
    fs::create_dir_all(&drop_in)
        .map_err(|error| AdminError::io(format!("cannot create {}", drop_in.display()), error))?;
    let drop_in = drop_in.join("app.conf");
    fs::write(&drop_in, drop_in_text(paths, app))
        .map_err(|error| AdminError::io(format!("cannot write {}", drop_in.display()), error))?;
    fs::set_permissions(&drop_in, fs::Permissions::from_mode(0o644))
        .map_err(|error| AdminError::io(format!("cannot set the mode of {}", drop_in.display()), error))?;

    systemctl_run(systemctl, &["daemon-reload"])?;
    systemctl_run(
        systemctl,
        &["enable", "--now", &format!("toesighouer-deploy@{name}.path")],
    )
}

/// Writes a root-only file, creating it with its mode so it is never world-readable.
fn write_private(path: &Path, contents: &str) -> Result<(), AdminError> {
    use std::os::unix::fs::OpenOptionsExt;

    let what = format!("cannot write {}", path.display());
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)
        .map_err(|error| AdminError::io(what.clone(), error))?;
    file.write_all(contents.as_bytes())
        .map_err(|error| AdminError::io(what.clone(), error))?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
        .map_err(|error| AdminError::io(format!("cannot set the mode of {}", path.display()), error))
}

/// The per-app drop-in: the account the deploy runs as and the settings it reads.
fn drop_in_text(paths: &Paths, app: &App) -> String {
    format!(
        "[Service]\n\
         User={account}\n\
         Environment=TOESIGHOUER_ACCOUNT={account}\n\
         Environment=TOESIGHOUER_APP={name}\n\
         Environment=TOESIGHOUER_REPO={repo}\n\
         Environment=TOESIGHOUER_STACK={stack}\n\
         Environment=TOESIGHOUER_APP_ROOT={root}\n\
         Environment=TOESIGHOUER_UNIT={unit}\n\
         Environment=TOESIGHOUER_SPOOL={spool}\n",
        account = app.account.as_str(),
        name = app.name.as_str(),
        repo = app.repo.as_str(),
        stack = app.stack.as_str(),
        root = app.root.as_str(),
        unit = app.unit.as_str(),
        spool = paths.spool.display(),
    )
}

/// The uid and gid of a Linux account, from `getent passwd`.
fn account_ids(account: &str) -> Result<(u32, u32), AdminError> {
    let output = Command::new("getent")
        .args(["passwd", account])
        .output()
        .map_err(|error| AdminError::io("cannot run getent", error))?;
    if !output.status.success() {
        return Err(AdminError::UnknownAccount(account.to_owned()));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let fields: Vec<&str> = text.trim_end().split(':').collect();
    match (
        fields.get(2).and_then(|value| value.parse().ok()),
        fields.get(3).and_then(|value| value.parse().ok()),
    ) {
        (Some(uid), Some(gid)) => Ok((uid, gid)),
        _ => Err(AdminError::UnknownAccount(account.to_owned())),
    }
}

/// Runs systemctl with `args`, or the stand-in script the tests put in its place.
fn systemctl_run(systemctl: &Path, args: &[&str]) -> Result<(), AdminError> {
    let status = Command::new(systemctl)
        .args(args)
        .status()
        .map_err(|error| AdminError::io(format!("cannot run {}", systemctl.display()), error))?;
    if status.success() {
        Ok(())
    } else {
        Err(AdminError::Systemctl { args: args.join(" ") })
    }
}

/// Deletes the files `app add` writes. A file that is already gone is fine. Any other failure
/// stops the removal and names the path that stayed behind.
fn remove_files(paths: &Paths, name: &AppName) -> Result<(), AdminError> {
    let folders = [
        paths
            .systemd
            .join(format!("toesighouer-deploy@{}.service.d", name.as_str())),
        paths.etc.join(name.as_str()),
        paths.spool.join(name.as_str()),
    ];
    for folder in folders {
        match fs::remove_dir_all(&folder) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(AdminError::io(format!("cannot delete {}", folder.display()), error)),
        }
    }
    Ok(())
}
