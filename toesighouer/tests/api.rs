//! The routes, driven through `tower::ServiceExt::oneshot` on the memory store: no network,
//! no disk.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode, header};
use serde_json::Value;
use tower::ServiceExt;
use utoipa::OpenApi;

use toesighouer::api::{self, ApiDoc};
use toesighouer::store::memory::MemoryStore;

fn app() -> Router {
    api::router(MemoryStore::default())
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
