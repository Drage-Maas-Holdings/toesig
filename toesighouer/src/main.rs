//! The command line: `serve`, `migrate`, `backup`, `key create` and `openapi`. This is the
//! only file that picks a storage adapter.

use std::io::IsTerminal;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

use anyhow::Context;
use clap::{Parser, Subcommand};
use tracing_subscriber::EnvFilter;
use utoipa::OpenApi;

use toesighouer::api::{self, ApiDoc};
use toesighouer::auth;
use toesighouer::store::Store;

#[cfg(not(feature = "sqlite"))]
compile_error!("enable a storage adapter feature, such as `sqlite`");

#[cfg(feature = "sqlite")]
use toesighouer::store::sqlite::SqliteStore as AppStore;

#[derive(Parser)]
#[command(version, about = "toesighouer API")]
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
    Serve {
        #[arg(long, env = "LISTEN")]
        listen: String,
    },
    /// Apply the migrations the binary carries
    Migrate,
    /// Copy the database into BACKUP_DIR and keep the newest KEEP copies
    Backup {
        #[arg(long, env = "BACKUP_DIR")]
        dir: PathBuf,
        #[arg(long, default_value_t = 14)]
        keep: usize,
    },
    /// Manage API keys
    Key {
        #[command(subcommand)]
        command: KeyCommand,
    },
    /// Print the OpenAPI document
    Openapi,
}

#[derive(Subcommand)]
enum KeyCommand {
    /// Create a key and print it once. Only its hash is stored.
    Create {
        #[arg(long)]
        label: String,
    },
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_ansi(std::io::stderr().is_terminal())
        .with_writer(std::io::stderr)
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")))
        .init();
    let cli = Cli::parse();
    match cli.command {
        Command::Openapi => println!("{}", ApiDoc::openapi().to_pretty_json()?),
        Command::Migrate => open(cli.database_url).await?.migrate().await?,
        Command::Backup { dir, keep } => {
            let path = open(cli.database_url).await?.backup(&dir, keep).await?;
            println!("{}", path.display());
        }
        Command::Key {
            command: KeyCommand::Create { label },
        } => {
            let store = open(cli.database_url).await?;
            let key = auth::new_key().context("no random bytes for the key")?;
            store.add_api_key(auth::hash_key(&key), &label).await?;
            println!("{key}");
        }
        Command::Serve { listen } => serve(open(cli.database_url).await?, &listen).await?,
    }
    Ok(())
}

async fn open(url: Option<String>) -> anyhow::Result<AppStore> {
    let url = url.context("set DATABASE_URL or pass --database-url")?;
    Ok(AppStore::open(&url).await?)
}

async fn serve(store: AppStore, listen: &str) -> anyhow::Result<()> {
    let app = api::router(store);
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
