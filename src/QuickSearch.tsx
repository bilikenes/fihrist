import { invoke } from '@tauri-apps/api/core'
import { ArrowUpRight, File, Folder } from 'lucide-react'
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import logo from './assets/logo.png?inline'

type SearchResult = { name: string; path: string; isFolder: boolean }
type SearchPage = { items: SearchResult[]; total: number }
type Status = 'idle' | 'searching' | 'ready' | 'indexing' | 'error'

const inTauri = '__TAURI_INTERNALS__' in window
const limit = 8
const searchDelay = 90
const windowWidth = 680
const numberFormat = new Intl.NumberFormat('tr-TR')

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Sorgudaki düz kelimeleri (ext:pdf gibi filtreler hariç) addaki yerlerinde pembe vurgular.
function Highlighted({ text, query }: { text: string; query: string }) {
  const terms = query.split(/\s+/).filter(term => term && !term.includes(':'))
  if (!terms.length) return <>{text}</>
  const pattern = new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'gi')
  return <>{text.split(pattern).map((part, index) => index % 2
    ? <mark key={index}>{part}</mark>
    : <Fragment key={index}>{part}</Fragment>)}</>
}

async function hideWindow() {
  if (inTauri) await invoke('hide_quick_search').catch(() => {})
}

export function QuickSearch() {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<SearchResult[]>([])
  const [total, setTotal] = useState(0)
  const [status, setStatus] = useState<Status>('idle')
  const [selected, setSelected] = useState(0)
  const [refresh, setRefresh] = useState(0)
  const [actionError, setActionError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const generation = useRef(0)

  const hasQuery = Boolean(query.trim())
  // Son satır, sonuçlar varsa "Tüm sonuçları aç" satırıdır.
  const rowCount = items.length + (total > 0 ? 1 : 0)

  // Kısayolla her açılışta: kutuya odaklan, eski sorguyu seç, sonuçları tazele.
  useEffect(() => {
    if (!inTauri) return
    let off: (() => void) | undefined
    let disposed = false
    void import('@tauri-apps/api/event').then(({ listen }) => listen('quick-open', () => {
      input.current?.focus()
      input.current?.select()
      setSelected(0)
      setActionError(null)
      setRefresh(value => value + 1)
    })).then(unlisten => {
      if (disposed) unlisten()
      else off = unlisten
    })
    return () => { disposed = true; off?.() }
  }, [])

  useEffect(() => {
    const request = ++generation.current
    if (!hasQuery) {
      setItems([])
      setTotal(0)
      setStatus('idle')
      return
    }
    setStatus(current => current === 'ready' ? 'ready' : 'searching')
    const timer = window.setTimeout(async () => {
      try {
        const page = await invoke<SearchPage>('search', { query, offset: 0, limit })
        if (generation.current !== request) return
        setItems(page.items)
        setTotal(page.total)
        setSelected(0)
        setStatus('ready')
      } catch (error) {
        if (generation.current !== request) return
        setItems([])
        setTotal(0)
        setStatus(error === 'indexing' ? 'indexing' : 'error')
      }
    }, searchDelay)
    return () => window.clearTimeout(timer)
  }, [hasQuery, query, refresh])

  // Pencere yüksekliği içeriğe göre: boşken yalnızca arama kutusu kadar.
  useLayoutEffect(() => {
    const element = root.current
    if (!element || !inTauri) return
    let last = 0
    const observer = new ResizeObserver(() => {
      const height = Math.ceil(element.getBoundingClientRect().height)
      if (height === last) return
      last = height
      void import('@tauri-apps/api/window').then(({ getCurrentWindow, LogicalSize }) =>
        getCurrentWindow().setSize(new LogicalSize(windowWidth, height))).catch(() => {})
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const openItem = useCallback(async (item: SearchResult, reveal: boolean) => {
    setActionError(null)
    try {
      await invoke('open_result', { path: item.path, reveal })
      await hideWindow()
    } catch (error) {
      setActionError(typeof error === 'string' ? error : 'Açılamadı.')
    }
  }, [])

  const openAll = useCallback(() => {
    if (inTauri) void invoke('open_in_main', { query }).catch(() => {})
  }, [query])

  function choose(index: number, reveal = false) {
    if (index < items.length) void openItem(items[index], reveal)
    else if (total > 0) openAll()
  }

  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      void hideWindow()
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && rowCount) {
      event.preventDefault()
      setSelected(index => Math.min(rowCount - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1))))
    } else if (event.key === 'Enter' && rowCount) {
      event.preventDefault()
      choose(Math.min(selected, rowCount - 1), event.ctrlKey)
    }
  }

  const message = status === 'indexing' ? 'Dosyalar indeksleniyor, birazdan hazır.'
    : status === 'error' ? 'Arama yapılamadı.'
    : status === 'ready' && hasQuery && !items.length ? 'Sonuç bulunamadı.'
    : null

  return (
    <div className="quick" ref={root}>
      <div className="quick-bar" data-active={hasQuery || undefined}>
        <img className="quick-mark" src={logo} alt="" width={36} height={36} draggable={false} />
        <input ref={input} className="quick-input" value={query} autoFocus
          placeholder="Fihrist'te ara…" aria-label="Dosya ve klasör ara" autoComplete="off" spellCheck={false}
          role="combobox" aria-expanded={rowCount > 0} aria-controls="quick-results"
          aria-activedescendant={rowCount ? `quick-row-${selected}` : undefined}
          onChange={event => {
            setQuery(event.target.value)
            setActionError(null)
          }}
          onKeyDown={onKey} />
        {hasQuery && status === 'searching' && <span className="quick-spinner" aria-hidden="true" />}
      </div>

      {rowCount > 0 && (
        <ul className="quick-results" id="quick-results" role="listbox" aria-label="Sonuçlar">
          {items.map((item, index) => {
            const Icon = item.isFolder ? Folder : File
            return (
              <li key={item.path} id={`quick-row-${index}`} role="option" aria-selected={index === selected}
                className="quick-row" onMouseMove={() => setSelected(index)}
                onMouseDown={event => event.preventDefault()}
                onClick={event => void openItem(item, event.ctrlKey)}>
                <Icon size={17} aria-hidden="true" />
                <span className="quick-text">
                  <span className="quick-name"><Highlighted text={item.name} query={query} /></span>
                  <span className="quick-path" title={item.path}>{item.path}</span>
                </span>
              </li>
            )
          })}
          <li id={`quick-row-${items.length}`} role="option" aria-selected={selected === items.length}
            className="quick-row quick-all" onMouseMove={() => setSelected(items.length)}
            onMouseDown={event => event.preventDefault()} onClick={openAll}>
            <ArrowUpRight size={17} aria-hidden="true" />
            <span className="quick-text"><span className="quick-name">Tüm sonuçları Fihrist'te aç</span></span>
            <span className="quick-total">{numberFormat.format(total)} sonuç</span>
          </li>
        </ul>
      )}

      {(actionError || message) && <p className="quick-message" role="status">{actionError ?? message}</p>}
    </div>
  )
}
