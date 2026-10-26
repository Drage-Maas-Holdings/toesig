//! The routes, driven through `tower::ServiceExt::oneshot` on the memory store: no network,
//! no disk.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode, header};
use serde_json::{Value, json};
use tower::ServiceExt;
use utoipa::OpenApi;

use toesighouer::api::{self, ApiDoc};
use toesighouer::auth;
use toesighouer::store::Store;
use toesighouer::store::memory::MemoryStore;

async fn app_with_key() -> (Router, String) {
    let store = MemoryStore::default();
    let key = auth::new_key().unwrap();
    store.add_api_key(auth::hash_key(&key), "test").await.unwrap();
    (api::router(store), key)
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

fn get(path: &str, key: &str) -> Request<Body> {
    Request::get(path)
        .header(header::AUTHORIZATION, format!("Bearer {key}"))
        .body(Body::empty())
        .unwrap()
}

fn post(path: &str, key: &str, body: Value) -> Request<Body> {
    Request::post(path)
        .header(header::AUTHORIZATION, format!("Bearer {key}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn is_problem(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .is_some_and(|value| value == "application/problem+json")
}

#[tokio::test]
async fn healthz_answers_without_a_key() {
    let (app, _) = app_with_key().await;
    let (status, _, body) = send(&app, Request::get("/healthz").body(Body::empty()).unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, Value::String("ok".into()));
}

#[tokio::test]
async fn items_need_a_valid_key() {
    let (app, _) = app_with_key().await;
    for request in [
        Request::get("/v1/items").body(Body::empty()).unwrap(),
        get("/v1/items", "not-a-key"),
    ] {
        let (status, headers, body) = send(&app, request).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert!(is_problem(&headers));
        assert_eq!(headers.get(header::WWW_AUTHENTICATE).unwrap(), "Bearer");
        assert_eq!(body["status"], 401);
    }
}

#[tokio::test]
async fn a_created_item_is_listed_and_fetched() {
    let (app, key) = app_with_key().await;
    let (status, _, created) = send(&app, post("/v1/items", &key, json!({"name": "  First  "}))).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(created["name"], "First");

    let (_, _, list) = send(&app, get("/v1/items", &key)).await;
    assert_eq!(list, json!([created]));

    let (status, _, fetched) = send(&app, get(&format!("/v1/items/{}", created["id"]), &key)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(fetched, created);
}

#[tokio::test]
async fn a_blank_name_is_a_bad_request() {
    let (app, key) = app_with_key().await;
    let (status, headers, body) = send(&app, post("/v1/items", &key, json!({"name": "   "}))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(is_problem(&headers));
    assert_eq!(body["detail"], "name must not be blank");
}

#[tokio::test]
async fn an_unknown_field_and_bad_json_are_bad_requests() {
    let (app, key) = app_with_key().await;
    let (status, headers, _) = send(&app, post("/v1/items", &key, json!({"name": "a", "colour": "red"}))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(is_problem(&headers));

    let mut broken = post("/v1/items", &key, json!({}));
    *broken.body_mut() = Body::from("{not json");
    let (status, headers, _) = send(&app, broken).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(is_problem(&headers));
}

#[tokio::test]
async fn missing_items_routes_and_bad_ids_are_problems() {
    let (app, key) = app_with_key().await;
    let (status, headers, _) = send(&app, get("/v1/items/999", &key)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(is_problem(&headers));

    let (status, headers, _) = send(&app, get("/nowhere", &key)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(is_problem(&headers));

    let (status, headers, _) = send(&app, get("/v1/items/abc", &key)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(is_problem(&headers));
}

#[tokio::test]
async fn every_response_carries_a_request_id() {
    let (app, _) = app_with_key().await;
    let (_, headers, _) = send(&app, Request::get("/healthz").body(Body::empty()).unwrap()).await;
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
