//! Arka planda çalışma: tepsi simgesi, genel kısayol ve hızlı arama penceresi.
//!
//! Ana pencere kapatılınca uygulama kapanmaz, tepsiye iner; dizin bellekte kaldığı için
//! kısayolla açılan hızlı arama sonuçları beklemeden getirir.

use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

pub const QUICK_SHORTCUT: &str = "ctrl+alt+space";
const QUICK_SHORTCUT_LABEL: &str = "Ctrl+Alt+Space";
/// Windows açılışında başlatılan kopya bu argümanla gelir ve pencere açmadan tepsiye iner.
pub const HIDDEN_ARG: &str = "--hidden";

pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn hide_quick(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("quick") {
        let _ = window.hide();
    }
}

/// Kısayol: hızlı arama kapalıysa imlecin olduğu ekranda açar, açık ve öndeyse kapatır.
pub fn toggle_quick(app: &AppHandle) {
    let Some(window) = app.get_webview_window("quick") else {
        return;
    };
    if window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false) {
        let _ = window.hide();
        return;
    }
    place_on_active_monitor(app, &window);
    let _ = window.show();
    let _ = window.set_focus();
    let _ = app.emit_to("quick", "quick-open", ());
}

/// Yatayda ortalar, dikeyde çalışma alanının beşte birine koyar; pencere aşağı doğru büyür.
fn place_on_active_monitor(app: &AppHandle, window: &WebviewWindow) {
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|point| app.monitor_from_point(point.x, point.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let (Some(monitor), Ok(size)) = (monitor, window.outer_size()) else {
        return;
    };
    let area = monitor.work_area();
    let x = area.position.x + (area.size.width as i32 - size.width as i32) / 2;
    let y = area.position.y + (area.size.height as f64 * 0.2) as i32;
    let _ = window.set_position(PhysicalPosition::new(x, y));
}

pub fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Fihrist'i aç", true, None::<&str>)?;
    // Sekmeden sonrası Windows menüsünde sağa yaslı kısayol metni olarak görünür.
    let quick = MenuItem::with_id(app, "quick", format!("Hızlı arama\t{QUICK_SHORTCUT_LABEL}"), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Çıkış", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quick, &PredefinedMenuItem::separator(app)?, &quit])?;

    let mut builder = TrayIconBuilder::with_id("fihrist")
        .tooltip(format!("Fihrist · Hızlı arama: {QUICK_SHORTCUT_LABEL}"))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "quick" => toggle_quick(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// Windows ile başlamayı yalnızca ilk kurulumda açar; kullanıcı sonradan kapatırsa geri açmaz.
#[cfg(not(debug_assertions))]
pub fn enable_autostart_once(app: &AppHandle) {
    use tauri_plugin_autostart::ManagerExt;
    let Ok(dir) = app.path().app_local_data_dir() else {
        return;
    };
    let marker = dir.join("autostart-initialized");
    if marker.exists() {
        return;
    }
    if app.autolaunch().enable().is_ok() {
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(marker, b"");
    }
}
