import { useState, type CSSProperties } from 'react'

export function NotchSlider({ labels = ['XS', 'S', 'M', 'L', 'XL'], defaultIndex = 2, onValueChange, label = 'Notch Slider' }: {
  labels?: readonly string[]; defaultIndex?: number; onValueChange?: (index: number) => void; label?: string
}) {
  const [index, setIndex] = useState(defaultIndex)
  const [dragging, setDragging] = useState(false)
  const max = Math.max(0, labels.length - 1)
  const selected = Math.min(max, Math.max(0, index))
  return <div className="mf-notch" data-drag={dragging || undefined} style={{ '--fraction': max > 0 ? selected / max : .5 } as CSSProperties}>
    <div className="mf-notch-labels" aria-hidden="true">{labels.map((name, i) => <span key={i} data-on={i === selected || undefined}>{name}</span>)}</div>
    <input type="range" min="0" max={max} step="1" value={selected} aria-label={label} aria-valuetext={labels[selected]} disabled={max === 0}
      onChange={event => { const next = event.currentTarget.valueAsNumber; setIndex(next); onValueChange?.(next) }}
      onPointerDown={() => setDragging(true)} onPointerUp={() => setDragging(false)} onPointerCancel={() => setDragging(false)} onLostPointerCapture={() => setDragging(false)} onBlur={() => setDragging(false)} />
    <div className="mf-notch-track" aria-hidden="true"><div className="mf-notch-ticks">{labels.map((_, i) => <i key={i} />)}</div><span className="mf-notch-fill" /><span className="mf-notch-thumb" /></div>
  </div>
}
