//! The routes. Handlers parse input into domain types and call `Store` methods, and every
//! route is described in the OpenAPI document that `/openapi.json` serves.

use std::time::Duration;

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router, middleware};
use serde::Deserialize;
use tower_http::compression::CompressionLayer;
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer};
use tower_http::timeout::TimeoutLayer;
use tower_http::trace::TraceLayer;
use utoipa::openapi::security::{HttpAuthScheme, HttpBuilder, SecurityScheme};
use utoipa::{Modify, OpenApi, ToSchema};

use crate::auth;
use crate::error::{ApiError, ApiJson, ApiPath, Problem};
use crate::store::{Item, ItemName, Store};

const BODY_LIMIT: usize = 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone)]
pub struct AppState<S: Store> {
    pub store: S,
}

#[derive(OpenApi)]
#[openapi(
    info(title = "toesighouer"),
    paths(healthz, list_items, get_item, create_item),
    components(schemas(Item, NewItem, Problem)),
    modifiers(&DocDefaults)
)]
pub struct ApiDoc;

/// Adds the bearer key scheme, and drops the licence utoipa copies from an empty Cargo field.
struct DocDefaults;

impl Modify for DocDefaults {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        openapi.info.license = None;
        let components = openapi.components.get_or_insert_with(Default::default);
        components.add_security_scheme(
            "api_key",
            SecurityScheme::Http(HttpBuilder::new().scheme(HttpAuthScheme::Bearer).build()),
        );
    }
}

pub fn router<S: Store>(store: S) -> Router {
    let state = AppState { store };
    let v1 = Router::new()
        .route("/items", get(list_items::<S>).post(create_item::<S>))
        .route("/items/{id}", get(get_item::<S>))
        .route_layer(middleware::from_fn_with_state(state.clone(), auth::require_key::<S>));
    // The last layer added runs first, so the request id is set before the trace starts.
    Router::new()
        .route("/healthz", get(healthz))
        .route("/openapi.json", get(openapi))
        .nest("/v1", v1)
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

/// The body of `POST /v1/items`.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewItem {
    pub name: String,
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

#[utoipa::path(
    get,
    path = "/v1/items",
    security(("api_key" = [])),
    responses(
        (status = 200, description = "Every item, oldest first", body = [Item]),
        (status = 401, description = "No valid API key", body = Problem, content_type = "application/problem+json"),
    )
)]
async fn list_items<S: Store>(State(state): State<AppState<S>>) -> Result<Json<Vec<Item>>, ApiError> {
    Ok(Json(state.store.list_items().await?))
}

#[utoipa::path(
    get,
    path = "/v1/items/{id}",
    params(("id" = i64, Path, description = "The item's id")),
    security(("api_key" = [])),
    responses(
        (status = 200, description = "The item", body = Item),
        (status = 401, description = "No valid API key", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "No such item", body = Problem, content_type = "application/problem+json"),
    )
)]
async fn get_item<S: Store>(
    State(state): State<AppState<S>>,
    ApiPath(id): ApiPath<i64>,
) -> Result<Json<Item>, ApiError> {
    state
        .store
        .get_item(id)
        .await?
        .map(Json)
        .ok_or(ApiError::NotFound("item"))
}

#[utoipa::path(
    post,
    path = "/v1/items",
    request_body = NewItem,
    security(("api_key" = [])),
    responses(
        (status = 201, description = "The new item", body = Item),
        (status = 400, description = "The body is not a valid item", body = Problem, content_type = "application/problem+json"),
        (status = 401, description = "No valid API key", body = Problem, content_type = "application/problem+json"),
    )
)]
async fn create_item<S: Store>(
    State(state): State<AppState<S>>,
    ApiJson(body): ApiJson<NewItem>,
) -> Result<(StatusCode, Json<Item>), ApiError> {
    let name = ItemName::parse(&body.name).map_err(ApiError::BadRequest)?;
    Ok((StatusCode::CREATED, Json(state.store.create_item(&name).await?)))
}
