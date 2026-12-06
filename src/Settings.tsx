// Başlıktaki dişli düğmesinden açılan ayarlar paneli (ayrı sayfa yok).
import { invoke } from '@tauri-apps/api/core'
import { Check, Download, Keyboard, MonitorSmartphone, Moon, RefreshCw, RotateCcw, Settings as SettingsIcon, Sun } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { IconButton } from './motionform'
import { saveTheme, storedTheme, type ThemeChoice } from './theme'
import { updateLabel, useUpdater } from './updater'
import logo from './assets/logo.png?inline'

type AppSettings = { quickShortcut: string; defaultShortcut: string; shortcutActive: boolean; autostart: boolean }
type Updater = ReturnType<typeof useUpdater>

const themes: { id: ThemeChoice; label: string; icon: typeof Sun }[] = [
  { id: 'system', label: 'Sistem', icon: MonitorSmartphone },
  { id: 'light', label: 'Açık', icon: Sun },
  { id: 'dark', label: 'Koyu', icon: Moon },
]

const keyNames: Record<string, string> = {
  ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', super: 'Win', space: 'Space',
  arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→',
  pageup: 'PgUp', pagedown: 'PgDn', backspace: '⌫', delete: 'Del', insert: 'Ins',
}

function keyLabel(part: string) {
  return keyNames[part] ?? (part.length === 1 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1))
}

/** Tuş olayını Tauri'nin anladığı ada çevirir ("ctrl+alt+space"); desteklenmeyen tuşta null. */
function eventKey(event: KeyboardEvent) {
  const { code } = event
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase()
  if (/^Digit\d$/.test(code)) return code.slice(5)
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code.toLowerCase()
  const named = ['Space', 'Enter', 'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']
  return named.includes(code) ? code.toLowerCase() : null
}

function Keycaps({ shortcut }: { shortcut: string }) {
  return (
    <span className="set-keys">
      {shortcut.split('+').map(part => <kbd key={part}>{keyLabel(part)}</kbd>)}
    </span>
  )
}

function Switch({ checked, label, disabled, onChange }: { checked: boolean; label: string; disabled?: boolean; onChange: (value: boolean) => void }) {
  return (
    <button type="button" role="switch" className="set-switch" aria-checked={checked} aria-label={label}
      disabled={disabled} onClick={() => onChange(!checked)}>
      <span aria-hidden="true" />
    </button>
  )
}

function ShortcutRow({ settings, onChange }: { settings: AppSettings; onChange: (shortcut: string) => Promise<string | null> }) {
  const [recording, setRecording] = useState(false)
  const [hint, setHint] = useState<string | null>(null)
  const button = useRef<HTMLButtonElement>(null)

  const stop = useCallback(() => {
    setRecording(false)
    setHint(null)
  }, [])

  function onKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (!recording) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') return stop()
    // Yalnızca değiştirici tuşa basıldıysa asıl tuşu beklemeye devam et.
    if (['Control', 'Alt', 'Shift', 'Meta', 'AltGraph'].includes(event.key)) return
    const key = eventKey(event)
    if (!key) return setHint('Bu tuş kısayol için kullanılamaz.')
    if (!event.ctrlKey && !event.altKey && !event.metaKey) return setHint('En az bir Ctrl, Alt veya Win tuşu ekle.')
    const parts = [event.ctrlKey && 'ctrl', event.altKey && 'alt', event.shiftKey && 'shift', event.metaKey && 'super', key].filter(Boolean)
    void onChange(parts.join('+')).then(error => {
      if (error) setHint(error)
      else stop()
    })
  }

  const isDefault = settings.quickShortcut === settings.defaultShortcut

  return (
    <div className="set-row set-row-stack">
      <div className="set-label">
        <Keyboard size={16} aria-hidden="true" />
        <div>
          <strong>Hızlı arama kısayolu</strong>
          <small>Her yerden arama kutusunu açar.</small>
        </div>
      </div>
      <div className="set-shortcut">
        <button type="button" ref={button} className="set-shortcut-button" data-recording={recording || undefined}
          aria-label={recording ? 'Yeni kısayol için tuşlara bas' : `Kısayol: ${settings.quickShortcut}. Değiştirmek için tıkla`}
          onClick={() => { setRecording(true); setHint(null) }}
          onKeyDown={onKey} onBlur={stop}>
          {recording ? <span className="set-recording">Tuşlara bas…</span> : <Keycaps shortcut={settings.quickShortcut} />}
        </button>
        {!isDefault && !recording && (
          <IconButton className="set-reset" label="Varsayılana dön" icon={<RotateCcw size={15} />}
            onClick={() => void onChange(settings.defaultShortcut)} />
        )}
      </div>
      {hint
        ? <p className="set-hint" data-tone="error" role="alert">{hint}</p>
        : !settings.shortcutActive && !recording && <p className="set-hint" data-tone="error" role="alert">Bu kısayol şu an başka bir uygulamada kullanılıyor. Yeni bir tane seç.</p>}
    </div>
  )
}

export function SettingsMenu({ updater, inTauri }: { updater: Updater; inTauri: boolean }) {
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [version, setVersion] = useState('')
  const [theme, setTheme] = useState<ThemeChoice>(storedTheme)
  const [error, setError] = useState<string | null>(null)
  const wrap = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open || !inTauri) return
    void invoke<AppSettings>('get_app_settings').then(setSettings).catch(() => {})
    void import('@tauri-apps/api/app').then(({ getVersion }) => getVersion()).then(setVersion).catch(() => {})
  }, [open, inTauri])

  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      wrap.current?.querySelector<HTMLButtonElement>('.set-trigger')?.focus()
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  async function changeAutostart(enabled: boolean) {
    setError(null)
    setSettings(current => current && { ...current, autostart: enabled })
    try {
      const actual = await invoke<boolean>('set_autostart', { enabled })
      setSettings(current => current && { ...current, autostart: actual })
    } catch (reason) {
      setError(typeof reason === 'string' ? reason : 'Ayar değiştirilemedi.')
      setSettings(current => current && { ...current, autostart: !enabled })
    }
  }

  async function changeShortcut(shortcut: string): Promise<string | null> {
    try {
      const saved = await invoke<string>('set_quick_shortcut', { shortcut })
      setSettings(current => current && { ...current, quickShortcut: saved, shortcutActive: true })
      return null
    } catch (reason) {
      return typeof reason === 'string' ? reason : 'Kısayol değiştirilemedi.'
    }
  }

  function chooseTheme(choice: ThemeChoice) {
    setTheme(choice)
    saveTheme(choice)
  }

  const state = updater.state
  const busy = state.kind === 'checking' || state.kind === 'downloading'
  const status = updateLabel(state)

  return (
    <div className="settings" ref={wrap}>
      <IconButton className="set-trigger" label="Ayarlar" icon={<SettingsIcon size={17} />}
        pressed={open} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(value => !value)} />
      {open && (
        <div className="set-pop" role="dialog" aria-label="Ayarlar">
          <div className="set-head">
            <img src={logo} alt="" width={36} height={36} draggable={false} />
            <div>
              <strong>Fihrist</strong>
              {version && <small>Sürüm {version}</small>}
            </div>
          </div>

          <div className="set-section">
            <div className="set-row">
              <div className="set-label">
                <MonitorSmartphone size={16} aria-hidden="true" />
                <div>
                  <strong>Windows ile başlat</strong>
                  <small>Açılışta arka planda, tepside çalışır.</small>
                </div>
              </div>
              <Switch checked={settings?.autostart ?? false} label="Windows ile başlat"
                disabled={!settings} onChange={value => void changeAutostart(value)} />
            </div>

            <div className="set-row set-row-stack">
              <div className="set-label">
                <Sun size={16} aria-hidden="true" />
                <div><strong>Tema</strong></div>
              </div>
              <div className="set-segments" role="radiogroup" aria-label="Tema">
                {themes.map(({ id, label, icon: Icon }) => (
                  <button key={id} type="button" role="radio" aria-checked={theme === id}
                    onClick={() => chooseTheme(id)}>
                    <Icon size={14} aria-hidden="true" />{label}
                  </button>
                ))}
              </div>
            </div>

            {settings && <ShortcutRow settings={settings} onChange={changeShortcut} />}
          </div>

          {error && <p className="set-hint" data-tone="error" role="alert">{error}</p>}

          {inTauri && (
            <div className="set-update">
              {state.kind === 'available' ? (
                <button type="button" className="set-action" data-primary onClick={() => void updater.install()}>
                  <Download size={14} aria-hidden="true" />Güncelle · {state.version}
                </button>
              ) : (
                <button type="button" className="set-action" disabled={busy} onClick={() => void updater.checkNow()}>
                  {state.kind === 'latest' ? <Check size={14} aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" data-spin={busy || undefined} />}
                  Güncellemeleri denetle
                </button>
              )}
              {status && <span className="set-status" data-kind={state.kind} role="status">{status}</span>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
