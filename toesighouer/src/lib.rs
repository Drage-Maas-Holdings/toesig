//! toesighouer, a standalone JSON API. The routes are in `api`, and storage sits behind
//! `store::Store`, so no handler names a database.

pub mod admin;
pub mod api;
pub mod auth;
pub mod deploy;
pub mod error;
pub mod github;
pub mod releases;
pub mod status;
pub mod store;
pub mod upgrade;
