import { ArrowDown, ArrowUp, ArrowUpDown, Check, ChevronLeft, ChevronRight, House } from 'lucide-react'
import { useState, type CSSProperties, type ReactNode } from 'react'

type Avatar = { id: string; name: string; image?: string; color?: string }
function AvatarFace({ person }: { person: Avatar }) {
  const [failed, setFailed] = useState(false)
  return <span className="mf-avatar" style={{ '--avatar-tint': person.color ?? 'var(--mf-accent)', '--avatar-ink': person.color ? '#161616' : undefined } as CSSProperties} aria-hidden="true">
    {person.image && !failed ? <img src={person.image} alt="" onError={() => setFailed(true)} /> : person.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toLocaleUpperCase('tr')}
  </span>
}

export function AvatarGroup({ people, max = 4, label = 'Ekip üyeleri' }: { people: readonly Avatar[]; max?: number; label?: string }) {
  const shown = Math.max(1, max)
  return <ul className="mf-avatars" aria-label={label}>
    {people.slice(0, shown).map(person => <li key={person.id} title={person.name}><AvatarFace key={person.image ?? person.id} person={person} /><span className="mf-sr">{person.name}</span></li>)}
    {people.length > shown && <li title={people.slice(shown).map(person => person.name).join(', ')}><span className="mf-avatar mf-avatar-overflow" aria-hidden="true">+{people.length - shown}</span><span className="mf-sr">Diğer üyeler, {people.slice(shown).map(person => person.name).join(', ')}</span></li>}
  </ul>
}

export function Pagination({ count, page, defaultPage = 1, onPageChange }: { count: number; page?: number; defaultPage?: number; onPageChange?: (page: number) => void }) {
  const [local, setLocal] = useState(defaultPage)
  const size = Math.max(1, Math.floor(count))
  const current = Math.min(size, Math.max(1, page ?? local))
  function go(next: number) { setLocal(next); onPageChange?.(next) }
  const visible = Array.from(new Set([1, ...(size <= 5 ? [2, 3, 4] : [Math.max(2, current - 1), Math.max(2, current), Math.min(size - 1, current + 1)]), size])).filter(number => number <= size).sort((a, b) => a - b)
  return <nav aria-label="Sayfalama" className="mf-pagination">
    <button type="button" className="mf-icon-button" aria-label="Önceki sayfa" disabled={current <= 1} onClick={() => go(current - 1)}><ChevronLeft /></button>
    {visible.map((number, index) => <span key={number}>
      {index > 0 && number - visible[index - 1] > 1 && <i aria-hidden="true">…</i>}
      <button type="button" className="mf-icon-button" aria-current={number === current ? 'page' : undefined} aria-label={`${number}. sayfa`} onClick={() => go(number)}>{number}</button>
    </span>)}
    <button type="button" className="mf-icon-button" aria-label="Sonraki sayfa" disabled={current >= size} onClick={() => go(current + 1)}><ChevronRight /></button>
  </nav>
}

export interface Crumb { id: string; label: string; href?: string }
export function Breadcrumbs({ items, onSelect }: { items: readonly Crumb[]; onSelect?: (id: string) => void }) {
  return <nav aria-label="Gezinme yolu" className="mf-breadcrumbs"><ol>{items.map((item, index) => {
    const last = index === items.length - 1
    const label = <>{index === 0 && <House aria-hidden="true" />}{item.label}</>
    return <li key={item.id}>{index > 0 && <ChevronRight aria-hidden="true" />}{last ? <span aria-current="page">{label}</span> : item.href ? <a href={item.href} onClick={onSelect && (event => { event.preventDefault(); onSelect(item.id) })}>{label}</a> : <button type="button" onClick={() => onSelect?.(item.id)}>{label}</button>}</li>
  })}</ol></nav>
}

export interface TableColumn<Row> { id: string; label: string; render: (row: Row) => ReactNode; sortValue?: (row: Row) => string | number }
export function DataTable<Row>({ label, rows, columns, rowKey }: { label: string; rows: readonly Row[]; columns: readonly TableColumn<Row>[]; rowKey: (row: Row) => string }) {
  const [sort, setSort] = useState<{ id: string; ascending: boolean }>()
  const column = columns.find(candidate => candidate.id === sort?.id)
  const read = column?.sortValue
  const direction = sort?.ascending ? 1 : -1
  const ordered = read ? [...rows].sort((a, b) => {
    const x = read(a)
    const y = read(b)
    return direction * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'tr', { numeric: true }))
  }) : rows
  return <div className="mf-table-wrap"><table className="mf-table"><caption className="mf-sr">{label}</caption><thead><tr>{columns.map(item => {
    const selected = sort?.id === item.id
    const Glyph = selected ? sort?.ascending ? ArrowUp : ArrowDown : ArrowUpDown
    return <th scope="col" key={item.id} aria-sort={selected ? sort?.ascending ? 'ascending' : 'descending' : undefined}>{item.sortValue ? <button type="button" onClick={() => setSort({ id: item.id, ascending: selected ? !sort?.ascending : true })}>{item.label}<Glyph aria-hidden="true" /></button> : item.label}</th>
  })}</tr></thead><tbody>{ordered.length ? ordered.map(row => <tr key={rowKey(row)}>{columns.map(item => <td key={item.id}>{item.render(row)}</td>)}</tr>) : <tr><td colSpan={Math.max(1, columns.length)} className="mf-muted">Kayıt bulunamadı.</td></tr>}</tbody></table></div>
}

export function StepIndicator({ steps, current, onStepChange, label = 'İşlem adımları' }: { steps: readonly string[]; current: number; onStepChange?: (index: number) => void; label?: string }) {
  const active = Math.max(0, Math.min(steps.length - 1, current))
  return <ol className="mf-steps" aria-label={label}>{steps.map((step, index) => {
    const body = <><span className="mf-step-dot" aria-hidden="true">{index < active ? <Check className="mf-stroke" /> : index + 1}</span><span>{step}</span></>
    return <li key={index} data-current={index === active || undefined} data-done={index < active || undefined}>
      {onStepChange ? <button type="button" aria-current={index === active ? 'step' : undefined} onClick={() => onStepChange(index)}>{body}</button> : <span aria-current={index === active ? 'step' : undefined}>{body}</span>}
    </li>
  })}</ol>
}
