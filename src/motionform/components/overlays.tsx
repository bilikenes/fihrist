import { Check, ChevronDown, ChevronsUpDown, Command, Ellipsis, Search, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export interface MenuItem { id: string; label: string; icon?: ReactNode; disabled?: boolean; checked?: boolean }
type MenuProps = { items: readonly MenuItem[]; onSelect?: (id: string) => void }
type Position = { x: number; y: number; anchored?: boolean; upperY?: number }

function ActionMenu({ items, onSelect, position, id, close, anchor, label, focusLast = false, focusFirst = true }: MenuProps & {
  position: Position; id: string; close: (restore?: boolean) => void; anchor: HTMLElement | null; label: string; focusLast?: boolean; focusFirst?: boolean
}) {
  const panel = useRef<HTMLDivElement>(null)
  const itemButtons = () => Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)') ?? [])

  useLayoutEffect(() => {
    if (!panel.current) return
    const menu = panel.current
    const width = menu.offsetWidth
    const height = menu.offsetHeight
    menu.style.left = `${Math.max(8, Math.min(position.x, innerWidth - width - 8))}px`
    const above = position.anchored && position.y + height > innerHeight - 8 && (position.upperY ?? 0) > height
    if (above) menu.dataset.above = ''
    menu.style.top = `${Math.max(8, above ? (position.upperY ?? 0) - height - 6 : Math.min(position.y, innerHeight - height - 8))}px`
    const buttons = itemButtons()
    if (focusLast || focusFirst) (focusLast ? buttons.at(-1) : buttons[0])?.focus({ preventScroll: true })
    if (!buttons.length || !(focusLast || focusFirst)) menu.focus({ preventScroll: true })
  }, [position, focusLast, focusFirst])

  useEffect(() => {
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !anchor?.contains(event.target)) close(false)
    }
    function reposition(event: Event) {
      if (event.type === 'scroll' && event.target instanceof Node && panel.current?.contains(event.target)) return
      close(false)
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, { passive: true, capture: true })
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, true)
    }
  }, [anchor, close])

  return createPortal(<div ref={panel} role="menu" aria-label={label} id={id} tabIndex={-1} className="mf-menu mf-action-menu" onKeyDown={event => {
    const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End']
    if (event.key === 'Tab') { close(); return }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return }
    const buttons = itemButtons()
    if (!buttons.length) return
    const current = buttons.indexOf(event.target as HTMLButtonElement)
    if (keys.includes(event.key)) {
      event.preventDefault()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
      buttons[next].focus()
    } else if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const ordered = [...buttons.slice(current + 1), ...buttons.slice(0, current + 1)]
      ordered.find(button => button.textContent?.trim().toLocaleLowerCase('tr').startsWith(event.key.toLocaleLowerCase('tr')))?.focus()
    }
  }}>
    {items.map((item, index) => <button key={item.id} className="mf-choice-row" type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked} disabled={item.disabled} tabIndex={-1} style={{ '--item': Math.min(index, 5) } as CSSProperties} onClick={() => { close(); onSelect?.(item.id) }}>
      {item.icon}<span>{item.label}</span>{item.checked !== undefined && <Check className="mf-choice-mark" aria-hidden="true" />}
    </button>)}
  </div>, document.body)
}

export function DropdownMenu({ label = 'Seçenekler', icon, iconOnly = false, items, onSelect }: MenuProps & { label?: string; icon?: ReactNode; iconOnly?: boolean }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const [position, setPosition] = useState<Position>()
  const [last, setLast] = useState(false)
  function open(fromEnd = false) {
    const rect = trigger.current?.getBoundingClientRect()
    if (!rect) return
    setLast(fromEnd)
    setPosition({ x: rect.left, y: rect.bottom + 7, upperY: rect.top, anchored: true })
  }
  function close(restore = true) { setPosition(undefined); if (restore) trigger.current?.focus({ preventScroll: true }) }
  return <>
    <button ref={trigger} type="button" className={iconOnly ? 'mf-icon-button' : 'mf-button'} aria-label={label} title={iconOnly ? label : undefined} aria-haspopup="menu" aria-expanded={Boolean(position)} aria-controls={position ? id : undefined} onClick={() => position ? close() : open()} onKeyDown={event => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); open(event.key === 'ArrowUp') }
    }}>{iconOnly ? icon ?? <Ellipsis /> : <>{icon}{label}<ChevronDown className="mf-menu-caret" /></>}</button>
    {position && <ActionMenu label={label} id={id} anchor={trigger.current} position={position} items={items} onSelect={onSelect} close={close} focusLast={last} />}
  </>
}

export function ContextMenu({ label = 'Bağlam menüsü', items, onSelect, children }: MenuProps & { label?: string; children: ReactNode }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const [position, setPosition] = useState<Position>()
  function byTrigger() {
    const rect = trigger.current?.getBoundingClientRect()
    if (rect) setPosition({ x: rect.left + 12, y: rect.bottom - 8 })
  }
  function close(restore = true) { setPosition(undefined); if (restore) trigger.current?.focus({ preventScroll: true }) }
  return <>
    <button type="button" className="mf-context-trigger" ref={trigger} aria-label={label} aria-haspopup="menu" aria-expanded={Boolean(position)} aria-controls={position ? id : undefined} onClick={() => position ? close() : byTrigger()} onContextMenu={event => {
      event.preventDefault(); setPosition({ x: event.clientX, y: event.clientY })
    }} onKeyDown={event => {
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) { event.preventDefault(); byTrigger() }
    }}>{children}</button>
    {position && <ActionMenu label={label} id={id} anchor={trigger.current} position={position} items={items} onSelect={onSelect} close={close} />}
  </>
}

export function ContextMenuPopup({ label, position, anchor, items, onSelect, onClose, focusFirst = true }: MenuProps & {
  label: string
  focusFirst?: boolean
  position: Position
  anchor: HTMLElement | null
  onClose: (restore?: boolean) => void
}) {
  const id = useId()
  return <ActionMenu label={label} id={id} position={position} anchor={anchor} items={items} onSelect={onSelect} close={onClose} focusFirst={focusFirst} />
}

function useNotchedTrack(length: number, onCommit: (index: number) => void) {
  const [preview, setPreview] = useState<number | null>(null)
  const gesture = useRef<{ id: number; x: number; y: number; dragging: boolean } | null>(null)
  const ignoreClick = useRef(false)

  function cancel() {
    gesture.current = null
    setPreview(null)
  }

  useEffect(() => {
    window.addEventListener('blur', cancel)
    return () => window.removeEventListener('blur', cancel)
  }, [])

  function position(event: ReactPointerEvent<HTMLDivElement>) {
    const track = event.currentTarget
    const bounds = track.getBoundingClientRect()
    const style = getComputedStyle(track)
    const leftPadding = parseFloat(style.paddingLeft)
    const usable = track.clientWidth - leftPadding - parseFloat(style.paddingRight)
    const slot = (event.clientX - bounds.left - track.clientLeft - leftPadding) / (usable / length) - .5
    return Math.max(0, Math.min(length - 1, slot))
  }

  return {
    preview,
    handlers: {
      onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
        if (!event.isPrimary || event.button !== 0 || length < 2) return
        ignoreClick.current = false
        gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false }
      },
      onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
        const pointer = gesture.current
        if (pointer?.id !== event.pointerId) return
        if (!pointer.dragging) {
          const x = Math.abs(event.clientX - pointer.x)
          const y = Math.abs(event.clientY - pointer.y)
          if (y > 6 && y > x) { cancel(); return }
          if (x < 6) return
          pointer.dragging = true
          event.currentTarget.setPointerCapture(event.pointerId)
        }
        setPreview(position(event))
      },
      onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
        const pointer = gesture.current
        if (pointer?.id !== event.pointerId) return
        if (pointer.dragging) {
          ignoreClick.current = true
          onCommit(Math.round(position(event)))
        }
        cancel()
      },
      onPointerCancel(event: ReactPointerEvent<HTMLDivElement>) {
        if (gesture.current?.id === event.pointerId) cancel()
      },
      onLostPointerCapture(event: ReactPointerEvent<HTMLDivElement>) {
        if (event.target === event.currentTarget && gesture.current?.id === event.pointerId) cancel()
      },
      onPointerLeave(event: ReactPointerEvent<HTMLDivElement>) {
        if (gesture.current?.id === event.pointerId && !gesture.current.dragging) cancel()
      },
      onClickCapture(event: MouseEvent<HTMLDivElement>) {
        if (!ignoreClick.current || event.detail === 0) return
        ignoreClick.current = false
        event.preventDefault()
        event.stopPropagation()
      },
      onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key !== 'Escape' || !gesture.current) return
        const id = gesture.current.id
        ignoreClick.current = gesture.current.dragging
        cancel()
        if (event.currentTarget.hasPointerCapture(id)) event.currentTarget.releasePointerCapture(id)
        event.stopPropagation()
      },
    },
  }
}

export interface TabOption { id: string; label: string; content: ReactNode }
export function Tabs({ options, label = 'Sekmeler', defaultValue, onValueChange }: { options: readonly TabOption[]; label?: string; defaultValue?: string; onValueChange?: (value: string) => void }) {
  const id = useId()
  const [value, setValue] = useState(defaultValue)
  const active = Math.max(0, options.findIndex(option => option.id === value))
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  function select(index: number) {
    const option = options[index]
    if (!option) return
    setValue(option.id)
    onValueChange?.(option.id)
  }
  const track = useNotchedTrack(options.length, index => {
    if (index !== active) select(index)
    buttons.current[index]?.focus({ preventScroll: true })
  })
  const shown = track.preview ?? active
  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : event.key === 'ArrowRight' ? (index + 1) % options.length : event.key === 'ArrowLeft' ? (index - 1 + options.length) % options.length : -1
    if (next < 0) return
    event.preventDefault(); select(next); buttons.current[next]?.focus()
  }
  return <div className="mf-tabs">
    <div {...track.handlers} role="tablist" aria-label={label} className="mf-tab-list mf-notch-choice" data-drag={track.preview !== null || undefined} style={{ '--active-index': shown, '--tab-length': Math.max(1, options.length) } as CSSProperties}>
      {options.length > 0 && <span className="mf-notch-choice-thumb" aria-hidden="true" />}
      {options.map((option, index) => <button key={option.id} id={`${id}-tab-${index}`} type="button" role="tab" aria-selected={index === active} aria-controls={`${id}-panel-${index}`} data-indicated={index === Math.round(shown) || undefined} tabIndex={index === active ? 0 : -1} ref={node => { buttons.current[index] = node }} onKeyDown={event => move(event, index)} onClick={() => select(index)}><span>{option.label}</span></button>)}
    </div>
    {options.map((option, index) => <div key={option.id} className="mf-tab-content" id={`${id}-panel-${index}`} role="tabpanel" aria-labelledby={`${id}-tab-${index}`} tabIndex={0} hidden={index !== active}>{option.content}</div>)}
  </div>
}

export function SegmentedControl({ label, options, defaultValue, onValueChange }: { label: string; options: readonly { id: string; label: string }[]; defaultValue?: string; onValueChange?: (value: string) => void }) {
  const id = useId()
  const [value, setValue] = useState(defaultValue ?? options[0]?.id)
  const active = Math.max(0, options.findIndex(option => option.id === value))
  const inputs = useRef<(HTMLInputElement | null)[]>([])
  function select(index: number) {
    const option = options[index]
    if (!option || option.id === value) return
    setValue(option.id)
    onValueChange?.(option.id)
  }
  const track = useNotchedTrack(options.length, index => {
    select(index)
    inputs.current[index]?.focus({ preventScroll: true })
  })
  const shown = track.preview ?? active
  return <fieldset className="mf-segments"><legend>{label}</legend>
    <div {...track.handlers} className="mf-segment-track mf-notch-choice" data-drag={track.preview !== null || undefined} style={{ '--active-index': shown, '--tab-length': Math.max(1, options.length) } as CSSProperties}>
      {options.length > 0 && <span aria-hidden="true" className="mf-notch-choice-thumb" />}
      {options.map((option, index) => <label key={option.id} data-indicated={index === Math.round(shown) || undefined}><input ref={node => { inputs.current[index] = node }} className="mf-sr" type="radio" name={id} checked={index === active} onChange={() => select(index)} /><span>{option.label}</span></label>)}
    </div>
  </fieldset>
}

export function Accordion({ items, defaultOpen }: { items: readonly TabOption[]; defaultOpen?: string }) {
  const [value, setValue] = useState(defaultOpen)
  const id = useId()
  return <div className="mf-accordion">{items.map((item, index) => {
    const open = value === item.id
    return <div key={item.id} className="mf-accordion-entry" data-open={open || undefined}>
      <h3><button type="button" id={`${id}-heading-${index}`} aria-expanded={open} aria-controls={`${id}-panel-${index}`} onClick={() => setValue(open ? undefined : item.id)}>{item.label}<ChevronDown /></button></h3>
      <div className="mf-accordion-panel" id={`${id}-panel-${index}`} role="region" aria-labelledby={`${id}-heading-${index}`} inert={!open}><div>{item.content}</div></div>
    </div>
  })}</div>
}

export function Tooltip({ label, text, icon }: { label: string; text: string; icon?: ReactNode }) {
  const id = useId()
  const [dismissed, setDismissed] = useState(false)
  const [toggled, setToggled] = useState(false)
  return <span className="mf-tooltip-wrap" data-dismissed={dismissed || undefined} data-toggled={toggled || undefined} onPointerEnter={() => setDismissed(false)} onBlur={() => { setDismissed(false); setToggled(false) }}>
    <button type="button" className={icon ? 'mf-icon-button' : 'mf-button'} aria-label={label} aria-describedby={id} onFocus={() => setDismissed(false)} onClick={() => { setDismissed(toggled); setToggled(!toggled) }} onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); setDismissed(true); setToggled(false) }
    }}>{icon ?? label}</button><span role="tooltip" id={id} className="mf-tooltip">{text}</span>
  </span>
}

export function Popover({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState({ x: 0, y: 0, above: false })
  function close(restore = true) { setOpen(false); if (restore) trigger.current?.focus({ preventScroll: true }) }
  useLayoutEffect(() => {
    if (!open || !panel.current || !trigger.current) return
    const position = trigger.current.getBoundingClientRect()
    const width = panel.current.offsetWidth
    const height = panel.current.offsetHeight
    const above = position.bottom + 7 + height > innerHeight - 8 && position.top > height + 8
    setPlacement({ x: Math.max(8, Math.min(position.left, innerWidth - width - 8)), y: Math.max(8, Math.min(above ? position.top - height - 7 : position.bottom + 7, innerHeight - height - 8)), above })
    panel.current.querySelector('button')?.focus({ preventScroll: true })
  }, [open])
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !wrap.current?.contains(event.target) && !panel.current?.contains(event.target)) close(false) }
    const move = () => close(false)
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('resize', move)
    window.addEventListener('scroll', move, { passive: true })
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', move); window.removeEventListener('scroll', move) }
  }, [open])
  return <div className="mf-popover-wrap" ref={wrap}>
    <button type="button" className="mf-button" ref={trigger} aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>{label}<ChevronsUpDown className="mf-menu-caret" /></button>
    {open && createPortal(<div ref={panel} id={id} role="group" aria-label={title} className="mf-popover" data-above={placement.above || undefined} style={{ left: placement.x, top: placement.y }} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    }}><div className="mf-popover-head"><strong>{title}</strong><button type="button" className="mf-icon-button" aria-label="Kapat" onClick={() => close()}><X /></button></div>{children}</div>, document.body)}
  </div>
}

type DialogProps = { label: string; title: string; description?: string; children: ReactNode | ((close: () => void) => ReactNode); onOpenChange?: (open: boolean) => void }
function Modal({ label, title, description, children, onOpenChange, variant = 'dialog', icon }: DialogProps & { variant?: 'dialog' | 'drawer'; icon?: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const [open, setOpen] = useState(false)
  function close() { dialog.current?.close() }
  return <>
    <button className="mf-button" type="button" ref={trigger} onClick={() => { setOpen(true); dialog.current?.showModal(); onOpenChange?.(true) }}>{icon}{label}</button>
    <dialog className={`mf-dialog mf-dialog-${variant}`} ref={dialog} aria-labelledby={id} aria-describedby={description ? id + '-description' : undefined} onClose={() => {
      setOpen(false); trigger.current?.focus({ preventScroll: true }); onOpenChange?.(false)
    }} onClick={event => { if (event.target === event.currentTarget) close() }}>
      <div className="mf-dialog-body">
        <div className="mf-dialog-head"><h2 id={id}>{title}</h2><button type="button" className="mf-icon-button" aria-label="Kapat" onClick={close}><X /></button></div>
        {description && <p id={id + '-description'}>{description}</p>}
        {open && (typeof children === 'function' ? children(close) : children)}
      </div>
    </dialog>
  </>
}

export function Dialog(props: DialogProps) { return <Modal {...props} /> }
export function Drawer(props: DialogProps) { return <Modal {...props} variant="drawer" /> }

export interface CommandItem { id: string; label: string; detail?: string; icon?: ReactNode }
export function CommandPalette({ items, onSelect, label = 'Komutları aç' }: { items: readonly CommandItem[]; onSelect?: (id: string) => void; label?: string }) {
  return <Modal label={label} title="Komut paleti" icon={<Command />}>
    {close => <CommandSearch items={items} onSelect={id => { close(); onSelect?.(id) }} />}
  </Modal>
}

function CommandSearch({ items, onSelect }: { items: readonly CommandItem[]; onSelect: (id: string) => void }) {
  const id = useId()
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const matches = items.filter(item => `${item.label} ${item.detail ?? ''}`.toLocaleLowerCase('tr').includes(query.toLocaleLowerCase('tr')))
  useLayoutEffect(() => { search.current?.focus() }, [])
  return <div className="mf-command">
    <label className="mf-command-search"><Search aria-hidden="true" /><input ref={search} role="combobox" aria-label="Komut ara" aria-autocomplete="list" aria-expanded="true" aria-controls={id} aria-activedescendant={matches[active] ? `${id}-${active}` : undefined} placeholder="Komut ara…" value={query} onChange={event => { setQuery(event.target.value); setActive(0) }} onKeyDown={event => {
      if (!matches.length) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const next = (active + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length
        setActive(next)
        document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: 'nearest' })
      }
      if (event.key === 'Enter' && matches[active]) { event.preventDefault(); onSelect(matches[active].id) }
    }} /></label>
    <ul role="listbox" id={id} aria-label="Komutlar">{matches.length ? matches.map((item, index) => <li key={item.id} id={`${id}-${index}`} role="option" aria-selected={index === active} onPointerMove={() => setActive(index)} onPointerDown={event => event.preventDefault()} onClick={() => onSelect(item.id)}>{item.icon}<span>{item.label}</span>{item.detail && <small>{item.detail}</small>}</li>) : <li role="presentation" className="mf-muted">Komut bulunamadı.</li>}</ul>
  </div>
}
