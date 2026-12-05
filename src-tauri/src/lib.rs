mod everything;
mod windows_shell;

use everything::{DLL_NAME, Everything, SearchError, SearchPage};
#[cfg(debug_assertions)]
use std::path::Path;
use std::sync::Arc;
use tauri::{Manager, State, WebviewWindow, path::BaseDirectory};
use windows::Win32::Foundation::HWND;

#[tauri::command]
async fn engine_status(engine: State<'_, Arc<Everything>>) -> Result<(), SearchError> {
    let engine = Arc::clone(engine.inner());
    tauri::async_runtime::spawn_blocking(move || engine.ready())
        .await
        .map_err(|_| SearchError::QueryFailed)?
}

#[tauri::command]
async fn search(
    engine: State<'_, Arc<Everything>>,
    query: String,
    offset: u32,
    limit: u32,
) -> Result<SearchPage, SearchError> {
    let engine = Arc::clone(engine.inner());
    tauri::async_runtime::spawn_blocking(move || engine.search(&query, offset, limit))
        .await
        .map_err(|_| SearchError::QueryFailed)?
}

#[tauri::command]
async fn open_result(path: String, reveal: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || windows_shell::open_path(&path, reveal))
        .await
        .map_err(|_| "Windows dosya işlemini tamamlayamadı.".to_owned())?
}

#[tauri::command]
async fn copy_result_text(window: WebviewWindow, text: String) -> Result<(), String> {
    on_window_thread(window, move |owner| windows_shell::copy_text(owner, &text)).await
}

async fn on_window_thread<T: Send + 'static>(
    window: WebviewWindow,
    action: impl FnOnce(HWND) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (send, mut receive) = tauri::async_runtime::channel(1);
    let owner_window = window.clone();
    window
        .run_on_main_thread(move || {
            let result = owner_window
                .hwnd()
                .map_err(|_| "Uygulama penceresi bulunamadı.".to_owned())
                .and_then(action);
            let _ = send.try_send(result);
        })
        .map_err(|_| "Windows işlemi başlatılamadı.".to_owned())?;
    receive
        .recv()
        .await
        .ok_or_else(|| "Windows işlemi tamamlanamadı.".to_owned())?
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let dll = app
                .path()
                .resolve(format!("resources/{DLL_NAME}"), BaseDirectory::Resource)?;
            #[cfg(debug_assertions)]
            let dll = if dll.exists() {
                dll
            } else {
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("resources")
                    .join(DLL_NAME)
            };
            app.manage(Arc::new(Everything::new(&dll)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            engine_status,
            search,
            open_result,
            copy_result_text
        ])
        .run(tauri::generate_context!())
        .expect("Awesome Everything başlatılamadı");
}
