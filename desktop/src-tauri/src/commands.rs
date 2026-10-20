//! Thin `#[tauri::command]` wrappers. The rules live in the modules they call,
//! so `cargo test` covers them without a window.

use crate::api;
use crate::error::AppError;
use crate::secrets::{self, KeyStatus, SharedSecrets};
use serde_json::Value;
use tauri::State;

/// Runs blocking work, such as a keyring call, off the async threads.
async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> Result<T, AppError> + Send + 'static) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| AppError::storage(format!("A background task failed: {e}")))?
}

/// Whether an admin API key is saved. It never returns the key.
#[tauri::command]
pub async fn key_status(secrets: State<'_, SharedSecrets>) -> Result<KeyStatus, AppError> {
    let store = secrets.inner().clone();
    off_thread(move || secrets::key_status(store.as_ref())).await
}

#[tauri::command]
pub async fn save_key(key: String, secrets: State<'_, SharedSecrets>) -> Result<(), AppError> {
    let store = secrets.inner().clone();
    off_thread(move || secrets::save_key(store.as_ref(), &key)).await
}

/// Sends a request to the Worker with the saved key and returns its JSON answer.
#[tauri::command]
pub async fn api(
    base_url: String,
    method: String,
    path: String,
    body: Option<Value>,
    secrets: State<'_, SharedSecrets>,
) -> Result<Value, AppError> {
    let store = secrets.inner().clone();
    let client = off_thread(move || api::client_from(store.as_ref(), &base_url)).await?;
    client.request(&method, &path, body).await
}
