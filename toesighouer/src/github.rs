//! The production `ReleaseSource`: GitHub's release API with the repo's read-only token from
//! `$CREDENTIALS_DIRECTORY/github-token`, or the runtime copy the deploy drop-in makes.

use std::path::Path;

use reqwest::Client;
use reqwest::header::{ACCEPT, AUTHORIZATION};
use serde::Deserialize;

use crate::deploy::{DeployError, Release, ReleaseSource};

const API: &str = "https://api.github.com";
/// GitHub refuses a request without one.
const USER_AGENT: &str = "toesighouer";

/// GitHub's release API, holding the token so no caller handles it.
pub struct GitHub {
    client: Client,
    token: String,
}

impl GitHub {
    pub fn new(token: String) -> Result<Self, DeployError> {
        let client = Client::builder()
            .user_agent(USER_AGENT)
            .build()
            .map_err(|error| DeployError::Source(format!("cannot build the GitHub client: {error}")))?;
        Ok(Self { client, token })
    }
}

impl ReleaseSource for GitHub {
    async fn latest(&self, repo: &str) -> Result<Release, DeployError> {
        let response = self
            .client
            .get(format!("{API}/repos/{repo}/releases/latest"))
            .header(AUTHORIZATION, format!("Bearer {}", self.token))
            .header(ACCEPT, "application/vnd.github+json")
            .send()
            .await
            .map_err(|error| DeployError::Source(format!("cannot reach GitHub: {error}")))?
            .error_for_status()
            .map_err(|error| DeployError::Source(format!("GitHub refused the release request: {error}")))?;
        let body = response
            .bytes()
            .await
            .map_err(|error| DeployError::Source(format!("cannot read GitHub's answer: {error}")))?;
        let body = String::from_utf8(body.to_vec())
            .map_err(|_| DeployError::Source("GitHub's answer is not UTF-8".to_owned()))?;
        parse_latest(&body).map_err(DeployError::Source)
    }

    async fn download(&self, url: &str, dest: &Path) -> Result<(), DeployError> {
        let response = self
            .client
            .get(url)
            .header(AUTHORIZATION, format!("Bearer {}", self.token))
            .header(ACCEPT, "application/octet-stream")
            .send()
            .await
            .map_err(|error| DeployError::Source(format!("cannot download {url}: {error}")))?
            .error_for_status()
            .map_err(|error| DeployError::Source(format!("GitHub refused to serve {url}: {error}")))?;
        let bytes = response
            .bytes()
            .await
            .map_err(|error| DeployError::Source(format!("cannot read {url}: {error}")))?;
        std::fs::write(dest, &bytes).map_err(|error| DeployError::io(format!("write {}", dest.display()), error))
    }
}

#[derive(Deserialize)]
struct LatestRelease {
    tag_name: String,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    /// The API URL, which serves the bytes with `Accept: application/octet-stream`.
    url: String,
}

/// Picks the tag and the two assets a deploy needs from a "latest release" document. The repo
/// publishes exactly one `*.tar.gz` and its `*.tar.gz.sha256`.
pub fn parse_latest(json: &str) -> Result<Release, String> {
    let release: LatestRelease =
        serde_json::from_str(json).map_err(|error| format!("cannot read GitHub's release document: {error}"))?;
    let mut tarball: Option<String> = None;
    let mut checksum: Option<String> = None;
    for asset in release.assets {
        if asset.name.ends_with(".tar.gz.sha256") {
            if checksum.replace(asset.url).is_some() {
                return Err("the release has more than one .tar.gz.sha256 asset".to_owned());
            }
        } else if asset.name.ends_with(".tar.gz") && tarball.replace(asset.url).is_some() {
            return Err("the release has more than one .tar.gz asset".to_owned());
        }
    }
    if release.tag_name.is_empty() {
        return Err("the latest release has no tag".to_owned());
    }
    let tarball = tarball.ok_or_else(|| "the latest release has no .tar.gz asset".to_owned())?;
    let checksum = checksum.ok_or_else(|| "the latest release has no .tar.gz.sha256 asset".to_owned())?;
    Ok(Release {
        tag: release.tag_name,
        tarball,
        checksum,
    })
}
