import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

export function FormPopup({ anchor, onDismiss, children, matchWidth = false }: {
  anchor: RefObject<HTMLElement | null>; onDismiss: () => void; children: ReactNode; matchWidth?: boolean
}) {
  const panel = useRef<HTMLDivElement>(null)
  const container = anchor.current?.closest('dialog[open], .mf-popover') ?? document.body

  useLayoutEffect(() => {
    const trigger = anchor.current
    const layer = panel.current
    if (!trigger || !layer) return

    function position() {
      if (!trigger || !layer) return
      const rect = trigger.getBoundingClientRect()
      const margin = 8
      const gap = 6
      if (matchWidth) layer.style.width = `${Math.min(rect.width, window.innerWidth - margin * 2)}px`
      const above = rect.bottom + gap + layer.offsetHeight > window.innerHeight - margin && rect.top > window.innerHeight - rect.bottom
      const top = above ? rect.top - gap - layer.offsetHeight : rect.bottom + gap
      const origin = layer.offsetParent?.getBoundingClientRect()
      layer.dataset.above = String(above)
      layer.style.left = `${Math.max(margin, Math.min(rect.left, window.innerWidth - margin - layer.offsetWidth)) - (origin?.left ?? 0)}px`
      layer.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - margin - layer.offsetHeight)) - (origin?.top ?? 0)}px`
    }

    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !trigger?.contains(event.target) && !layer?.contains(event.target)) onDismiss()
    }

    position()
    const observer = new ResizeObserver(position)
    observer.observe(trigger)
    observer.observe(layer)
    document.addEventListener('pointerdown', dismissOutside, true)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    container.addEventListener('animationend', position)
    return () => {
      observer.disconnect()
      document.removeEventListener('pointerdown', dismissOutside, true)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      container.removeEventListener('animationend', position)
    }
  }, [anchor, container, matchWidth, onDismiss])

  return createPortal(<div ref={panel} className="mf-form-popup" data-match-width={matchWidth || undefined}>{children}</div>, container)
}

const firstDate = '0001-01-01'
const lastDate = '9999-12-31'
const millisecondsPerDay = 86_400_000

function utcDate(year: number, month: number, day: number) {
  const date = new Date(0)
  date.setUTCFullYear(year, month, day)
  return date
}

function dateKey(date: Date) {
  const parts = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()]
  return parts.map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0')).join('-')
}

function dateFromKey(key: string) {
  const [year, month, day] = key.split('-').map(Number)
  return utcDate(year, month - 1, day)
}

function daysFrom(key: string, days: number) {
  const date = dateFromKey(key)
  date.setUTCDate(date.getUTCDate() + days)
  if (date.getUTCFullYear() < 1) return firstDate
  if (date.getUTCFullYear() > 9999) return lastDate
  return dateKey(date)
}

function monthsFrom(key: string, months: number) {
  const date = dateFromKey(key)
  const month = utcDate(date.getUTCFullYear(), date.getUTCMonth() + months, 1)
  if (month.getUTCFullYear() < 1) return firstDate
  if (month.getUTCFullYear() > 9999) return lastDate
  const lastDay = utcDate(month.getUTCFullYear(), month.getUTCMonth() + 1, 0).getUTCDate()
  month.setUTCDate(Math.min(date.getUTCDate(), lastDay))
  return dateKey(month)
}

function todayKey() {
  const today = new Date()
  return dateKey(utcDate(today.getFullYear(), today.getMonth(), today.getDate()))
}

export function parseDate(text: string) {
  const source = text.trim()
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(source)
  const local = /^(\d{2})([./]?)(\d{2})\2(\d{4})$/.exec(source)
  const key = iso?.[0] ?? (local && `${local[4]}-${local[3]}-${local[1]}`)
  if (!key || key < firstDate || key > lastDate) return ''
  return dateKey(dateFromKey(key)) === key ? key : ''
}

export function displayDate(key: string) {
  return key.split('-').reverse().join('.')
}

export interface DateRules { min?: string; max?: string; step?: number; base: string }

export function dateError(value: string, rules: DateRules) {
  if (rules.min && value < rules.min) return `${displayDate(rules.min)} veya daha ileri bir gün seç.`
  if (rules.max && value > rules.max) return `${displayDate(rules.max)} veya daha erken bir gün seç.`
  if (rules.step) {
    const steps = (dateFromKey(value).getTime() - dateFromKey(rules.base).getTime()) / (millisecondsPerDay * rules.step)
    if (Math.abs(steps - Math.round(steps)) > 1e-8) return 'İzin verilen tarih aralıklarından bir gün seç.'
  }
  return ''
}

const monthName = new Intl.DateTimeFormat('tr-TR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const dayName = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'full', timeZone: 'UTC' })
const weekdays = [
  ['Pt', 'Pazartesi'], ['Sa', 'Salı'], ['Ça', 'Çarşamba'], ['Pe', 'Perşembe'],
  ['Cu', 'Cuma'], ['Ct', 'Cumartesi'], ['Pa', 'Pazar'],
]

function dateInRange(date: string, rules: DateRules) {
  if (rules.min && date < rules.min) return rules.min
  if (rules.max && date > rules.max) return rules.max
  return date
}

export function CalendarPanel({ id, selected, rules, onSelect, onClose }: {
  id: string; selected: string; rules: DateRules; onSelect: (value: string) => void; onClose: (restore: boolean) => void
}) {
  const today = todayKey()
  const [active, setActive] = useState(() => dateInRange(selected || today, rules))
  const grid = useRef<HTMLTableElement>(null)
  const focusDay = useRef(true)
  const month = dateFromKey(active.slice(0, 7) + '-01')
  const leading = (month.getUTCDay() + 6) % 7
  const days = Array.from({ length: 42 }, (_, index) => utcDate(month.getUTCFullYear(), month.getUTCMonth(), index + 1 - leading))

  useLayoutEffect(() => {
    if (!focusDay.current) return
    focusDay.current = false
    grid.current?.querySelector<HTMLButtonElement>(`[data-date="${active}"]`)?.focus({ preventScroll: true })
  }, [active])

  function move(key: string, focus: boolean) {
    const next = dateInRange(key, rules)
    focusDay.current = focus && next !== active
    setActive(next)
  }

  function gridKeys(event: KeyboardEvent) {
    const weekday = (dateFromKey(active).getUTCDay() + 6) % 7
    const days = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -weekday, End: 6 - weekday }
    if (event.key in days) {
      event.preventDefault()
      move(daysFrom(active, days[event.key as keyof typeof days]), true)
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault()
      move(monthsFrom(active, (event.key === 'PageUp' ? -1 : 1) * (event.shiftKey ? 12 : 1)), true)
    }
  }

  function canMove(by: number) {
    const unit = Math.abs(by) === 12 ? 4 : 7
    return dateInRange(monthsFrom(active, by), rules).slice(0, unit) !== active.slice(0, unit)
  }

  return <div className="mf-calendar" id={id} role="dialog" aria-label="Takvim" onBlur={event => {
    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) onClose(false)
  }} onKeyDown={event => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onClose(true)
  }}>
    <header className="mf-calendar-header">
      <span>
        <button type="button" aria-label="Önceki yıl" aria-disabled={!canMove(-12)} onClick={() => { if (canMove(-12)) move(monthsFrom(active, -12), false) }}><ChevronsLeft /></button>
        <button type="button" aria-label="Önceki ay" aria-disabled={!canMove(-1)} onClick={() => { if (canMove(-1)) move(monthsFrom(active, -1), false) }}><ChevronLeft /></button>
      </span>
      <strong id={id + '-month'} aria-live="polite">{monthName.format(month)}</strong>
      <span>
        <button type="button" aria-label="Sonraki ay" aria-disabled={!canMove(1)} onClick={() => { if (canMove(1)) move(monthsFrom(active, 1), false) }}><ChevronRight /></button>
        <button type="button" aria-label="Sonraki yıl" aria-disabled={!canMove(12)} onClick={() => { if (canMove(12)) move(monthsFrom(active, 12), false) }}><ChevronsRight /></button>
      </span>
    </header>
    <table ref={grid} role="grid" aria-labelledby={id + '-month'} onKeyDown={gridKeys}>
      <thead><tr>{weekdays.map(([short, full]) => <th key={short} scope="col" aria-label={full}>{short}</th>)}</tr></thead>
      <tbody>{Array.from({ length: 6 }, (_, row) => <tr key={row}>{days.slice(row * 7, row * 7 + 7).map((date, column) => {
        const key = dateKey(date)
        if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) return <td key={column} />
        const unavailable = Boolean(dateError(key, rules))
        return <td key={key} aria-selected={key === selected} data-other-month={date.getUTCMonth() !== month.getUTCMonth() || undefined}>
          <button type="button" data-date={key} aria-label={dayName.format(date)} aria-disabled={unavailable || undefined} aria-current={key === today ? 'date' : undefined}
            tabIndex={key === active ? 0 : -1} onClick={() => { if (!unavailable) onSelect(key) }}>{date.getUTCDate()}</button>
        </td>
      })}</tr>)}</tbody>
    </table>
  </div>
}
