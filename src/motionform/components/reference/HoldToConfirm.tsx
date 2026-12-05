import { Check, LockKeyhole } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties } from 'react'

export function HoldToConfirm({ onConfirm, duration = 1100, label = 'Onaylamak için bas' }: {
  onConfirm: () => void; duration?: number; label?: string
}) {
  const [state, setState] = useState<'idle' | 'holding' | 'done'>('idle')
  const [message, setMessage] = useState('')
  const stateRef = useRef(state)
  const started = useRef(0)
  const timer = useRef<number>(0)
  const feedback = useRef<number>(0)
  const pointer = useRef<number | null>(null)
  const length = Math.max(100, duration)

  function update(next: typeof state) { stateRef.current = next; setState(next) }

  function cancel(hint = false) {
    if (stateRef.current !== 'holding') return
    clearTimeout(timer.current)
    pointer.current = null
    update('idle')
    if (hint && performance.now() - started.current < 240) {
      setMessage('Onaylamak için basılı tut.')
      clearTimeout(feedback.current)
      feedback.current = window.setTimeout(() => setMessage(''), 1350)
    }
  }

  useEffect(() => {
    const interrupted = () => cancel()
    window.addEventListener('blur', interrupted)
    document.addEventListener('visibilitychange', interrupted)
    return () => {
      clearTimeout(timer.current)
      clearTimeout(feedback.current)
      window.removeEventListener('blur', interrupted)
      document.removeEventListener('visibilitychange', interrupted)
    }
  }, [])

  function start() {
    if (stateRef.current !== 'idle') return
    clearTimeout(feedback.current)
    setMessage('')
    started.current = performance.now()
    update('holding')
    timer.current = window.setTimeout(() => {
      if (stateRef.current !== 'holding') return
      update('done')
      setMessage('Onaylandı.')
      feedback.current = window.setTimeout(() => { update('idle'); setMessage('') }, 1800)
      onConfirm()
    }, length)
  }

  return <div className="mf-hold-wrap">
    <button type="button" className="mf-hold" aria-label={label} data-state={state} style={{ '--hold-time': `${length}ms` } as CSSProperties}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || stateRef.current !== 'idle') return
        pointer.current = event.pointerId
        event.currentTarget.setPointerCapture(event.pointerId)
        start()
      }}
      onPointerUp={event => { if (pointer.current === event.pointerId) { pointer.current = null; cancel(true) } }}
      onPointerCancel={event => { if (pointer.current === event.pointerId) cancel() }}
      onLostPointerCapture={event => { if (pointer.current === event.pointerId) cancel() }} onBlur={() => cancel()}
      onContextMenu={event => event.preventDefault()} onKeyDown={event => {
        if (event.key === 'Escape') { cancel(); return }
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        if (!event.repeat) start()
      }} onKeyUp={event => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        if (pointer.current === null) cancel(true)
      }}>
      <span className="mf-hold-fill" aria-hidden="true" /><span className="mf-hold-label"><LockKeyhole />{label}</span><Check className="mf-hold-check mf-stroke" aria-hidden="true" />
    </button><span className="mf-hold-note" role="status">{message}</span>
  </div>
}
