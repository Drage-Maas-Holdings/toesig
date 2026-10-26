use serde::Serialize;
use std::fmt;

/// What went wrong, so a screen can react to the kind and not parse the text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorKind {
    /// No admin API key is saved.
    NoKey,
    /// The Worker could not be reached, or answered with an error.
    Network,
    /// The Worker answered 401, so it refused the saved key.
    RejectedKey,
    /// The request is wrong: the Worker answered 400, 404 or 409, or the URL is not a URL.
    Invalid,
    /// The keyring or the disk failed.
    Storage,
}

/// The error every command returns. `message` is ready to show as it is. `field`
/// names the form field an `invalid` error belongs to, when the Worker said which.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppError {
    pub kind: ErrorKind,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
}

impl AppError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into(), field: None }
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Invalid, message)
    }

    pub fn storage(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Storage, message)
    }

    pub fn with_field(mut self, field: impl Into<String>) -> Self {
        self.field = Some(field.into());
        self
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<String> for AppError {
    /// Keyring and file errors arrive as plain text.
    fn from(message: String) -> Self {
        Self::storage(message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serialises_the_kind_in_snake_case_next_to_the_message() {
        let json = serde_json::to_value(AppError::new(ErrorKind::RejectedKey, "No.")).unwrap();
        assert_eq!(json, serde_json::json!({ "kind": "rejected_key", "message": "No." }));
    }

    #[test]
    fn serialises_the_field_when_there_is_one() {
        let json = serde_json::to_value(AppError::invalid("Too short.").with_field("interval_s")).unwrap();
        assert_eq!(json, serde_json::json!({ "kind": "invalid", "message": "Too short.", "field": "interval_s" }));
    }

    #[test]
    fn names_every_kind_the_screens_react_to() {
        let kinds = [ErrorKind::NoKey, ErrorKind::Network, ErrorKind::RejectedKey, ErrorKind::Invalid, ErrorKind::Storage];
        let names: Vec<_> = kinds.iter().map(|k| serde_json::to_value(k).unwrap()).collect();
        assert_eq!(names, ["no_key", "network", "rejected_key", "invalid", "storage"]);
    }

    #[test]
    fn plain_text_errors_become_storage_errors() {
        let error: AppError = String::from("disk full").into();
        assert_eq!(error, AppError::storage("disk full"));
    }
}
