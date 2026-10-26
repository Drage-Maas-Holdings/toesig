//! The routes. Handlers parse input into domain types and call `Store` methods, and every
//! route is described in the OpenAPI document that `/openapi.json` serves.

use std::time::Duration;

use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use tower_http::compression::CompressionLayer;
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer};
use tower_http::timeout::TimeoutLayer;
use tower_http::trace::TraceLayer;
use utoipa::{Modify, OpenApi};

use crate::error::{ApiError, Problem};
use crate::store::Store;

const BODY_LIMIT: usize = 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone)]
pub struct AppState<S: Store> {
    pub store: S,
}

#[derive(OpenApi)]
#[openapi(
    info(title = "toesighouer"),
    paths(healthz),
    components(schemas(Problem)),
    modifiers(&DocDefaults)
)]
pub struct ApiDoc;

/// Drops the licence utoipa copies from an empty Cargo field.
struct DocDefaults;

impl Modify for DocDefaults {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        openapi.info.license = None;
    }
}

pub fn router<S: Store>(store: S) -> Router {
    let state = AppState { store };
    // The last layer added runs first, so the request id is set before the trace starts.
    Router::new()
        .route("/healthz", get(healthz))
        .route("/openapi.json", get(openapi))
        .fallback(not_found)
        .with_state(state)
        .layer(CompressionLayer::new())
        .layer(RequestBodyLimitLayer::new(BODY_LIMIT))
        .layer(TimeoutLayer::with_status_code(
            StatusCode::REQUEST_TIMEOUT,
            REQUEST_TIMEOUT,
        ))
        .layer(TraceLayer::new_for_http())
        .layer(PropagateRequestIdLayer::x_request_id())
        .layer(SetRequestIdLayer::x_request_id(MakeRequestUuid))
}

#[utoipa::path(get, path = "/healthz", responses((status = 200, description = "The service is up", body = String)))]
async fn healthz() -> &'static str {
    "ok"
}

async fn openapi() -> Json<utoipa::openapi::OpenApi> {
    Json(ApiDoc::openapi())
}

async fn not_found() -> ApiError {
    ApiError::NotFound("route")
}
