//! The one way the app talks to the Worker. The admin API key comes from the
//! secret store here, in Rust, so it never reaches the webview.

use crate::error::{AppError, ErrorKind};
use crate::secrets::{ADMIN_API_KEY, SecretStore};
use reqwest::Method;
use serde_json::Value;
use std::time::Duration;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

pub struct WorkerClient {
    http: reqwest::Client,
    base_url: String,
    key: String,
}

impl WorkerClient {
    pub fn new(base_url: &str, key: &str) -> Result<Self, AppError> {
        Self::with_timeout(base_url, key, REQUEST_TIMEOUT)
    }

    pub fn with_timeout(base_url: &str, key: &str, timeout: Duration) -> Result<Self, AppError> {
        let base_url = base_url.trim();
        let is_web_address = reqwest::Url::parse(base_url)
            .is_ok_and(|url| matches!(url.scheme(), "http" | "https") && url.host().is_some());
        if !is_web_address {
            return Err(AppError::invalid("Enter a Worker URL that starts with http:// or https://.").with_field("workerUrl"));
        }
        // A client that failed to build must not fall back to one with no timeout.
        let http = reqwest::Client::builder()
            .timeout(timeout)
            .user_agent(concat!("toesig-desktop/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|_| AppError::new(ErrorKind::Network, "Could not set up the connection to the Worker."))?;
        Ok(Self { http, base_url: base_url.trim_end_matches('/').to_string(), key: key.to_string() })
    }

    /// Sends one request to the Worker and returns its JSON answer, or `null` for a 204.
    pub async fn request(&self, method: &str, path: &str, body: Option<Value>) -> Result<Value, AppError> {
        let method = match method.to_ascii_uppercase().as_str() {
            "GET" => Method::GET,
            "POST" => Method::POST,
            "PATCH" => Method::PATCH,
            "DELETE" => Method::DELETE,
            other => return Err(AppError::invalid(format!("The app cannot send a {other} request to the Worker."))),
        };
        if !path.starts_with('/') {
            return Err(AppError::invalid("The app asked the Worker for a path that does not start with a slash."));
        }

        let mut request = self.http.request(method, format!("{}{path}", self.base_url)).bearer_auth(&self.key);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.map_err(|e| {
            if e.is_timeout() {
                AppError::new(ErrorKind::Network, "The Worker did not answer in time.")
            } else {
                AppError::new(ErrorKind::Network, "The Worker could not be reached. Check the Worker URL and your connection.")
            }
        })?;

        let status = response.status();
        match status.as_u16() {
            401 => Err(AppError::new(ErrorKind::RejectedKey, "The Worker rejected the API key.")),
            code @ (400 | 404 | 409) => Err(worker_error(code, response).await),
            code if !status.is_success() => {
                Err(AppError::new(ErrorKind::Network, format!("The Worker answered with an error (HTTP {code}).")))
            }
            204 => Ok(Value::Null),
            _ => response.json::<Value>().await.map_err(|_| {
                AppError::invalid("That address did not answer like a Toesig Worker. Check the Worker URL.")
            }),
        }
    }
}

/// The Worker's own sentence and field for a 400, 404 or 409, or a default one when it sent none.
async fn worker_error(code: u16, response: reqwest::Response) -> AppError {
    let body: Value = response.json().await.unwrap_or(Value::Null);
    let message = body["message"].as_str().filter(|m| !m.is_empty()).map(str::to_string).unwrap_or_else(|| {
        match code {
            400 => "The Worker did not accept that.",
            404 => "The Worker could not find that. Check the Worker URL.",
            _ => "The Worker refused that.",
        }
        .to_string()
    });
    let error = AppError::invalid(message);
    match body["field"].as_str() {
        Some(field) => error.with_field(field),
        None => error,
    }
}

/// A client with the key as it is in the store right now.
pub fn client_from(store: &dyn SecretStore, base_url: &str) -> Result<WorkerClient, AppError> {
    let key = store
        .get(ADMIN_API_KEY)?
        .ok_or_else(|| AppError::new(ErrorKind::NoKey, "Enter the admin API key in Settings."))?;
    WorkerClient::new(base_url, &key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secrets::testing::MemoryStore;
    use serde_json::json;
    use wiremock::matchers::{body_json, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn client(server: &MockServer) -> WorkerClient {
        WorkerClient::new(&server.uri(), "k3y").unwrap()
    }

    #[tokio::test]
    async fn sends_the_key_as_a_bearer_token_and_returns_the_json_answer() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/monitors"))
            .and(header("authorization", "Bearer k3y"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "monitors": [], "limit": 20 })))
            .expect(1)
            .mount(&server)
            .await;

        let answer = client(&server).request("GET", "/monitors", None).await.unwrap();
        assert_eq!(answer, json!({ "monitors": [], "limit": 20 }));
    }

    #[tokio::test]
    async fn sends_the_method_the_path_and_the_json_body() {
        let server = MockServer::start().await;
        Mock::given(method("PATCH"))
            .and(path("/monitors/7"))
            .and(body_json(json!({ "paused": true })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "id": 7 })))
            .expect(1)
            .mount(&server)
            .await;

        let answer = client(&server).request("patch", "/monitors/7", Some(json!({ "paused": true }))).await.unwrap();
        assert_eq!(answer, json!({ "id": 7 }));
    }

    #[tokio::test]
    async fn a_base_url_with_a_trailing_slash_is_fine() {
        let server = MockServer::start().await;
        Mock::given(method("GET")).and(path("/health")).respond_with(ResponseTemplate::new(200).set_body_json(json!({}))).expect(1).mount(&server).await;
        let client = WorkerClient::new(&format!("{}/", server.uri()), "k3y").unwrap();
        client.request("GET", "/health", None).await.unwrap();
    }

    #[tokio::test]
    async fn a_204_answers_null() {
        let server = MockServer::start().await;
        Mock::given(method("DELETE")).and(path("/monitors/3")).respond_with(ResponseTemplate::new(204)).mount(&server).await;
        assert_eq!(client(&server).request("DELETE", "/monitors/3", None).await.unwrap(), Value::Null);
    }

    #[tokio::test]
    async fn a_connection_failure_is_a_network_error() {
        // A port nothing listens on, because the listener was dropped.
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let client = WorkerClient::new(&format!("http://127.0.0.1:{port}"), "k3y").unwrap();
        let error = client.request("GET", "/monitors", None).await.unwrap_err();
        assert_eq!(error.kind, ErrorKind::Network);
        assert!(error.message.contains("could not be reached"), "{}", error.message);
    }

    #[tokio::test]
    async fn a_slow_answer_is_a_network_error() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(200).set_delay(Duration::from_millis(500)).set_body_json(json!({})))
            .mount(&server)
            .await;
        let client = WorkerClient::with_timeout(&server.uri(), "k3y", Duration::from_millis(100)).unwrap();
        let error = client.request("GET", "/monitors", None).await.unwrap_err();
        assert_eq!(error.kind, ErrorKind::Network);
        assert!(error.message.contains("did not answer in time"), "{}", error.message);
    }

    #[tokio::test]
    async fn a_401_is_a_rejected_key() {
        let server = MockServer::start().await;
        Mock::given(method("GET")).respond_with(ResponseTemplate::new(401).set_body_json(json!({ "error": "unauthorized" }))).mount(&server).await;
        let error = client(&server).request("GET", "/monitors", None).await.unwrap_err();
        assert_eq!(error.kind, ErrorKind::RejectedKey);
        assert!(error.message.contains("rejected the API key"), "{}", error.message);
    }

    #[tokio::test]
    async fn a_400_is_invalid_with_the_workers_message_and_field() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(400).set_body_json(json!({
                "error": "invalid",
                "field": "interval_s",
                "message": "Enter a whole number of seconds from 60 to 86400."
            })))
            .mount(&server)
            .await;
        let error = client(&server).request("POST", "/monitors", Some(json!({}))).await.unwrap_err();
        assert_eq!(error.kind, ErrorKind::Invalid);
        assert_eq!(error.message, "Enter a whole number of seconds from 60 to 86400.");
        assert_eq!(error.field.as_deref(), Some("interval_s"));
    }

    #[tokio::test]
    async fn a_409_is_invalid_with_the_workers_message_and_no_field() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(409).set_body_json(json!({ "error": "limit", "message": "Toesig is limited to 20 monitors." })))
            .mount(&server)
            .await;
        let error = client(&server).request("POST", "/monitors", Some(json!({}))).await.unwrap_err();
        assert_eq!(error.kind, ErrorKind::Invalid);
        assert_eq!(error.message, "Toesig is limited to 20 monitors.");
        assert_eq!(error.field, None);
    }

    #[tokio::test]
    async fn a_404_without_a_message_is_invalid_with_a_sentence_to_show() {
        let server = MockServer::start().await;
        Mock::given(method("GET")).respond_with(ResponseTemplate::new(404).set_body_json(json!({ "error": "not_found" }))).mount(&server).await;
        let error = client(&server).request("GET", "/monitors/9", None).await.unwrap_err();
        assert_eq!(error.kind, ErrorKind::Invalid);
        assert!(!error.message.is_empty());
    }

    #[tokio::test]
    async fn a_server_error_is_a_network_error_with_the_status() {
        let server = MockServer::start().await;
        Mock::given(method("GET")).respond_with(ResponseTemplate::new(500)).mount(&server).await;
        let error = client(&server).request("GET", "/monitors", None).await.unwrap_err();
        assert_eq!(error.kind, ErrorKind::Network);
        assert!(error.message.contains("HTTP 500"), "{}", error.message);
    }

    #[tokio::test]
    async fn an_answer_that_is_not_json_says_the_address_is_not_a_worker() {
        let server = MockServer::start().await;
        Mock::given(method("GET")).respond_with(ResponseTemplate::new(200).set_body_string("<html>hello</html>")).mount(&server).await;
        let error = client(&server).request("GET", "/monitors", None).await.unwrap_err();
        assert_eq!(error.kind, ErrorKind::Invalid);
        assert!(error.message.contains("Worker URL"), "{}", error.message);
    }

    #[test]
    fn refuses_a_url_that_is_not_http_or_https() {
        for url in ["", "toesig.workers.dev", "ftp://toesig.test", "file:///etc/passwd", "http://"] {
            let error = WorkerClient::new(url, "k3y").err().unwrap_or_else(|| panic!("{url:?} was accepted"));
            assert_eq!(error.kind, ErrorKind::Invalid, "{url:?}");
            assert_eq!(error.field.as_deref(), Some("workerUrl"), "{url:?}");
        }
    }

    #[tokio::test]
    async fn refuses_an_unknown_method_and_a_path_without_a_slash() {
        let server = MockServer::start().await;
        let client = client(&server);
        assert_eq!(client.request("PUT", "/monitors", None).await.unwrap_err().kind, ErrorKind::Invalid);
        assert_eq!(client.request("GET", "monitors", None).await.unwrap_err().kind, ErrorKind::Invalid);
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[test]
    fn reads_the_key_from_the_store() {
        let store = MemoryStore::with_key("stored-key");
        let client = client_from(&store, "http://worker.test").unwrap();
        assert_eq!(client.key, "stored-key");
        assert_eq!(client.base_url, "http://worker.test");
    }

    #[test]
    fn without_a_saved_key_it_says_so() {
        let error = client_from(&MemoryStore::default(), "http://worker.test").err().unwrap();
        assert_eq!(error.kind, ErrorKind::NoKey);
        assert!(error.message.contains("API key"), "{}", error.message);
    }

    #[test]
    fn an_unreachable_store_is_a_storage_error() {
        let error = client_from(&MemoryStore::failing("The keyring is locked"), "http://worker.test").err().unwrap();
        assert_eq!(error.kind, ErrorKind::Storage);
        assert!(error.message.contains("The keyring is locked"), "{}", error.message);
    }
}
