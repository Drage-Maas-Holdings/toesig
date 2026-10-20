use std::path::{Path, PathBuf};

/// Where the app keeps its files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paths {
    /// Holds the secret file of an end-to-end build. A normal build keeps its
    /// settings in the app data folder through the store plugin, and its key in
    /// the system keyring.
    pub data_dir: PathBuf,
    /// True when an e2e override moved the folder, so the app also swaps the
    /// system keyring for a file.
    pub e2e: bool,
}

/// Works out the paths from the app data folder. A usable `e2e_dir` moves the
/// data folder under it, so a test run never touches the real key.
pub fn resolve_paths(data_dir: &Path, e2e_dir: Option<&Path>) -> Paths {
    match e2e_dir.filter(|dir| !dir.as_os_str().is_empty()) {
        Some(dir) => Paths { data_dir: dir.join("data"), e2e: true },
        None => Paths { data_dir: data_dir.to_path_buf(), e2e: false },
    }
}

/// The e2e folder comes from `TOESIG_E2E_DIR`, which only a `wdio` build reads.
#[cfg(feature = "wdio")]
fn e2e_dir() -> Option<PathBuf> {
    std::env::var_os("TOESIG_E2E_DIR").map(PathBuf::from)
}

#[cfg(not(feature = "wdio"))]
fn e2e_dir() -> Option<PathBuf> {
    None
}

/// The paths for this build: the real ones, or the e2e ones in a `wdio` build.
pub fn resolve(data_dir: &Path) -> Paths {
    resolve_paths(data_dir, e2e_dir().as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_the_app_data_folder_without_an_override() {
        let paths = resolve_paths(Path::new("/home/u/.local/share/app"), None);
        assert_eq!(paths.data_dir, Path::new("/home/u/.local/share/app"));
        assert!(!paths.e2e);
    }

    #[test]
    fn moves_the_data_folder_under_the_override() {
        let paths = resolve_paths(Path::new("/home/u/.local/share/app"), Some(Path::new("/tmp/e2e")));
        assert_eq!(paths.data_dir, Path::new("/tmp/e2e/data"));
        assert!(paths.e2e);
    }

    #[test]
    fn ignores_an_empty_override() {
        let paths = resolve_paths(Path::new("/home/u/.local/share/app"), Some(Path::new("")));
        assert_eq!(paths.data_dir, Path::new("/home/u/.local/share/app"));
        assert!(!paths.e2e);
    }

    #[test]
    fn the_keyring_service_is_the_identifier_the_app_is_built_with() {
        // `data_dir` comes from Tauri, which reads the identifier out of
        // tauri.conf.json, and the keyring service is named after it. A wrong
        // identifier moves the data folder, and a wrong service files the key
        // where nothing finds it, so the two must agree.
        let config = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tauri.conf.json")).unwrap();
        let config: serde_json::Value = serde_json::from_str(&config).unwrap();
        assert_eq!(config["identifier"], crate::secrets::KEYRING_SERVICE);
        assert_eq!(config["identifier"], "com.petrusjohannesmaas.toesig");
    }
}
