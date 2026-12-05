import { invoke } from '@tauri-apps/api/core'
import { startDrag } from '@crabnebula/tauri-plugin-drag'
import { ArrowDown, ArrowUp, Check, Copy, Download, ExternalLink, File, Folder, FolderOpen, Search, Type, X } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Button, ContextMenuPopup, EmptyState, IconButton, InlineAlert, Pagination, TextField } from './motionform'
import { TitleBar } from './TitleBar'
import { updateLabel, useUpdater } from './updater'
import logo from './assets/logo.png?inline'
import './styles/copy-feedback.css'

type SearchResult = { name: string; path: string; isFolder: boolean }
type SearchPage = { items: SearchResult[]; total: number }
type DisplayedPage = SearchPage & { query: string; page: number }
type EngineStatus = { ready: boolean; phase: 'loading' | 'scanning' | 'updating' | 'idle'; items: number }
type MenuPosition = { x: number; y: number; anchored?: boolean; upperY?: number }
type ResultMenu = { item: SearchResult; position: MenuPosition; anchor: HTMLElement }
type CopyField = 'name' | 'path'
type CopyFeedback = { path: string; field: CopyField; cycle: number }

const inTauri = '__TAURI_INTERNALS__' in window
const dragThreshold = 6
const pageSize = 60
const searchDelay = 300
const numberFormat = new Intl.NumberFormat('tr-TR')
const errors: Record<string, string> = {
  invalid_query: 'Arama ifadesi çok uzun veya geçersiz bir karakter içeriyor.',
  query_failed: 'Sorgu tamamlanamadı. Tekrar dene.',
}

function engineState(status: EngineStatus | null) {
  if (!status) return 'checking'
  if (!status.ready) return 'indexing'
  return status.phase === 'idle' ? 'ready' : 'refreshing'
}

function engineLabel(status: EngineStatus | null) {
  if (!status) return 'Başlatılıyor'
  const items = numberFormat.format(status.items)
  if (!status.ready) return status.phase === 'loading' ? 'Yükleniyor' : `İndeksleniyor · ${items}`
  return status.phase === 'idle' ? `${items} öğe` : `Güncelleniyor · ${items} öğe`
}

function errorMessage(error: unknown) {
  return typeof error === 'string' ? errors[error] ?? error : 'İşlem tamamlanamadı.'
}

function parentPath(path: string) {
  const separator = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return path.slice(0, separator === 2 && path[1] === ':' ? 3 : separator)
}

function CopyLabel({ anchor }: { anchor: RefObject<HTMLSpanElement | null> }) {
  const [position, setPosition] = useState<{ left: number; bottom: number } | null>(null)

  useLayoutEffect(() => {
    function place() {
      const target = anchor.current
      const viewport = target?.closest('.results-list')?.getBoundingClientRect()
      const rect = target?.getBoundingClientRect()
      if (!rect || !viewport || rect.bottom <= viewport.top || rect.top >= viewport.bottom) {
        setPosition(null)
        return
      }
      const center = rect.left + rect.width / 2
      setPosition({
        left: Math.max(48, Math.min(window.innerWidth - 48, center)),
        bottom: window.innerHeight - rect.top + 4,
      })
    }
    const frame = window.requestAnimationFrame(place)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [anchor])

  return position && createPortal(
    <span className="plate-copy-toast" role="status" style={position}>
      <Check size={11} strokeWidth={3} aria-hidden="true" />
      Kopyalandı
    </span>,
    document.body,
  )
}

function CopyTarget({ text, cycle, title }: { text: string; cycle?: number; title?: string }) {
  const target = useRef<HTMLSpanElement>(null)
  return (
    <span className="plate-copy-target" data-copied={cycle !== undefined || undefined} ref={target}>
      {cycle !== undefined && <span key={cycle} className="plate-copy-ring" aria-hidden="true" />}
      <span className="plate-copy-text" title={title}>{text}</span>
      {cycle !== undefined && <CopyLabel key={`label-${cycle}`} anchor={target} />}
    </span>
  )
}

type ResultListProps = {
  items: SearchResult[]
  selectedPath: string
  keyboardFocus: boolean
  feedback: CopyFeedback | null
  onSelect: (path: string) => void
  onOpen: (item: SearchResult) => void
  onCopy: (item: SearchResult) => void
  onMenu: (item: SearchResult, position: MenuPosition, anchor: HTMLElement) => void
}

const ResultList = memo(function ResultList({ items, selectedPath, keyboardFocus, feedback, onSelect, onOpen, onCopy, onMenu }: ResultListProps) {
  const list = useRef<HTMLUListElement>(null)
  const activeRow = useRef<HTMLLIElement>(null)
  const previousItems = useRef(items)
  const dragStart = useRef<{ x: number; y: number } | null>(null)

  function beginDrag(item: SearchResult) {
    dragStart.current = null
    void startDrag({ item: [item.path], icon: logo }).catch(() => {})
  }

  useEffect(() => {
    if (keyboardFocus) activeRow.current?.scrollIntoView({ block: 'nearest' })
    else if (previousItems.current !== items && list.current) {
      list.current.scrollTop = 0
      activeRow.current?.scrollIntoView({ block: 'nearest' })
    }
    previousItems.current = items
  }, [items, keyboardFocus, selectedPath])

  return (
    <>
      <div className="column-headings" aria-hidden="true"><span>Ad</span><span>Konum</span></div>
      <ul className="results-list" ref={list} role="listbox" id="search-results" aria-label="Dosya ve klasörler">
        {items.map((item, index) => {
          const active = item.path === selectedPath
          const copied = feedback?.path === item.path ? feedback : null
          const ItemIcon = item.isFolder ? Folder : File
          return (
            <li key={item.path} className="mf-choice-row result-row" role="option" aria-selected={active}
              id={`result-${index}`} ref={active ? activeRow : undefined}
              data-keyboard-focus={active && keyboardFocus || undefined}
              onPointerDown={event => {
                if (event.button !== 0) return
                event.preventDefault()
                dragStart.current = inTauri ? { x: event.clientX, y: event.clientY } : null
              }}
              onPointerMove={event => {
                const start = dragStart.current
                if (!start || !(event.buttons & 1)) return
                if (Math.hypot(event.clientX - start.x, event.clientY - start.y) >= dragThreshold) beginDrag(item)
              }}
              onPointerUp={() => { dragStart.current = null }}
              onPointerLeave={event => {
                if (dragStart.current && event.buttons & 1) beginDrag(item)
              }}
              onClick={() => onSelect(item.path)} onDoubleClick={() => onOpen(item)}
              onContextMenu={event => {
                event.preventDefault()
                onMenu(item, { x: event.clientX, y: event.clientY }, event.currentTarget)
              }}>
              <span className="result-name">
                <ItemIcon size={16} aria-hidden="true" />
                <CopyTarget text={item.name} title={item.name} cycle={copied?.field === 'name' ? copied.cycle : undefined} />
              </span>
              <span className="result-path" data-copyable={active || undefined}
                title={active ? `Yolu kopyala · ${item.path}` : item.path}
                onClick={event => {
                  if (!active) return
                  event.stopPropagation()
                  if (event.detail <= 1) onCopy(item)
                }}
                onDoubleClick={event => event.stopPropagation()}>
                <CopyTarget text={item.path} cycle={copied?.field === 'path' ? copied.cycle : undefined} />
                {active && <Copy size={14} aria-hidden="true" />}
              </span>
            </li>
          )
        })}
      </ul>
    </>
  )
})

export function App() {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [result, setResult] = useState<DisplayedPage | null>(null)
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  const [engine, setEngine] = useState<EngineStatus | null>(null)
  const [waitingForIndex, setWaitingForIndex] = useState(false)
  const [retry, setRetry] = useState(0)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<CopyFeedback | null>(null)
  const [menu, setMenu] = useState<ResultMenu | null>(null)
  const [pending, setPending] = useState(false)
  const searchBox = useRef<HTMLDivElement>(null)
  const generation = useRef(0)
  const displayedQuery = useRef('')
  const noticeTimer = useRef<number>(undefined)
  const copyCycle = useRef(0)

  const hasQuery = Boolean(query.trim())
  const selectedIndex = Math.max(0, result?.items.findIndex(item => item.path === selectedPath) ?? 0)
  const selected = result?.items[selectedIndex]
  const activeId = selected ? `result-${selectedIndex}` : undefined
  const totalPages = Math.ceil((result?.total ?? 0) / pageSize)

  useEffect(() => {
    if (!inTauri) return
    let timer: number | undefined
    let current = true
    async function poll() {
      let busy = true
      try {
        const status = await invoke<EngineStatus>('engine_status')
        if (!current) return
        setEngine(status)
        busy = !status.ready || status.phase !== 'idle'
      } catch {
        // Keep the last known status and try again.
      }
      if (current) timer = window.setTimeout(poll, busy ? 1000 : 5000)
    }
    void poll()
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    if (!engine?.ready || !waitingForIndex) return
    setWaitingForIndex(false)
    if (hasQuery) {
      generation.current += 1
      setPending(true)
      setRetry(value => value + 1)
    }
  }, [engine?.ready, hasQuery, waitingForIndex])

  useEffect(() => {
    if (!hasQuery) return
    const request = generation.current
    let current = true
    const timer = window.setTimeout(async () => {
      try {
        const data = await invoke<SearchPage>('search', { query, offset: (page - 1) * pageSize, limit: pageSize })
        if (!current || generation.current !== request) return
        if (page > 1 && !data.items.length && data.total <= (page - 1) * pageSize) {
          setPage(Math.max(1, Math.ceil(data.total / pageSize)))
          return
        }
        const searchChanged = displayedQuery.current !== query
        displayedQuery.current = query
        setResult({ ...data, query, page })
        setSelectedPath(previous => data.items.some(item => item.path === previous) ? previous : null)
        if (searchChanged) setKeyboardFocus(false)
        setPending(false)
      } catch (error) {
        if (!current || generation.current !== request) return
        if (error === 'indexing') {
          displayedQuery.current = query
          setResult(null)
          setWaitingForIndex(true)
        } else {
          setSearchError(errorMessage(error))
        }
        setPending(false)
      }
    }, displayedQuery.current === query ? 0 : searchDelay)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [hasQuery, page, query, retry])

  useEffect(() => () => window.clearTimeout(noticeTimer.current), [])

  const focusSearch = useCallback(() => {
    searchBox.current?.querySelector('input')?.focus()
  }, [])

  function prepareRequest(willSearch: boolean) {
    generation.current += 1
    setSearchError(null)
    setActionError(null)
    setMenu(null)
    setPending(willSearch)
  }

  function changeQuery(value: string) {
    if (value === query) return
    const willSearch = Boolean(value.trim())
    prepareRequest(willSearch)
    if (!willSearch) {
      displayedQuery.current = ''
      setResult(null)
      setSelectedPath(null)
      setKeyboardFocus(false)
    }
    setPage(1)
    setQuery(value)
  }

  function changePage(value: number) {
    if (result?.query !== query || value === page || pending) return
    prepareRequest(true)
    setPage(value)
    focusSearch()
  }

  function retrySearch() {
    prepareRequest(hasQuery)
    setRetry(value => value + 1)
    focusSearch()
  }

  const select = useCallback((path: string) => {
    setMenu(null)
    setKeyboardFocus(false)
    setSelectedPath(path)
    focusSearch()
  }, [focusSearch])

  const open = useCallback(async (item: SearchResult, reveal = false) => {
    setActionError(null)
    try {
      await invoke('open_result', { path: item.path, reveal })
    } catch (error) {
      setActionError(errorMessage(error))
    }
  }, [])

  const copy = useCallback(async (item: SearchResult, text = item.path, field: CopyField = 'path') => {
    setActionError(null)
    try {
      await invoke('copy_result_text', { text })
      setFeedback({ path: item.path, field, cycle: ++copyCycle.current })
      window.clearTimeout(noticeTimer.current)
      noticeTimer.current = window.setTimeout(() => setFeedback(null), 1200)
    } catch (error) {
      setActionError(errorMessage(error))
    }
  }, [])

  const showMenu = useCallback((item: SearchResult, position: MenuPosition, anchor: HTMLElement) => {
    select(item.path)
    setActionError(null)
    setMenu({ item, position, anchor })
  }, [select])

  const closeMenu = useCallback((restore = true) => {
    setMenu(null)
    if (restore || document.activeElement?.closest('.mf-action-menu')) focusSearch()
  }, [focusSearch])

  function chooseMenuAction(action: string) {
    if (!menu) return
    const { item } = menu
    if (action === 'open') void open(item)
    else if (action === 'reveal') void open(item, true)
    else if (action === 'copy_name') void copy(item, item.name, 'name')
    else if (action === 'copy_folder') void copy(item, parentPath(item.path))
  }

  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && query) {
      event.preventDefault()
      changeQuery('')
      return
    }
    if (!selected || !result) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setKeyboardFocus(true)
      const next = selectedIndex + (event.key === 'ArrowDown' ? 1 : -1)
      setSelectedPath(result.items[Math.min(result.items.length - 1, Math.max(0, next))].path)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      void open(selected, event.ctrlKey)
    } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      const row = document.getElementById(`result-${selectedIndex}`)
      row?.scrollIntoView({ block: 'nearest' })
      const rect = row?.getBoundingClientRect()
      if (row && rect) showMenu(selected, { x: rect.left + 16, y: rect.bottom, anchored: true, upperY: rect.top }, row)
    } else if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'c') {
      event.preventDefault()
      void copy(selected)
    }
  }

  const updater = useUpdater(inTauri)
  const updateText = updateLabel(updater.state)

  const visibleError = searchError
  const indexing = hasQuery && waitingForIndex && !pending

  return (
    <>
    {inTauri && <TitleBar />}
    <main className="workspace">
      <header className="workspace-header">
        <div className="identity">
          <span className="app-mark"><img src={logo} alt="" width={34} height={34} draggable={false} /></span>
          <h1>Fihrist</h1>
        </div>
        <div className="header-status">
          {(updater.state.kind === 'available' || updater.state.kind === 'downloading') && (
            <Button icon={<Download size={14} aria-hidden="true" />}
              loading={updater.state.kind === 'downloading'} onClick={() => void updater.install()}>
              {updater.state.kind === 'available' ? `Güncelle · ${updater.state.version}` : updateText}
            </Button>
          )}
          <span className="engine-status" data-engine={engineState(engine)} role="status">
            <span aria-hidden="true" />{engineLabel(engine)}
          </span>
        </div>
      </header>

      <section className="search-panel" aria-label="Dosya arama">
        <div className="search-box" ref={searchBox}>
          <Search className="search-icon" size={20} aria-hidden="true" />
          <TextField label="Dosya ve klasör ara" id="file-search" value={query}
            placeholder="Dosya veya klasör adı" autoFocus autoComplete="off" spellCheck={false}
            role="combobox" aria-autocomplete="list" aria-expanded={Boolean(selected)}
            aria-controls={selected ? 'search-results' : undefined} aria-activedescendant={activeId}
            onChange={event => changeQuery(event.target.value)} onKeyDown={onSearchKey} />
          {query && <IconButton className="clear-search" label="Aramayı temizle" icon={<X size={17} />} onClick={() => {
            changeQuery('')
            focusSearch()
          }} />}
        </div>
      </section>

      <section className="results-panel" aria-label="Arama sonuçları" aria-busy={pending}>
        <div className="results-heading">
          <h2>Sonuçlar</h2>
          <span role="status">{pending ? 'Aranıyor…' : result && !visibleError ? `${numberFormat.format(result.total)} sonuç` : ''}</span>
        </div>
        {actionError && <InlineAlert title={actionError} tone="error" onDismiss={() => setActionError(null)} />}
        {indexing ? (
          <div className="results-state">
            <EmptyState title="Dosyalar indeksleniyor"
              description="İlk tarama birkaç dakika sürebilir. Bitince arama kendiliğinden yapılacak."
              icon={<Search size={22} />} />
          </div>
        ) : visibleError ? (
          <div className="results-state">
            <InlineAlert title="Arama yapılamadı" description={visibleError} tone="error" />
            <Button onClick={retrySearch}>Tekrar dene</Button>
          </div>
        ) : result && selected ? (
          <ResultList items={result.items} selectedPath={selected.path} keyboardFocus={keyboardFocus} feedback={feedback}
            onSelect={select} onOpen={open} onCopy={copy} onMenu={showMenu} />
        ) : !pending && (
          <div className="results-state">
            <EmptyState title={hasQuery ? 'Sonuç bulunamadı' : 'Dosya ve klasör ara'}
              description={hasQuery ? 'Başka bir ad veya dosya uzantısı dene.' : 'Aramak için bir dosya adı veya ext:pdf gibi bir filtre yaz.'}
              icon={<Search size={22} />} />
          </div>
        )}
      </section>

      <footer className="workspace-footer">
        {totalPages > 1 && result && !visibleError && (
          <Pagination count={totalPages} page={result.page} onPageChange={changePage} />
        )}
        <span className="key-hint"><kbd><ArrowUp size={12} /></kbd><kbd><ArrowDown size={12} /></kbd> Gezin <kbd>Enter</kbd> Aç</span>
      </footer>
      {menu && result?.items.some(item => item.path === menu.item.path) && (
        <ContextMenuPopup label="Dosya işlemleri" focusFirst={Boolean(menu.position.anchored)} position={menu.position} anchor={menu.anchor}
          items={[
            { id: 'open', label: 'Aç', icon: <ExternalLink aria-hidden="true" /> },
            { id: 'reveal', label: 'Klasörde göster', icon: <FolderOpen aria-hidden="true" /> },
            { id: 'copy_name', label: 'Adı kopyala', icon: <Type aria-hidden="true" /> },
            { id: 'copy_folder', label: 'Üst klasör yolunu kopyala', icon: <Folder aria-hidden="true" />,
              disabled: !parentPath(menu.item.path) || parentPath(menu.item.path) === menu.item.path },
          ]} onSelect={chooseMenuAction} onClose={closeMenu} />
      )}
    </main>
    </>
  )
}
