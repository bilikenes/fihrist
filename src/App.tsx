import { invoke } from '@tauri-apps/api/core'
import { startDrag } from '@crabnebula/tauri-plugin-drag'
import { Check, ChevronLeft, ChevronRight, Download, ExternalLink, File, Folder, FolderOpen, Search, Type, X } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Button, ContextMenuPopup, EmptyState, IconButton, InlineAlert, TextField } from './motionform'
import { SettingsMenu } from './Settings'
import { TitleBar } from './TitleBar'
import { updateLabel, useUpdater } from './updater'
import logo from './assets/logo.png?inline'
import './styles/copy-feedback.css'

type SearchResult = { name: string; path: string; isFolder: boolean }
type SearchPage = { items: SearchResult[]; total: number }
type Chunk = { page: number; items: SearchResult[] }
type LoadedResults = { query: string; total: number; chunks: Chunk[]; items: SearchResult[]; resetKey: number }
type ExtensionCount = { extension: string; count: number }
type Edge = 'next' | 'prev'
type EngineStatus = { ready: boolean; phase: 'loading' | 'scanning' | 'updating' | 'idle'; items: number }
type MenuPosition = { x: number; y: number; anchored?: boolean; upperY?: number }
type ResultMenu = { item: SearchResult; position: MenuPosition; anchor: HTMLElement }
type CopyField = 'name' | 'path'
type CopyFeedback = { path: string; field: CopyField; cycle: number }

const inTauri = '__TAURI_INTERNALS__' in window
const dragThreshold = 6
const pageSize = 60
const searchDelay = 300
// Yakın kenara bu kadar piksel kalınca bir sonraki/önceki sayfa yüklenir.
const edgeDistance = 360
// Sayfa atlayıcı yalnızca bu kadar sayfa ve üzeri sonuçta görünür; azında kaydırmak yeter.
const jumperMinPages = 5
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
  // Yeni arama ya da sayfa atlamasında değişir; liste başa kaydırılır.
  resetKey: number
  loadingMore: boolean
  onNearEdge: (edge: Edge) => void
  onFirstVisible: (index: number) => void
}

const ResultList = memo(function ResultList({ items, selectedPath, keyboardFocus, feedback, onSelect, onOpen, onCopy, onMenu, resetKey, loadingMore, onNearEdge, onFirstVisible }: ResultListProps) {
  const list = useRef<HTMLUListElement>(null)
  const activeRow = useRef<HTMLLIElement>(null)
  const previousReset = useRef(resetKey)
  const previousFirst = useRef<{ path: string; offset: number } | null>(null)
  const dragStart = useRef<{ x: number; y: number } | null>(null)

  function beginDrag(item: SearchResult) {
    dragStart.current = null
    void startDrag({ item: [item.path], icon: logo }).catch(() => {})
  }

  const checkScroll = useCallback(() => {
    const element = list.current
    if (!element) return
    const { scrollTop, scrollHeight, clientHeight } = element
    if (scrollHeight - scrollTop - clientHeight < edgeDistance) onNearEdge('next')
    if (scrollTop < edgeDistance) onNearEdge('prev')
    const first = element.querySelector<HTMLElement>('#result-0')
    const second = element.querySelector<HTMLElement>('#result-1')
    if (first) {
      const step = second ? second.offsetTop - first.offsetTop : first.offsetHeight
      onFirstVisible(Math.max(0, Math.floor((scrollTop - first.offsetTop + step / 2) / Math.max(1, step))))
    }
  }, [onNearEdge, onFirstVisible])

  // Yeni sonuçta başa dön; başa sayfa eklendiğinde ise görünen satır yerinden oynamasın.
  useLayoutEffect(() => {
    const element = list.current
    if (!element) return
    if (previousReset.current !== resetKey) {
      element.scrollTop = 0
      activeRow.current?.scrollIntoView({ block: 'nearest' })
    } else if (previousFirst.current) {
      const index = items.findIndex(item => item.path === previousFirst.current?.path)
      const row = index > 0 ? element.querySelector<HTMLElement>(`#result-${index}`) : null
      if (row) element.scrollTop += row.offsetTop - previousFirst.current.offset
    }
    previousReset.current = resetKey
    const first = element.querySelector<HTMLElement>('#result-0')
    previousFirst.current = items[0] && first ? { path: items[0].path, offset: first.offsetTop } : null
    // Liste görünümü doldurmuyorsa kaydırma olmadan da devamını getir.
    const frame = window.requestAnimationFrame(checkScroll)
    return () => window.cancelAnimationFrame(frame)
  }, [items, resetKey, checkScroll])

  useEffect(() => {
    if (keyboardFocus) activeRow.current?.scrollIntoView({ block: 'nearest' })
  }, [keyboardFocus, selectedPath])

  return (
    <>
      <div className="column-headings" aria-hidden="true"><span>Ad</span><span>Konum</span></div>
      <ul className="results-list" ref={list} role="listbox" id="search-results" aria-label="Dosya ve klasörler" onScroll={checkScroll}>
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
              <span className="result-path"
                title={active ? `Yolu kopyala · ${item.path}` : item.path}
                onClick={event => {
                  if (!active) return
                  event.stopPropagation()
                  if (event.detail <= 1) onCopy(item)
                }}
                onDoubleClick={event => event.stopPropagation()}>
                <CopyTarget text={item.path} cycle={copied?.field === 'path' ? copied.cycle : undefined} />
              </span>
            </li>
          )
        })}
        {loadingMore && <li className="results-more" aria-hidden="true">Yükleniyor…</li>}
      </ul>
    </>
  )
})

function ExtensionFilter({ extensions, active, onChoose }: {
  extensions: ExtensionCount[]
  active: string | null
  onChoose: (extension: string | null) => void
}) {
  // Seçili uzantı, aramayı daralttıktan sonra listede olmasa da görünür kalır.
  const list = active && !extensions.some(item => item.extension === active)
    ? [{ extension: active, count: 0 }, ...extensions]
    : extensions
  const scroller = useRef<HTMLDivElement>(null)
  // Fare tekeri dikey döner; çip satırını yatay kaydırsın.
  useEffect(() => {
    const element = scroller.current
    if (!element) return
    function onWheel(event: WheelEvent) {
      if (!element || element.scrollWidth <= element.clientWidth) return
      event.preventDefault()
      element.scrollLeft += event.deltaX || event.deltaY
    }
    element.addEventListener('wheel', onWheel, { passive: false })

    // Sürükleyerek kaydırma; sürükleme sonundaki tıklama çipi seçmesin.
    let drag: { x: number; left: number; id: number; moved: boolean } | null = null
    function onDown(event: PointerEvent) {
      if (event.button !== 0 || event.pointerType !== 'mouse') return
      drag = { x: event.clientX, left: element!.scrollLeft, id: event.pointerId, moved: false }
    }
    function onMove(event: PointerEvent) {
      if (!drag || !element) return
      const distance = event.clientX - drag.x
      if (!drag.moved && Math.abs(distance) < 5) return
      if (!drag.moved) {
        drag.moved = true
        element.setPointerCapture(drag.id)
        element.dataset.dragging = ''
      }
      element.scrollLeft = drag.left - distance
    }
    function onUp() {
      if (!drag || !element) return
      if (drag.moved) {
        delete element.dataset.dragging
        const stop = (event: Event) => event.stopPropagation()
        element.addEventListener('click', stop, { capture: true, once: true })
        window.setTimeout(() => element.removeEventListener('click', stop, true), 0)
      }
      drag = null
    }
    element.addEventListener('pointerdown', onDown)
    element.addEventListener('pointermove', onMove)
    element.addEventListener('pointerup', onUp)
    element.addEventListener('pointercancel', onUp)
    return () => {
      element.removeEventListener('wheel', onWheel)
      element.removeEventListener('pointerdown', onDown)
      element.removeEventListener('pointermove', onMove)
      element.removeEventListener('pointerup', onUp)
      element.removeEventListener('pointercancel', onUp)
    }
  }, [])
  return (
    <div className="ext-filter" role="group" aria-label="Uzantıya göre süz">
      <span className="ext-filter-label">Uzantı</span>
      <div className="ext-filter-list" ref={scroller}>
        <button type="button" className="ext-chip" aria-pressed={active === null}
          onMouseDown={event => event.preventDefault()} onClick={() => onChoose(null)}>Tümü</button>
        {list.map(item => (
          <button type="button" key={item.extension} className="ext-chip" aria-pressed={active === item.extension}
            title={item.count ? `${numberFormat.format(item.count)} dosya` : undefined}
            onMouseDown={event => event.preventDefault()}
            onClick={() => onChoose(active === item.extension ? null : item.extension)}>
            .{item.extension}{item.count > 0 && <span className="ext-chip-count">{numberFormat.format(item.count)}</span>}
          </button>
        ))}
      </div>
    </div>
  )
}

function PageJumper({ page, count, onJump }: { page: number; count: number; onJump: (page: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)

  function commit() {
    const value = Number.parseInt(draft ?? '', 10)
    setDraft(null)
    if (Number.isFinite(value)) onJump(Math.min(count, Math.max(1, value)))
  }

  return (
    <nav className="page-jumper" aria-label="Sayfalar">
      <IconButton label="Önceki sayfa" icon={<ChevronLeft />} disabled={page <= 1} onClick={() => onJump(page - 1)} />
      <label className="page-jumper-field">
        <span className="page-jumper-caption">Sayfa</span>
        <input value={draft ?? String(page)} inputMode="numeric" autoComplete="off" spellCheck={false}
          aria-label={`Sayfa numarası, toplam ${numberFormat.format(count)}`}
          style={{ width: `${String(count).length + 2}ch` }}
          onFocus={event => {
            setDraft(String(page))
            event.currentTarget.select()
          }}
          onChange={event => setDraft(event.target.value.replace(/\D/g, ''))}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault()
              commit()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              setDraft(null)
              event.currentTarget.blur()
            }
          }}
          onBlur={() => setDraft(null)} />
        <span className="page-jumper-total">/ {numberFormat.format(count)}</span>
      </label>
      <IconButton label="Sonraki sayfa" icon={<ChevronRight />} disabled={page >= count} onClick={() => onJump(page + 1)} />
    </nav>
  )
}

// Listedeki sıradan, o satırın hangi sayfadan geldiğini bulur.
function pageAt(chunks: Chunk[], index: number) {
  let remaining = index
  for (const chunk of chunks) {
    if (remaining < chunk.items.length) return chunk.page
    remaining -= chunk.items.length
  }
  return chunks.at(-1)?.page ?? 1
}

export function App() {
  const [query, setQuery] = useState('')
  // Listenin başladığı sayfa: arama 1'den başlar, sayfa atlamak bunu değiştirir.
  const [startPage, setStartPage] = useState(1)
  const [result, setResult] = useState<LoadedResults | null>(null)
  const [loadingMore, setLoadingMore] = useState<Edge | null>(null)
  const [firstVisible, setFirstVisible] = useState(0)
  // Atlanan sayfa yüklenene kadar sayaç eski sayfayı göstermesin.
  const [jumpTarget, setJumpTarget] = useState<number | null>(null)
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
  // Uzantı süzgeci: sorguya `ext:xxx` ekler. Seçenekler, süzgeçsiz sorgunun sonuçlarından gelir.
  const [extension, setExtension] = useState<string | null>(null)
  const [extensions, setExtensions] = useState<ExtensionCount[]>([])
  const searchBox = useRef<HTMLDivElement>(null)
  const generation = useRef(0)
  const displayedQuery = useRef('')
  const noticeTimer = useRef<number>(undefined)
  const copyCycle = useRef(0)
  const latestResult = useRef<LoadedResults | null>(null)
  const loadingEdge = useRef<Edge | null>(null)
  latestResult.current = result

  const hasQuery = Boolean(query.trim())
  const fullQuery = extension && hasQuery ? `${query} ext:${extension}` : query
  const selectedIndex = Math.max(0, result?.items.findIndex(item => item.path === selectedPath) ?? 0)
  const selected = result?.items[selectedIndex]
  const activeId = selected ? `result-${selectedIndex}` : undefined
  const totalPages = Math.ceil((result?.total ?? 0) / pageSize)
  const visiblePage = jumpTarget ?? (result ? pageAt(result.chunks, firstVisible) : 1)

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
        const data = await invoke<SearchPage>('search', { query: fullQuery, offset: (startPage - 1) * pageSize, limit: pageSize })
        if (!current || generation.current !== request) return
        if (startPage > 1 && !data.items.length && data.total <= (startPage - 1) * pageSize) {
          setStartPage(Math.max(1, Math.ceil(data.total / pageSize)))
          return
        }
        const searchChanged = displayedQuery.current !== fullQuery
        displayedQuery.current = fullQuery
        setResult({ query: fullQuery, total: data.total, chunks: [{ page: startPage, items: data.items }], items: data.items, resetKey: request })
        setFirstVisible(0)
        setJumpTarget(null)
        setSelectedPath(previous => data.items.some(item => item.path === previous) ? previous : null)
        if (searchChanged) setKeyboardFocus(false)
        setPending(false)
      } catch (error) {
        if (!current || generation.current !== request) return
        if (error === 'indexing') {
          displayedQuery.current = fullQuery
          setResult(null)
          setWaitingForIndex(true)
        } else {
          setSearchError(errorMessage(error))
        }
        setJumpTarget(null)
        setPending(false)
      }
    }, displayedQuery.current === fullQuery ? 0 : searchDelay)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [hasQuery, startPage, fullQuery, retry])

  // Aramadaki dosyaların uzantıları (süzgeç seçilmiş olsa da hepsi görünsün diye süzgeçsiz sorgudan).
  useEffect(() => {
    if (!inTauri || !hasQuery) {
      setExtensions([])
      return
    }
    let current = true
    const timer = window.setTimeout(() => {
      invoke<ExtensionCount[]>('extensions', { query }).then(list => {
        if (current) setExtensions(list)
      }).catch(() => {})
    }, searchDelay)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [hasQuery, query, retry])

  // Kaydırırken listenin altına (ya da sayfa atlandıysa üstüne) bir sayfa daha ekler.
  const loadMore = useCallback(async (edge: Edge) => {
    const current = latestResult.current
    if (!current || loadingEdge.current) return
    const target = edge === 'next' ? current.chunks[current.chunks.length - 1].page + 1 : current.chunks[0].page - 1
    if (target < 1 || target > Math.ceil(current.total / pageSize)) return
    const request = generation.current
    loadingEdge.current = edge
    setLoadingMore(edge)
    try {
      const data = await invoke<SearchPage>('search', { query: current.query, offset: (target - 1) * pageSize, limit: pageSize })
      if (generation.current !== request) return
      // Dizin arada güncellendiyse aynı öğe iki kez gelmesin.
      const seen = new Set(current.items.map(item => item.path))
      const chunk = { page: target, items: data.items.filter(item => !seen.has(item.path)) }
      setResult(previous => {
        if (previous !== current) return previous
        const chunks = edge === 'next' ? [...previous.chunks, chunk] : [chunk, ...previous.chunks]
        return { ...previous, total: data.total, chunks, items: chunks.flatMap(part => part.items) }
      })
      // Üste eklenen satırlar kadar görünen sırayı da kaydır; sayfa sayacı bir an bile geri gitmesin.
      if (edge === 'prev') setFirstVisible(value => value + chunk.items.length)
    } catch {
      // Sessizce bırak: kullanıcı tekrar kaydırınca yeniden denenir.
    } finally {
      if (generation.current === request) {
        loadingEdge.current = null
        setLoadingMore(null)
      }
    }
  }, [])

  useEffect(() => () => window.clearTimeout(noticeTimer.current), [])

  const focusSearch = useCallback(() => {
    searchBox.current?.querySelector('input')?.focus()
  }, [])

  function prepareRequest(willSearch: boolean) {
    generation.current += 1
    loadingEdge.current = null
    setLoadingMore(null)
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
      setExtension(null)
      setResult(null)
      setSelectedPath(null)
      setKeyboardFocus(false)
    }
    setStartPage(1)
    setJumpTarget(null)
    setQuery(value)
  }

  // Hızlı aramadaki "Tüm sonuçları aç": sorguyu buraya alır.
  const changeQueryRef = useRef(changeQuery)
  changeQueryRef.current = changeQuery
  useEffect(() => {
    if (!inTauri) return
    let off: (() => void) | undefined
    let disposed = false
    void import('@tauri-apps/api/event').then(({ listen }) => listen<string>('open-query', event => {
      changeQueryRef.current(event.payload)
      focusSearch()
    })).then(unlisten => {
      if (disposed) unlisten()
      else off = unlisten
    })
    return () => { disposed = true; off?.() }
  }, [focusSearch])

  function chooseExtension(value: string | null) {
    if (value === extension) return
    prepareRequest(hasQuery)
    setStartPage(1)
    setJumpTarget(null)
    setExtension(value)
    focusSearch()
  }

  function jumpToPage(value: number) {
    if (!result || result.query !== fullQuery || pending) return
    focusSearch()
    // Sayfa zaten listede yüklüyse oraya kaydır, değilse listeyi o sayfadan yeniden başlat.
    let index = 0
    for (const chunk of result.chunks) {
      if (chunk.page === value && chunk.items.length) {
        document.getElementById(`result-${index}`)?.scrollIntoView({ block: 'start' })
        return
      }
      index += chunk.items.length
    }
    prepareRequest(true)
    setJumpTarget(value)
    setStartPage(value)
    if (value === startPage) setRetry(count => count + 1)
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
          <span className="app-mark"><img src={logo} alt="" width={46} height={46} draggable={false} /></span>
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
          <SettingsMenu updater={updater} inTauri={inTauri} />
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
        {hasQuery && (extensions.length > 1 || extension) && (
          <ExtensionFilter extensions={extensions} active={extension} onChoose={chooseExtension} />
        )}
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
            onSelect={select} onOpen={open} onCopy={copy} onMenu={showMenu}
            resetKey={result.resetKey} loadingMore={loadingMore === 'next'} onNearEdge={loadMore} onFirstVisible={setFirstVisible} />
        ) : !pending && (
          <div className="results-state">
            <EmptyState title={hasQuery ? 'Sonuç bulunamadı' : 'Dosya ve klasör ara'}
              description={hasQuery ? 'Başka bir ad veya dosya uzantısı dene.' : 'Aramak için bir dosya adı veya ext:pdf gibi bir filtre yaz.'}
              icon={<Search size={22} />} />
          </div>
        )}
      </section>

      <footer className="workspace-footer">
        {totalPages >= jumperMinPages && result && !visibleError && (
          <PageJumper page={visiblePage} count={totalPages} onJump={jumpToPage} />
        )}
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
