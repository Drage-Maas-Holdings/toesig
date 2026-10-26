//! The GitHub adapter's parser, on a recorded "latest release" document. HTTP and auth are
//! proved on `mock-it-trust` by #19.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use toesighouer::github::parse_latest;

/// A latest-release document with the tarball, its checksum and an unrelated asset.
const LATEST: &str = r#"{
  "tag_name": "v2",
  "name": "demo v2",
  "draft": false,
  "prerelease": false,
  "assets": [
    {
      "name": "notes.txt",
      "url": "https://api.github.com/repos/Drage-Maas-Holdings/demo/releases/assets/10"
    },
    {
      "name": "demo-v2.tar.gz",
      "url": "https://api.github.com/repos/Drage-Maas-Holdings/demo/releases/assets/11"
    },
    {
      "name": "demo-v2.tar.gz.sha256",
      "url": "https://api.github.com/repos/Drage-Maas-Holdings/demo/releases/assets/12"
    }
  ]
}"#;

/// The same release without its checksum asset.
const WITHOUT_CHECKSUM: &str = r#"{
  "tag_name": "v2",
  "assets": [
    {
      "name": "demo-v2.tar.gz",
      "url": "https://api.github.com/repos/Drage-Maas-Holdings/demo/releases/assets/11"
    }
  ]
}"#;

#[test]
fn the_latest_release_names_its_assets() {
    let release = parse_latest(LATEST).unwrap();

    assert_eq!(release.tag, "v2");
    assert_eq!(
        release.tarball,
        "https://api.github.com/repos/Drage-Maas-Holdings/demo/releases/assets/11"
    );
    assert_eq!(
        release.checksum,
        "https://api.github.com/repos/Drage-Maas-Holdings/demo/releases/assets/12"
    );

    let error = parse_latest(WITHOUT_CHECKSUM).expect_err("a release without a checksum cannot deploy");
    assert!(error.contains("sha256"), "error: {error}");
}
