//! Kullanıcı ayarları: hızlı arama kısayolu (diske kaydedilir) ve Windows ile başlatma.
//! Tema yalnızca arayüzü ilgilendirir; ön yüzde tutulur.

use crate::background;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State, Wry, menu::MenuItem};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

pub const DEFAULT_SHORTCUT: &str = "ctrl+alt+space";
const FILE: &str = "settings.json";

#[derive(Serialize, Deserialize, Default)]
struct Stored {
    quick_shortcut: Option<String>,
}

/// Şu an kayıtlı kısayol (ya da kaydedilemediyse hedeflenen) ve tepsi menüsündeki satırı.
pub struct Shortcuts {
    current: Mutex<String>,
    tray_item: MenuItem<Wry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    quick_shortcut: String,
    default_shortcut: &'static str,
    /// Kısayol sistemde gerçekten kayıtlı mı (başka uygulama almış olabilir).
    shortcut_active: bool,
    autostart: bool,
}

fn path(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_local_data_dir().ok().map(|dir| dir.join(FILE))
}

fn load(app: &AppHandle) -> Stored {
    path(app)
        .and_then(|file| std::fs::read(file).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save(app: &AppHandle, stored: &Stored) -> Result<(), String> {
    let file = path(app).ok_or("Ayar klasörü bulunamadı.")?;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|_| "Ayar klasörü oluşturulamadı.")?;
    }
    let bytes = serde_json::to_vec_pretty(stored).map_err(|_| "Ayarlar yazılamadı.")?;
    std::fs::write(file, bytes).map_err(|_| "Ayarlar kaydedilemedi.".to_owned())
}

/// "ctrl+alt+space" → "Ctrl+Alt+Space"
fn label(shortcut: &str) -> String {
    shortcut
        .split('+')
        .map(|part| {
            let mut chars = part.chars();
            chars.next().map_or_else(String::new, |first| first.to_uppercase().chain(chars).collect())
        })
        .collect::<Vec<_>>()
        .join("+")
}

fn refresh_tray(app: &AppHandle, shortcuts: &Shortcuts, shortcut: &str) {
    let text = label(shortcut);
    let _ = shortcuts.tray_item.set_text(format!("Hızlı arama\t{text}"));
    if let Some(tray) = app.tray_by_id(background::TRAY_ID) {
        let _ = tray.set_tooltip(Some(format!("Fihrist · Hızlı arama: {text}")));
    }
}

/// Açılışta: kayıtlı kısayolu yükler ve sisteme kaydeder. Kaydedilemezse uygulama yine açılır.
pub fn init(app: &AppHandle, tray_item: MenuItem<Wry>) {
    let wanted = load(app).quick_shortcut.unwrap_or_else(|| DEFAULT_SHORTCUT.to_owned());
    let shortcuts = Shortcuts { current: Mutex::new(wanted.clone()), tray_item };
    if app.global_shortcut().register(wanted.as_str()).is_err() {
        trace!("quick search shortcut not registered: {wanted}");
    }
    refresh_tray(app, &shortcuts, &wanted);
    app.manage(shortcuts);
}

#[tauri::command]
pub fn get_app_settings(app: AppHandle, shortcuts: State<'_, Shortcuts>) -> AppSettings {
    let quick_shortcut = shortcuts.current.lock().unwrap().clone();
    let shortcut_active = quick_shortcut
        .parse::<Shortcut>()
        .is_ok_and(|parsed| app.global_shortcut().is_registered(parsed));
    AppSettings {
        quick_shortcut,
        default_shortcut: DEFAULT_SHORTCUT,
        shortcut_active,
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
    }
}

#[tauri::command]
pub fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let launch = app.autolaunch();
    let result = if enabled { launch.enable() } else { launch.disable() };
    result.map_err(|_| "Windows ile başlatma ayarı değiştirilemedi.".to_owned())?;
    Ok(launch.is_enabled().unwrap_or(enabled))
}

#[tauri::command]
pub fn set_quick_shortcut(
    app: AppHandle,
    shortcuts: State<'_, Shortcuts>,
    shortcut: String,
) -> Result<String, String> {
    let shortcut = shortcut.trim().to_lowercase();
    let parsed: Shortcut = shortcut.parse().map_err(|_| "Bu tuş birleşimi geçersiz.".to_owned())?;
    let mut current = shortcuts.current.lock().unwrap();
    if *current == shortcut && app.global_shortcut().is_registered(parsed) {
        return Ok(shortcut);
    }
    let global = app.global_shortcut();
    let previous = current.clone();
    if let Ok(old) = previous.parse::<Shortcut>() {
        let _ = global.unregister(old);
    }
    if global.register(parsed).is_err() {
        // Eskiyi geri koy; kullanıcı kısayolsuz kalmasın.
        let _ = global.register(previous.as_str());
        return Err("Bu kısayol başka bir uygulama tarafından kullanılıyor. Başka bir tuş birleşimi dene.".to_owned());
    }
    save(&app, &Stored { quick_shortcut: Some(shortcut.clone()) })?;
    *current = shortcut.clone();
    refresh_tray(&app, &shortcuts, &shortcut);
    Ok(shortcut)
}
