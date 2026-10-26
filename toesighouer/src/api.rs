//! The routes. Handlers parse input into domain types and call `Store` methods, and every
//! route is described in the OpenAPI document that `/openapi.json` serves.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::rejection::BytesRejection;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use tower_http::compression::CompressionLayer;
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer};
use tower_http::timeout::TimeoutLayer;
use tower_http::trace::TraceLayer;
use utoipa::openapi::security::{HttpAuthScheme, HttpBuilder, SecurityScheme};
use utoipa::{Modify, OpenApi};

use crate::auth;
use crate::error::{ApiError, Problem};
use crate::store::{AppName, Store};

const BODY_LIMIT: usize = 1024 * 1024;
/// The webhook ignores its body and refuses one over this size.
const DEPLOY_BODY_LIMIT: usize = 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone)]
pub struct AppState<S: Store> {
    pub store: S,
    /// Where each app's spool folder lives, one folder per app name.
    pub spool: PathBuf,
}

#[derive(OpenApi)]
#[openapi(
    info(title = "toesighouer"),
    paths(healthz, deploy),
    components(schemas(Problem)),
    modifiers(&DocDefaults)
)]
pub struct ApiDoc;

/// Drops the licence utoipa copies from an empty Cargo field and adds the webhook's bearer scheme.
struct DocDefaults;

impl Modify for DocDefaults {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        openapi.info.license = None;
        if let Some(components) = openapi.components.as_mut() {
            components.add_security_scheme(
                "deploy_token",
                SecurityScheme::Http(
                    HttpBuilder::new()
                        .scheme(HttpAuthScheme::Bearer)
                        .description(Some("A deploy token for one app"))
                        .into(),
                ),
            );
        }
    }
}

pub fn router<S: Store>(store: S, spool: PathBuf) -> Router {
    let state = AppState { store, spool };
    // The webhook's own size limit and its 413 problem response apply to `/hooks/deploy` only.
    // The last layer added runs first, so the problem mapping wraps the limit layer.
    let hooks = Router::new()
        .route("/hooks/deploy", post(deploy::<S>))
        .layer(RequestBodyLimitLayer::new(DEPLOY_BODY_LIMIT))
        .layer(middleware::from_fn(payload_too_large_is_a_problem));
    // The last layer added runs first, so the request id is set before the trace starts.
    Router::new()
        .route("/healthz", get(healthz))
        .route("/openapi.json", get(openapi))
        .merge(hooks)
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

/// Spools one deploy request for the app whose token the bearer holds. The body is ignored.
#[utoipa::path(
    post,
    path = "/hooks/deploy",
    responses(
        (status = 202, description = "The request is spooled for the app's deploy job"),
        (status = 401, description = "The deploy token is missing or unknown", body = Problem, content_type = "application/problem+json"),
        (status = 413, description = "The request body is over 1 KiB", body = Problem, content_type = "application/problem+json")
    ),
    security(("deploy_token" = []))
)]
async fn deploy<S: Store>(
    State(state): State<AppState<S>>,
    headers: HeaderMap,
    body: Result<Bytes, BytesRejection>,
) -> Result<StatusCode, ApiError> {
    // The handler reads the body and discards it, so the size limit also stops a body that
    // arrives without a length.
    if let Err(rejection) = body {
        return Err(if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE {
            ApiError::PayloadTooLarge
        } else {
            ApiError::BadRequest(rejection.body_text())
        });
    }
    let token = bearer(&headers).ok_or(ApiError::Unauthorized)?;
    // Every hash is compared, so the lookup costs the same whichever app the token belongs to.
    let hashes = state.store.token_hashes().await?;
    let app = auth::find_app(&hashes, token).ok_or(ApiError::Unauthorized)?;
    spool_request(&state.spool, &app, &request_file_id(&headers)).await?;
    Ok(StatusCode::ACCEPTED)
}

/// The token from `Authorization: Bearer <token>`.
fn bearer(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let token = value.strip_prefix("Bearer ")?;
    (!token.is_empty()).then_some(token)
}

/// The request id, reduced to what is safe in a file name. A client cannot put a path in it.
fn request_file_id(headers: &HeaderMap) -> String {
    let raw = headers
        .get("x-request-id")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    let cleaned: String = raw
        .chars()
        .filter(|character| character.is_ascii_alphanumeric() || *character == '-')
        .take(64)
        .collect();
    if cleaned.is_empty() {
        auth::new_token().unwrap_or_else(|_| "request".to_owned())
    } else {
        cleaned
    }
}

/// Writes the request into `<spool>/.incoming/` and renames it into `<spool>/<app>/`, so the
/// path unit never sees a half-written file.
async fn spool_request(spool: &Path, app: &AppName, request_id: &str) -> Result<(), ApiError> {
    let incoming = spool.join(".incoming");
    tokio::fs::create_dir_all(&incoming).await?;
    let received_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|since| since.as_secs())
        .unwrap_or_default();
    let request = serde_json::json!({
        "app": app.as_str(),
        "received_at": received_at,
        "request_id": request_id,
    });
    let name = format!("{request_id}.json");
    let temp = incoming.join(&name);
    tokio::fs::write(&temp, request.to_string()).await?;
    tokio::fs::rename(&temp, spool.join(app.as_str()).join(&name)).await?;
    Ok(())
}

/// Turns the body limit layer's plain 413 into a problem response.
async fn payload_too_large_is_a_problem(request: Request, next: Next) -> Response {
    let response = next.run(request).await;
    if response.status() == StatusCode::PAYLOAD_TOO_LARGE {
        return ApiError::PayloadTooLarge.into_response();
    }
    response
}

async fn openapi() -> Json<utoipa::openapi::OpenApi> {
    Json(ApiDoc::openapi())
}

async fn not_found() -> ApiError {
    ApiError::NotFound("route")
}
