import { ArrowDown, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react'

export function PullToRefresh({ onRefresh, children, label = 'Listeyi yenile' }: { onRefresh: () => void | Promise<void>; children: ReactNode; label?: string }) {
  const [offset, setOffset] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
  const gesture = useRef<{ id: number; origin: number; last: number; time: number; speed: number; distance: number } | null>(null)
  const busy = useRef(false)
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    function cancel() { gesture.current = null; setDragging(false); if (!busy.current) setOffset(0) }
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', cancel)
    return () => { alive.current = false; window.removeEventListener('blur', cancel); document.removeEventListener('visibilitychange', cancel) }
  }, [])

  async function refresh() {
    if (busy.current) return
    busy.current = true
    setState('loading')
    setOffset(43)
    let next: 'done' | 'error' = 'done'
    try { await onRefresh() } catch { next = 'error' }
    busy.current = false
    if (!alive.current) return
    setState(next)
    setOffset(0)
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary || gesture.current || busy.current) return
    if ((event.target as HTMLElement).closest('button,a,input,select,textarea')) return
    gesture.current = { id: event.pointerId, origin: event.clientY, last: event.clientY, time: event.timeStamp, speed: 0, distance: 0 }
    setDragging(true)
    setState('idle')
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const drag = gesture.current
    if (drag?.id !== event.pointerId) return
    const raw = Math.max(0, event.clientY - drag.origin)
    drag.speed = (event.clientY - drag.last) * 1000 / Math.max(1, event.timeStamp - drag.time)
    drag.last = event.clientY
    drag.time = event.timeStamp
    drag.distance = raw < 46 ? raw : 46 + 22 * (1 - Math.exp(-(raw - 46) / 22))
    setOffset(drag.distance)
  }

  function end(event: PointerEvent<HTMLDivElement>, released = false) {
    const drag = gesture.current
    if (drag?.id !== event.pointerId) return
    gesture.current = null
    setDragging(false)
    const fast = event.timeStamp - drag.time < 100 && drag.speed > 420
    if (released && (drag.distance > 45 || (drag.distance > 28 && fast))) void refresh()
    else setOffset(0)
  }

  const message = state === 'loading' ? 'Yenileniyor…' : state === 'done' ? 'Liste güncellendi.' : state === 'error' ? 'Yenileme başarısız. Tekrar deneyin.' : ''
  return <div className="mf-pull-wrap">
    <div className="mf-pull" style={{ '--pull': `${offset}px`, '--draw': Math.min(1, offset / 56), '--ring-opacity': Math.min(1, offset / 30) } as CSSProperties}
      data-drag={dragging || undefined} data-state={state} aria-busy={state === 'loading'} onPointerDown={start} onPointerMove={move} onPointerUp={event => end(event, true)} onPointerCancel={end} onLostPointerCapture={end}>
      <div className="mf-pull-head"><span><ArrowDown /> Çek ve bırak</span><button type="button" className="mf-icon-button" aria-label={label} title={label} disabled={state === 'loading'} onClick={() => void refresh()}><RefreshCw /></button></div>
      <svg className="mf-pull-ring" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" pathLength="1" /></svg>
      <div className="mf-pull-content">{children}</div>
    </div>
    <span role="status" className={state === 'error' ? 'mf-copy-error' : 'mf-sr'}>{message}</span>
  </div>
}
