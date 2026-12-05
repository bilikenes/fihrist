import { Plus } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'

export interface RadialAction { id: string; label: string; icon: ReactNode }
export function RadialMenu({ actions, onSelect, label = 'Radial Menu' }: { actions: readonly RadialAction[]; onSelect?: (id: string) => void; label?: string }) {
  const [open, setOpen] = useState(false)
  const group = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const groupId = useId()
  useLayoutEffect(() => {
    if (open) group.current?.querySelector('button')?.focus({ preventScroll: true })
  }, [open])

  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  return <div className="mf-radial" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }} onKeyDown={event => {
    if (event.key === 'Escape' && open) { event.stopPropagation(); close() }
    if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || !open) return
    event.preventDefault()
    const options = Array.from(group.current?.querySelectorAll('button') ?? [])
    const index = options.indexOf(document.activeElement as HTMLButtonElement)
    const delta = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + delta + options.length) % options.length
    options[next]?.focus()
  }}>
    <button type="button" className="mf-radial-main" ref={trigger} aria-label={label} aria-expanded={open} aria-controls={groupId} onClick={() => open ? close() : setOpen(true)}><Plus /></button>
    <div ref={group} id={groupId} className="mf-radial-actions" data-open={open || undefined} inert={!open}>
      {actions.map((action, index) => {
        const angle = (200 + index * 140 / Math.max(1, actions.length - 1)) * Math.PI / 180
        const style = { '--x': `${Math.cos(angle) * 66}px`, '--y': `${Math.sin(angle) * 66 + 20}px`, '--n': index } as CSSProperties
        return <button key={action.id} type="button" style={style} aria-label={action.label} title={action.label} onClick={() => { close(); onSelect?.(action.id) }}>{action.icon}</button>
      })}
    </div>
  </div>
}
