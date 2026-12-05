/// Startup timing notes on stderr: always in development builds, and in release builds when
/// `FIHRIST_TRACE` is set.
macro_rules! trace {
    ($($arg:tt)*) => {
        if $crate::tracing() {
            eprintln!("[fihrist {:>7.3}s] {}", $crate::uptime().as_secs_f64(), format!($($arg)*));
        }
    };
}

mod engine;
mod index;
mod query;
mod journal;
mod windows_shell;

use engine::{Engine, EngineStatus, SearchError, SearchPage};
use std::sync::{
    Arc, OnceLock,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, Instant};
use tauri::{Manager, State, WebviewWindow};

static STARTED: OnceLock<Instant> = OnceLock::new();

fn uptime() -> Duration {
    STARTED.get_or_init(Instant::now).elapsed()
}

fn tracing() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| cfg!(debug_assertions) || std::env::var_os("FIHRIST_TRACE").is_some())
}
use windows::Win32::Foundation::HWND;

#[tauri::command]
async fn engine_status(engine: State<'_, Arc<Engine>>) -> Result<EngineStatus, ()> {
    static FIRST: AtomicBool = AtomicBool::new(true);
    if FIRST.swap(false, Ordering::Relaxed) {
        trace!("interface running (search box ready)");
    }
    let engine = Arc::clone(engine.inner());
    tauri::async_runtime::spawn_blocking(move || engine.status())
        .await
        .map_err(|_| ())
}

#[tauri::command]
async fn search(
    engine: State<'_, Arc<Engine>>,
    query: String,
    offset: u32,
    limit: u32,
) -> Result<SearchPage, SearchError> {
    let engine = Arc::clone(engine.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let result = engine.search(&query, offset, limit);
        trace!(
            "search {query:?}: {} in {:?}",
            match &result {
                Ok(page) => format!("{} results", page.total),
                Err(error) => format!("{error:?}"),
            },
            started.elapsed()
        );
        result
    })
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
    trace!("process started");
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let cache = app.path().app_local_data_dir()?.join("index.bin");
            app.manage(Engine::start(cache));
            trace!("setup done, window opening");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            engine_status,
            search,
            open_result,
            copy_result_text
        ])
        .build(tauri::generate_context!())
        .expect("Fihrist başlatılamadı")
        .run(|app, event| {
            // Keeps the next launch quick: the saved index already has the latest changes.
            if let tauri::RunEvent::Exit = event
                && let Some(engine) = app.try_state::<Arc<Engine>>()
            {
                engine.save_if_changed();
            }
        });
}
