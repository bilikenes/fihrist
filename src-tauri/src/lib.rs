/// Startup timing notes on stderr: always in development builds, and in release builds when
/// `FIHRIST_TRACE` is set.
macro_rules! trace {
    ($($arg:tt)*) => {
        if $crate::tracing() {
            eprintln!("[fihrist {:>7.3}s] {}", $crate::uptime().as_secs_f64(), format!($($arg)*));
        }
    };
}

mod background;
mod engine;
mod index;
mod query;
mod journal;
mod settings;
mod windows_shell;

use engine::{Engine, EngineStatus, ExtensionCount, SearchError, SearchPage};
use std::sync::{
    Arc, OnceLock,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, WindowEvent};
use tauri_plugin_global_shortcut::ShortcutState;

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
async fn extensions(engine: State<'_, Arc<Engine>>, query: String) -> Result<Vec<ExtensionCount>, SearchError> {
    let engine = Arc::clone(engine.inner());
    tauri::async_runtime::spawn_blocking(move || engine.extensions(&query))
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

#[tauri::command]
fn hide_quick_search(app: AppHandle) {
    background::hide_quick(&app);
}

/// Hızlı aramadaki sorguyu ana pencerede, tüm sonuçlarıyla açar.
#[tauri::command]
fn open_in_main(app: AppHandle, query: String) {
    background::hide_quick(&app);
    background::show_main(&app);
    let _ = app.emit_to("main", "open-query", query);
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
        // İlk eklenmeli: uygulama tepsideyken yeniden açılırsa ikinci kopya yerine ana pencere öne gelir.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| background::show_main(app)))
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![background::HIDDEN_ARG]),
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        background::toggle_quick(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            let cache = app.path().app_local_data_dir()?.join("index.bin");
            app.manage(Engine::start(cache));
            let quick_item = background::create_tray(app.handle())?;
            // Kısayol başka bir uygulamada kayıtlıysa uygulama yine açılır, yalnızca kısayol çalışmaz.
            settings::init(app.handle(), quick_item);
            #[cfg(not(debug_assertions))]
            background::enable_autostart_once(app.handle());
            if !std::env::args().any(|arg| arg == background::HIDDEN_ARG) {
                background::show_main(app.handle());
            }
            trace!("setup done, window opening");
            Ok(())
        })
        .on_window_event(|window, event| match (window.label(), event) {
            // Kapatınca çıkma, tepsiye in: kısayol ve dizin hazır kalsın. Çıkış tepsi menüsünden.
            ("main", WindowEvent::CloseRequested { api, .. }) => {
                api.prevent_close();
                let _ = window.hide();
            }
            ("quick", WindowEvent::Focused(false)) => {
                let _ = window.hide();
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            engine_status,
            search,
            extensions,
            open_result,
            copy_result_text,
            hide_quick_search,
            open_in_main,
            settings::get_app_settings,
            settings::set_autostart,
            settings::set_quick_shortcut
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
