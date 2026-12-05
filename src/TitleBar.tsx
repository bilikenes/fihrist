import { Copy, Minus, Square, X } from 'lucide-react'
import { useEffect, useState } from 'react'

type WindowAction = 'minimize' | 'toggleMaximize' | 'close'

async function currentWindow() {
  const { getCurrentWindow } = await import('@tauri-apps/api/window')
  return getCurrentWindow()
}

export function TitleBar() {
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    let off: (() => void) | undefined
    let disposed = false
    void (async () => {
      const win = await currentWindow()
      const sync = async () => {
        const value = await win.isMaximized()
        if (!disposed) setMaximized(value)
      }
      await sync()
      const unlisten = await win.onResized(() => { void sync() })
      if (disposed) unlisten()
      else off = unlisten
    })()
    return () => { disposed = true; off?.() }
  }, [])

  const run = async (action: WindowAction) => (await currentWindow())[action]()
  const resizeLabel = maximized ? 'Önceki boyut' : 'Büyüt'

  return (
    <div className="titlebar" data-tauri-drag-region>
      <div className="titlebar-controls">
        <button type="button" className="titlebar-btn" aria-label="Küçült" title="Küçült" onClick={() => void run('minimize')}><Minus size={15} /></button>
        <button type="button" className="titlebar-btn" aria-label={resizeLabel} title={resizeLabel} onClick={() => void run('toggleMaximize')}>
          {maximized ? <Copy size={13} /> : <Square size={12} />}
        </button>
        <button type="button" className="titlebar-btn is-close" aria-label="Kapat" title="Kapat" onClick={() => void run('close')}><X size={16} /></button>
      </div>
    </div>
  )
}
