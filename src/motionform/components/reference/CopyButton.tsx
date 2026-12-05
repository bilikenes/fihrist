import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

export function CopyButton({ text, label = 'Kopyala' }: { text: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'pending' | 'done' | 'error'>('idle')
  const timer = useRef<number>(0)
  const active = useRef(false)
  useEffect(() => { active.current = true; return () => { active.current = false; clearTimeout(timer.current) } }, [])

  async function copy() {
    if (state === 'pending') return
    clearTimeout(timer.current)
    setState('pending')
    let succeeded = false
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(text)
      succeeded = true
    } catch { /* Report the failed write below. */ }
    if (!active.current) return
    setState(succeeded ? 'done' : 'error')
    if (succeeded) timer.current = window.setTimeout(() => setState('idle'), 1600)
  }

  return <div className="mf-copy-wrap">
    <button type="button" className="mf-button mf-copy" data-state={state} onClick={() => void copy()} aria-label={label} aria-busy={state === 'pending'}>
      <span className="mf-copy-icon" aria-hidden="true"><Copy /><Check className="mf-stroke" /></span>
      <span className="mf-copy-text" aria-hidden="true"><span>{state === 'error' ? 'Tekrar dene' : label}</span><span>Kopyalandı</span></span>
    </button>
    <span className={state === 'error' ? 'mf-copy-error' : 'mf-sr'} role="status">{state === 'done' ? 'Kopyalandı' : state === 'error' ? 'Pano yazımı başarısız.' : ''}</span>
  </div>
}
