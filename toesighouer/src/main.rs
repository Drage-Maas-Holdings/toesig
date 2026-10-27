//! The command line: `serve`, `migrate`, `backup`, `openapi` and `app`. This is the only file
//! that picks a storage adapter, and the only one that adds the next step to an error.

use std::io::{IsTerminal, Read};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{ExitCode, Stdio};
use std::str::FromStr;

use anyhow::Context;
use clap::{Args, Parser, Subcommand};
use tracing_subscriber::EnvFilter;
use utoipa::OpenApi;

use toesighouer::admin::{self, AdminError, Paths};
use toesighouer::api::{self, ApiDoc};
use toesighouer::auth;
use toesighouer::deploy;
use toesighouer::github;
use toesighouer::status;
use toesighouer::store::{
    AccountName, App, AppName, AppRegistry, AppRoot, RepoSlug, Stack, StoreError, TokenHash, UnitName,
};
use toesighouer::upgrade;

/// The program that manages systemd units, and the stand-in a test puts in its place.
const SYSTEMCTL: &str = "systemctl";
/// The account Toesighouer runs as. It owns each app's spool folder because it writes the
/// request files.
const SERVICE_ACCOUNT: &str = "toesighouer";

#[cfg(not(feature = "sqlite"))]
compile_error!("enable a storage adapter feature, such as `sqlite`");

#[cfg(feature = "sqlite")]
use toesighouer::store::sqlite::SqliteStore as AppStore;

#[derive(Parser)]
#[command(
    version,
    about = "toesighouer API",
    after_help = "Example:\n  toesighouer app list --json"
)]
struct Cli {
    /// The database as a sqlx URL, such as sqlite:/srv/toesighouer/data/toesighouer.db
    #[arg(long, env = "DATABASE_URL", global = true)]
    database_url: Option<String>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Serve the API on LISTEN: host:port, or unix:/path/to.sock behind Caddy
    #[command(after_help = "Example:\n  toesighouer serve --listen 127.0.0.1:8104")]
    Serve {
        #[arg(long, env = "LISTEN")]
        listen: String,
        /// Where each app's spool folder lives
        #[arg(long, env = "TOESIGHOUER_SPOOL", default_value = "/var/spool/toesighouer")]
        spool: PathBuf,
    },
    /// Apply the migrations the binary carries
    #[command(after_help = "Example:\n  toesighouer migrate")]
    Migrate,
    /// Copy the database into BACKUP_DIR and keep the newest KEEP copies
    #[command(after_help = "Example:\n  toesighouer backup --dir /srv/toesighouer/backups --keep 14")]
    Backup {
        #[arg(long, env = "BACKUP_DIR")]
        dir: PathBuf,
        #[arg(long, default_value_t = 14)]
        keep: usize,
    },
    /// Run one deploy for APP from the settings its systemd unit passes in
    #[command(after_help = "Example:\n  toesighouer deploy demo")]
    Deploy {
        /// The app's name, as `app add` registered it
        app: AppName,
    },
    /// Install the release in the upgrade inbox, then back up, migrate and switch to it
    #[command(after_help = "Example:\n  toesighouer upgrade")]
    Upgrade {
        /// The root holding releases/, data/, backups/ and the upgrade inbox
        #[arg(long, env = "TOESIGHOUER_ROOT", default_value = "/srv/toesighouer")]
        root: PathBuf,
    },
    /// Print the release current points at and how many apps are registered
    #[command(after_help = "Example:\n  toesighouer status --json")]
    Status {
        /// The root holding the releases folder and the current link
        #[arg(long, env = "TOESIGHOUER_ROOT", default_value = "/srv/toesighouer")]
        root: PathBuf,
        /// Print the status as JSON
        #[arg(long)]
        json: bool,
    },
    /// Print the OpenAPI document
    #[command(after_help = "Example:\n  toesighouer openapi > openapi.json")]
    Openapi,
    /// Register, list and remove the apps on this server
    #[command(after_help = "Example:\n  toesighouer app list --json")]
    App {
        #[command(subcommand)]
        command: AppCommand,
    },
    /// The store calls `app` runs as the toesighouer account when root runs it
    #[command(hide = true)]
    Store {
        #[command(subcommand)]
        command: StoreCommand,
    },
}

#[derive(Subcommand)]
enum AppCommand {
    /// Register an app, print its deploy token once and start its deploy path unit
    #[command(
        after_help = "Example:\n  toesighouer app add --name demo --repo Drage-Maas-Holdings/demo \\\n    --account deploy --stack api --root /srv/demo --unit demo.service \\\n    --github-token-file github-token"
    )]
    Add(AddArgs),
    /// Remove an app and every file `app add` wrote for it
    #[command(after_help = "Example:\n  toesighouer app remove demo")]
    Remove {
        /// The app's name
        name: AppName,
        #[command(flatten)]
        paths: Paths,
    },
    /// List every registered app
    #[command(after_help = "Example:\n  toesighouer app list --json")]
    List {
        /// Print the apps as JSON
        #[arg(long)]
        json: bool,
    },
}

/// The hidden commands the `toesighouer` account runs on root's behalf, so root never opens the
/// database and no `-wal` or `-shm` file belongs to root.
#[derive(Subcommand)]
enum StoreCommand {
    /// Write an app row as the toesighouer account, so no database file belongs to root
    Add(StoreAddArgs),
    /// Delete an app row as the toesighouer account, so no database file belongs to root
    Remove {
        /// The app's name
        #[arg(long)]
        name: AppName,
    },
    /// List the apps as the toesighouer account, so root never opens the database
    List {
        /// Print the apps as JSON
        #[arg(long)]
        json: bool,
    },
}

/// What `app add` takes from the person who runs it.
#[derive(Args)]
struct AddArgs {
    #[command(flatten)]
    fields: AppFields,
    /// The file holding the repo's read-only GitHub token
    #[arg(long)]
    github_token_file: PathBuf,
    #[command(flatten)]
    paths: Paths,
}

/// The fields that describe an app, shared by `app add` and the hidden `store add`.
#[derive(Args)]
struct AppFields {
    /// The app's name, which is also its spool folder
    #[arg(long)]
    name: AppName,
    /// The GitHub repo, such as Drage-Maas-Holdings/demo
    #[arg(long)]
    repo: RepoSlug,
    /// The Linux account the app's deploy job runs as
    #[arg(long)]
    account: AccountName,
    /// The stack whose steps a deploy runs: seo, classic or api
    #[arg(long)]
    stack: Stack,
    /// The app's root folder on this server
    #[arg(long)]
    root: AppRoot,
    /// The systemd unit a deploy restarts
    #[arg(long)]
    unit: UnitName,
}

impl AppFields {
    fn app(&self) -> App {
        App {
            name: self.name.clone(),
            repo: self.repo.clone(),
            account: self.account.clone(),
            stack: self.stack,
            root: self.root.clone(),
            unit: self.unit.clone(),
        }
    }
}

/// The hidden half of `app add`: the row the `toesighouer` account writes, with the token hash
/// on stdin so it never appears in the process list.
#[derive(Args)]
struct StoreAddArgs {
    #[command(flatten)]
    fields: AppFields,
}

#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_ansi(std::io::stderr().is_terminal())
        .with_writer(std::io::stderr)
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")))
        .init();
    let cli = match Cli::try_parse() {
        Ok(cli) => cli,
        Err(error) => {
            let _ = error.print();
            if !error.use_stderr() {
                // `--help` and `--version` are not failures.
                return ExitCode::SUCCESS;
            }
            eprintln!("Next: run `toesighouer --help` to see the commands");
            return ExitCode::FAILURE;
        }
    };
    match run(cli).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("error: {error:#}");
            eprintln!("Next: {}", next_step(&error));
            ExitCode::FAILURE
        }
    }
}

/// The line a failure ends with, saying what to do next.
fn next_step(error: &anyhow::Error) -> String {
    if let Some(deploy) = error.downcast_ref::<deploy::DeployError>() {
        return deploy.next_step();
    }
    if let Some(upgrade) = error.downcast_ref::<upgrade::UpgradeError>() {
        return upgrade.next_step();
    }
    match error.downcast_ref::<AdminError>() {
        Some(admin) => admin.next_step(),
        None => "read the reason above, fix it, then run the command again".to_owned(),
    }
}

async fn run(cli: Cli) -> anyhow::Result<()> {
    match cli.command {
        Command::Openapi => println!("{}", ApiDoc::openapi().to_pretty_json()?),
        Command::Migrate => open(cli.database_url).await?.migrate().await?,
        Command::Backup { dir, keep } => {
            let path = open(cli.database_url).await?.backup(&dir, keep).await?;
            println!("{}", path.display());
        }
        Command::Deploy { app } => run_deploy(&app).await?,
        Command::Upgrade { root } => run_upgrade(&root)?,
        Command::Status { root, json } => print_status(cli.database_url, &root, json).await?,
        Command::Serve { listen, spool } => serve(open(cli.database_url).await?, &listen, spool).await?,
        Command::App { command } => app(cli.database_url, command).await?,
        Command::Store { command } => store_command(cli.database_url, command).await?,
    }
    Ok(())
}

/// The `app` subcommands. As root every store call runs as `toesighouer` through `runuser`, so
/// root never opens the database and no `-wal` or `-shm` file ever belongs to root. The hidden
/// `store` subcommands are the other half of that: they run as `toesighouer` and open it.
async fn app(url: Option<String>, command: AppCommand) -> anyhow::Result<()> {
    if is_root() {
        run_app_command(&RootStore { database_url: url }, command).await
    } else {
        run_app_command(&open(url).await?, command).await
    }
}

/// The hidden `store` subcommands: one store call each, run as `toesighouer`.
async fn store_command(url: Option<String>, command: StoreCommand) -> anyhow::Result<()> {
    let store = open(url).await?;
    match command {
        StoreCommand::Add(args) => {
            let mut hash = String::new();
            std::io::stdin().read_to_string(&mut hash)?;
            let hash = auth::parse_hash(hash.trim()).map_err(anyhow::Error::msg)?;
            store.add_app(&args.fields.app(), hash).await?;
        }
        StoreCommand::Remove { name } => store.remove_app(&name).await?,
        StoreCommand::List { json } => print_apps(&store.list_apps().await?, json)?,
    }
    Ok(())
}

/// `app add`, `app remove` and `app list` against whichever store `app` chose.
async fn run_app_command<S: AppRegistry>(store: &S, command: AppCommand) -> anyhow::Result<()> {
    match command {
        AppCommand::Add(args) => {
            let token = admin::add(
                store,
                &args.paths,
                &args.fields.app(),
                &args.github_token_file,
                Path::new(SYSTEMCTL),
                SERVICE_ACCOUNT,
            )
            .await?;
            println!("{token}");
        }
        AppCommand::Remove { name, paths } => {
            admin::remove(store, &paths, &name, Path::new(SYSTEMCTL)).await?;
        }
        AppCommand::List { json } => print_apps(&store.list_apps().await?, json)?,
    }
    Ok(())
}

/// Prints `apps` as JSON or as a table.
fn print_apps(apps: &[App], json: bool) -> anyhow::Result<()> {
    if json {
        println!("{}", serde_json::to_string_pretty(apps)?);
    } else {
        println!("NAME\tSTACK\tACCOUNT\tROOT\tUNIT\tREPO");
        for app in apps {
            println!(
                "{}\t{}\t{}\t{}\t{}\t{}",
                app.name.as_str(),
                app.stack.as_str(),
                app.account.as_str(),
                app.root.as_str(),
                app.unit.as_str(),
                app.repo.as_str()
            );
        }
    }
    Ok(())
}

/// Installs the release in the upgrade inbox and reports its tag.
fn run_upgrade(root: &Path) -> anyhow::Result<()> {
    let runtime = std::env::var("RUNTIME_DIRECTORY")
        .context("set RUNTIME_DIRECTORY, which systemd sets from RuntimeDirectory=")?;
    let paths = upgrade::UpgradePaths {
        root: root.to_path_buf(),
        inbox: root.join("upgrade"),
        runtime: PathBuf::from(runtime),
    };
    let tag = upgrade::run(&paths)?;
    tracing::info!("upgraded to {tag}");
    Ok(())
}

/// Prints the tag `current` points at and how many apps are registered.
async fn print_status(url: Option<String>, root: &Path, json: bool) -> anyhow::Result<()> {
    let status = status::read(root, &open(url).await?).await?;
    if json {
        println!("{}", serde_json::to_string(&status)?);
    } else {
        match &status.tag {
            Some(tag) => println!("tag\t{tag}"),
            None => println!("tag\t-"),
        }
        println!("apps\t{}", status.apps);
    }
    Ok(())
}

/// Runs one deploy for `app`, with the repo token the template unit copies into the runtime folder.
async fn run_deploy(app: &AppName) -> anyhow::Result<()> {
    let config = deploy_config(app)?;
    let token = read_github_token()?;
    let source = github::GitHub::new(token.trim().to_owned())?;
    match deploy::run(&config, &source).await? {
        deploy::Outcome::Deployed(tag) => tracing::info!("deployed {tag}"),
        deploy::Outcome::AlreadyCurrent => {}
    }
    Ok(())
}

/// The repo's read-only token, from the copy the template unit's `ExecStartPre=+` makes in the
/// unit's runtime folder.
fn read_github_token() -> anyhow::Result<String> {
    let runtime = std::env::var("RUNTIME_DIRECTORY")
        .context("set RUNTIME_DIRECTORY, which systemd sets from RuntimeDirectory=")?;
    let file = Path::new(&runtime).join("github-token");
    std::fs::read_to_string(&file).with_context(|| format!("read {}", file.display()))
}

/// The app's settings, from the environment its systemd drop-in sets. The command runs as the
/// app's account, so it never reads the database.
fn deploy_config(app: &AppName) -> anyhow::Result<deploy::Config> {
    let var = |name: &str| {
        std::env::var(name).with_context(|| format!("set {name}, or run this through the app's systemd unit"))
    };
    let configured = AppName::parse(&var("TOESIGHOUER_APP")?).map_err(anyhow::Error::msg)?;
    anyhow::ensure!(
        &configured == app,
        "TOESIGHOUER_APP names {} but the command names {}",
        configured.as_str(),
        app.as_str()
    );
    let stack = Stack::from_str(&var("TOESIGHOUER_STACK")?).map_err(anyhow::Error::msg)?;
    Ok(deploy::Config {
        app: app.clone(),
        repo: RepoSlug::parse(&var("TOESIGHOUER_REPO")?)
            .map_err(|reason| anyhow::anyhow!("TOESIGHOUER_REPO is invalid: {reason}"))?,
        stack,
        root: AppRoot::parse(&var("TOESIGHOUER_APP_ROOT")?)
            .map_err(|reason| anyhow::anyhow!("TOESIGHOUER_APP_ROOT is invalid: {reason}"))?,
        spool: PathBuf::from(var("TOESIGHOUER_SPOOL")?).join(app.as_str()),
        runtime: PathBuf::from(var("RUNTIME_DIRECTORY")?),
        path: std::env::var_os("PATH").context("set PATH, which systemd gives every unit")?,
    })
}

/// The store `app add`, `app remove` and `app list` use as root. It holds no database
/// connection. Each call runs this binary's hidden `store` subcommand as `toesighouer`.
#[derive(Clone)]
struct RootStore {
    database_url: Option<String>,
}

impl RootStore {
    /// Runs `runuser -u toesighouer -- <this binary> store <subcommand> [--database-url URL] <args>`
    /// with `stdin` on its standard input, and returns what it printed. A failing exit status is
    /// the one error every call shares.
    fn run(&self, subcommand: &str, args: &[&str], stdin: Option<&[u8]>) -> Result<Vec<u8>, StoreError> {
        use std::io::Write;

        let exe = std::env::current_exe().map_err(store_error)?;
        let mut command = std::process::Command::new("runuser");
        command
            .args(["-u", SERVICE_ACCOUNT, "--"])
            .arg(exe)
            .args(["store", subcommand]);
        if let Some(url) = &self.database_url {
            command.arg("--database-url").arg(url);
        }
        let mut child = command
            .args(args)
            .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .spawn()
            .map_err(store_error)?;
        if let Some(bytes) = stdin {
            let pipe = child
                .stdin
                .as_mut()
                .ok_or_else(|| StoreError::Backend(format!("cannot write to store {subcommand}")))?;
            pipe.write_all(bytes).map_err(store_error)?;
        }
        let output = child.wait_with_output().map_err(store_error)?;
        if output.status.success() {
            Ok(output.stdout)
        } else {
            Err(StoreError::Backend(format!(
                "store {subcommand} failed: {}",
                output.status
            )))
        }
    }
}

impl AppRegistry for RootStore {
    async fn add_app(&self, app: &App, token: TokenHash) -> Result<(), StoreError> {
        self.run(
            "add",
            &[
                "--name",
                app.name.as_str(),
                "--repo",
                app.repo.as_str(),
                "--account",
                app.account.as_str(),
                "--stack",
                app.stack.as_str(),
                "--root",
                app.root.as_str(),
                "--unit",
                app.unit.as_str(),
            ],
            Some(auth::hash_hex(token).as_bytes()),
        )
        .map(|_| ())
    }

    async fn list_apps(&self) -> Result<Vec<App>, StoreError> {
        let output = self.run("list", &["--json"], None)?;
        serde_json::from_slice(&output).map_err(|error| StoreError::Backend(error.to_string()))
    }

    async fn remove_app(&self, name: &AppName) -> Result<(), StoreError> {
        self.run("remove", &["--name", name.as_str()], None).map(|_| ())
    }
}

fn store_error(error: std::io::Error) -> StoreError {
    StoreError::Backend(error.to_string())
}

/// Whether the command runs as root, which decides if the row write needs `runuser`.
fn is_root() -> bool {
    std::process::Command::new("id")
        .arg("-u")
        .output()
        .ok()
        .and_then(|output| String::from_utf8(output.stdout).ok())
        .and_then(|text| text.trim().parse::<u32>().ok())
        == Some(0)
}

async fn open(url: Option<String>) -> anyhow::Result<AppStore> {
    let url = url.context("set DATABASE_URL or pass --database-url")?;
    Ok(AppStore::open(&url).await?)
}

async fn serve(store: AppStore, listen: &str, spool: PathBuf) -> anyhow::Result<()> {
    let app = api::router(store, spool);
    tracing::info!("listening on {listen}");
    if let Some(path) = listen.strip_prefix("unix:") {
        // A socket left behind by a crash would make bind fail.
        if let Err(error) = std::fs::remove_file(path) {
            anyhow::ensure!(
                error.kind() == std::io::ErrorKind::NotFound,
                "cannot remove old socket {path}: {error}"
            );
        }
        let listener = tokio::net::UnixListener::bind(path).with_context(|| format!("cannot bind {path}"))?;
        // Caddy reaches the socket through the app's group.
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o660))?;
        axum::serve(listener, app).with_graceful_shutdown(shutdown()).await?;
    } else {
        let listener = tokio::net::TcpListener::bind(listen)
            .await
            .with_context(|| format!("cannot bind {listen}"))?;
        axum::serve(listener, app).with_graceful_shutdown(shutdown()).await?;
    }
    Ok(())
}

/// Resolves on Ctrl-C or on SIGTERM from systemd.
async fn shutdown() {
    let interrupt = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    tokio::select! {
        () = interrupt => {},
        () = terminate => {},
    }
}

#[cfg(test)]
mod tests {
    use clap::CommandFactory;

    use super::*;

    /// Every visible command's help ends with an example, so an agent can copy it.
    #[test]
    fn every_subcommand_has_an_example() {
        fn check(command: &mut clap::Command, path: String) {
            if command.is_hide_set() {
                return;
            }
            // `help` is clap's own subcommand, not one of toesighouer's.
            if command.get_name() == "help" {
                return;
            }
            let help = command.render_long_help().to_string();
            assert!(help.contains("Example:"), "{path} has no Example: block:\n{help}");
            let names: Vec<String> = command.get_subcommands().map(|sub| sub.get_name().to_owned()).collect();
            for name in names {
                let sub = command.find_subcommand_mut(&name).unwrap();
                check(sub, format!("{path} {name}"));
            }
        }
        check(&mut Cli::command(), "toesighouer".to_owned());
    }
}
