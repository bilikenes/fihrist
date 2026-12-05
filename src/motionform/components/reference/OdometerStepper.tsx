import { Minus, Pencil, Plus } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'

export function OdometerStepper({ defaultValue = 8, min = 0, max = 99, onValueChange, label = 'Odometer Stepper', editable = false }: {
  defaultValue?: number; min?: number; max?: number; onValueChange?: (value: number) => void; label?: string; editable?: boolean
}) {
  const id = useId()
  const [reel, setReel] = useState(() => ({ previous: defaultValue, value: Math.min(max, Math.max(min, defaultValue)), key: 0, bump: 0 }))
  const [draft, setDraft] = useState<string | null>(null)
  const current = useRef(reel.value)
  const timer = useRef<number>(0)
  const pressed = useRef<number | null>(null)
  const display = useRef<HTMLDivElement>(null)
  const editor = useRef<HTMLInputElement>(null)
  const editing = useRef(false)
  const selectOnOpen = useRef(false)
  const restoreFocus = useRef(false)
  const isEditing = draft !== null
  const stop = () => { clearTimeout(timer.current); pressed.current = null }
  useEffect(() => {
    window.addEventListener('blur', stop)
    document.addEventListener('visibilitychange', stop)
    return () => { stop(); window.removeEventListener('blur', stop); document.removeEventListener('visibilitychange', stop) }
  }, [])

  useLayoutEffect(() => {
    if (isEditing) {
      editor.current?.focus({ preventScroll: true })
      if (selectOnOpen.current) editor.current?.select()
      else editor.current?.setSelectionRange(editor.current.value.length, editor.current.value.length)
    } else if (restoreFocus.current) {
      restoreFocus.current = false
      display.current?.focus({ preventScroll: true })
    }
  }, [isEditing])

  function set(next: number) {
    const previous = current.current
    const value = Math.min(max, Math.max(min, next))
    if (previous === value) {
      setReel(old => ({ ...old, bump: old.bump + 1 }))
      return false
    }
    current.current = value
    setReel(old => ({ previous, value, key: old.key + 1, bump: 0 }))
    onValueChange?.(value)
    return true
  }

  function press(event: PointerEvent<HTMLButtonElement>, by: number) {
    if (event.button !== 0 || !event.isPrimary || pressed.current !== null) return
    if (editing.current) finishEdit(true, false)
    event.currentTarget.setPointerCapture(event.pointerId)
    pressed.current = event.pointerId
    if (!set(current.current + by)) { stop(); return }
    let delay = 140
    function repeat() {
      if (pressed.current === null || !set(current.current + by)) { stop(); return }
      delay = Math.max(45, delay * .86)
      timer.current = window.setTimeout(repeat, delay)
    }
    timer.current = window.setTimeout(repeat, 420)
  }

  function beginEdit(firstCharacter?: string) {
    if (!editable || editing.current) return
    stop()
    editing.current = true
    selectOnOpen.current = firstCharacter === undefined
    setDraft(firstCharacter ?? String(current.current))
  }

  function finishEdit(commit: boolean, restore: boolean) {
    if (!editing.current) return
    editing.current = false
    restoreFocus.current = restore
    setDraft(null)
    const text = (editor.current?.value ?? draft ?? '').trim()
    if (!commit || !/^-?\d+$/.test(text)) return
    const next = Number(text)
    if (!Number.isFinite(next) || Math.min(max, Math.max(min, next)) === current.current) return
    set(next)
  }

  function keyDown(event: KeyboardEvent) {
    if (editable && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (event.key === 'Enter' || event.key === ' ' || /^\d$/.test(event.key) || (min < 0 && event.key === '-')) {
        event.preventDefault()
        beginEdit(event.key.length === 1 && event.key !== ' ' ? event.key : undefined)
        return
      }
    }
    const directions: Record<string, number> = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }
    if (event.key !== 'Home' && event.key !== 'End' && !(event.key in directions)) return
    event.preventDefault()
    set(event.key === 'Home' ? min : event.key === 'End' ? max : current.current + directions[event.key])
  }

  const width = Math.max(2, String(Math.abs(min)).length, String(Math.abs(max)).length) + (min < 0 ? 1 : 0)
  const before = String(reel.previous).padStart(width, reel.previous < 0 ? ' ' : '0')
  const after = String(reel.value).padStart(width, reel.value < 0 ? ' ' : '0')
  const entered = draft && /^-?\d+$/.test(draft.trim()) ? Number(draft) : Number.NaN
  const actionableValue = Number.isFinite(entered) ? Math.min(max, Math.max(min, entered)) : reel.value

  return <div className="mf-odometer" data-editing={isEditing || undefined}>
    {[-1, 1].map(by => <button key={by} data-side={by} type="button" className="mf-icon-button" aria-label={by < 0 ? 'Azalt' : 'Artır'} aria-disabled={by < 0 ? actionableValue === min : actionableValue === max} onPointerDown={event => press(event, by)} onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop} onClick={event => { if (event.detail === 0) set(current.current + by) }} onContextMenu={event => event.preventDefault()}>{by < 0 ? <Minus /> : <Plus />}</button>)}
    {isEditing ? <div className="mf-reels mf-reels-editor">
      <input ref={editor} type="text" inputMode={min < 0 ? 'decimal' : 'numeric'} autoComplete="off" size={width} aria-label={label} aria-describedby={id}
        value={draft} onChange={event => setDraft(event.target.value)} onBlur={() => finishEdit(true, false)} onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          finishEdit(event.key === 'Enter', true)
        }} />
    </div> : <div ref={display} className="mf-reels" role="spinbutton" tabIndex={0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={reel.value}
      data-editable={editable || undefined} aria-describedby={editable ? id : undefined} onKeyDown={keyDown} onClick={editable ? () => beginEdit() : undefined}>
      <span aria-hidden="true" key={reel.bump} className="mf-reel-pair" data-bump={reel.bump > 0 || undefined} data-direction={reel.value < reel.previous ? 'down' : 'up'}>
        {[...after].map((digit, index) => <span className="mf-reel" key={`${index}-${before[index] === digit ? digit : reel.key}`} data-roll={before[index] !== digit && reel.key > 0 || undefined}><span>{digit}</span>{before[index] !== digit && reel.key > 0 && <span>{before[index]}</span>}</span>)}
      </span>
      {editable && <Pencil aria-hidden="true" className="mf-reel-pencil" />}
    </div>}
    {editable && <span id={id} className="mf-sr">{isEditing ? 'Değeri uygulamak için Enter, iptal için Escape.' : 'Sayı yazmak için değere dokun veya Enter’a bas.'}</span>}
  </div>
}
