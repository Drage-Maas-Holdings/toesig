//! The routes, driven through `tower::ServiceExt::oneshot` on the memory store: no network,
//! and the spool lives in a temporary folder.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::path::{Path, PathBuf};

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode, header};
use serde_json::Value;
use tempfile::TempDir;
use tower::ServiceExt;
use utoipa::OpenApi;

use toesighouer::api::{self, ApiDoc};
use toesighouer::auth;
use toesighouer::store::memory::MemoryStore;
use toesighouer::store::{AccountName, App, AppName, AppRegistry, AppRoot, RepoSlug, Stack, UnitName};

/// The token the fixture app registered, as 64 hex characters.
const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
/// A token of the same shape that no app registered.
const OTHER_TOKEN: &str = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

fn app() -> Router {
    api::router(MemoryStore::default(), PathBuf::from("/var/spool/toesighouer"))
}

/// An app called `demo`, registered with `TOKEN`, and a temporary spool folder holding its
/// `demo/` subfolder, which `app add` creates on a real server.
async fn fixture() -> (Router, TempDir) {
    let store = MemoryStore::default();
    let demo = App {
        name: AppName::parse("demo").unwrap(),
        repo: RepoSlug::parse("Drage-Maas-Holdings/demo").unwrap(),
        account: AccountName::parse("demo").unwrap(),
        stack: Stack::Api,
        root: AppRoot::parse("/srv/demo").unwrap(),
        unit: UnitName::parse("demo.service").unwrap(),
    };
    store.add_app(&demo, auth::hash_token(TOKEN)).await.unwrap();
    let spool = tempfile::tempdir().unwrap();
    std::fs::create_dir(spool.path().join("demo")).unwrap();
    (api::router(store, spool.path().to_path_buf()), spool)
}

/// Every entry in `dir`, sorted.
fn entries(dir: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    found.sort();
    found
}

async fn send(app: &Router, request: Request<Body>) -> (StatusCode, HeaderMap, Value) {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let body =
        serde_json::from_slice(&bytes).unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned()));
    (status, headers, body)
}

fn is_problem(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .is_some_and(|value| value == "application/problem+json")
}

#[tokio::test]
async fn healthz_answers() {
    let (status, _, body) = send(&app(), Request::get("/healthz").body(Body::empty()).unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, Value::String("ok".into()));
}

#[tokio::test]
async fn an_unknown_route_is_a_problem() {
    let (status, headers, body) = send(&app(), Request::get("/nowhere").body(Body::empty()).unwrap()).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(is_problem(&headers));
    assert_eq!(body["status"], 404);
}

#[tokio::test]
async fn a_valid_token_spools_one_request() {
    let (app, spool) = fixture().await;
    let request = Request::post("/hooks/deploy")
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .body(Body::empty())
        .unwrap();
    let (status, _, _) = send(&app, request).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(entries(&spool.path().join("demo")).len(), 1);
}

#[tokio::test]
async fn a_wrong_token_is_refused() {
    let (app, spool) = fixture().await;
    let request = Request::post("/hooks/deploy")
        .header(header::AUTHORIZATION, format!("Bearer {OTHER_TOKEN}"))
        .body(Body::empty())
        .unwrap();
    let (status, headers, body) = send(&app, request).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(is_problem(&headers));
    assert_eq!(body["status"], 401);
    assert!(entries(&spool.path().join("demo")).is_empty());
}

#[tokio::test]
async fn a_missing_token_is_refused() {
    let (app, spool) = fixture().await;
    let request = Request::post("/hooks/deploy").body(Body::empty()).unwrap();
    let (status, headers, body) = send(&app, request).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(is_problem(&headers));
    assert_eq!(body["status"], 401);
    assert!(entries(&spool.path().join("demo")).is_empty());
}

#[tokio::test]
async fn a_large_body_is_refused() {
    let (app, spool) = fixture().await;
    let request = Request::post("/hooks/deploy")
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::CONTENT_LENGTH, "2048")
        .body(Body::from(vec![b'x'; 2048]))
        .unwrap();
    let (status, headers, body) = send(&app, request).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert!(is_problem(&headers));
    assert_eq!(body["status"], 413);
    assert!(entries(&spool.path().join("demo")).is_empty());
}

#[tokio::test]
async fn a_large_chunked_body_is_refused() {
    let (app, spool) = fixture().await;
    let chunks = vec![
        Ok::<_, std::convert::Infallible>(axum::body::Bytes::from(vec![b'x'; 1024])),
        Ok(axum::body::Bytes::from(vec![b'x'; 1024])),
    ];
    let request = Request::post("/hooks/deploy")
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .body(Body::from_stream(futures_util::stream::iter(chunks)))
        .unwrap();
    let (status, headers, body) = send(&app, request).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert!(is_problem(&headers));
    assert_eq!(body["status"], 413);
    assert!(entries(&spool.path().join("demo")).is_empty());
}

#[tokio::test]
async fn every_response_carries_a_request_id() {
    let (_, headers, _) = send(&app(), Request::get("/healthz").body(Body::empty()).unwrap()).await;
    assert!(headers.contains_key("x-request-id"));
}

#[test]
fn the_committed_openapi_json_matches_the_code() {
    let committed = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/openapi.json"))
        .expect("openapi.json is missing: run `make openapi`");
    let current = ApiDoc::openapi().to_pretty_json().unwrap();
    assert_eq!(
        committed.trim(),
        current.trim(),
        "openapi.json is out of date: run `make openapi` and commit it"
    );
}
