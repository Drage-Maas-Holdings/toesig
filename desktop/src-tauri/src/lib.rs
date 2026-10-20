pub mod api;
pub mod commands;
pub mod error;
pub mod paths;
pub mod secrets;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let paths = paths::resolve(&app.path().app_data_dir()?);
            app.manage(secrets::open_store(&paths));
            app.manage(paths);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![commands::key_status, commands::save_key, commands::api]);

    // Only the e2e builds enable the `wdio` feature, so a normal build has no
    // WebDriver server to reach.
    #[cfg(feature = "wdio")]
    let builder = builder
        .plugin(tauri_plugin_wdio::init())
        .plugin(tauri_plugin_wdio_webdriver::init());

    builder
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
