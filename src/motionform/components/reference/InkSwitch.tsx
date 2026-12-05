import { useRef, useState } from 'react'

export interface InkSwitchProps {
  checked?: boolean
  defaultChecked?: boolean
  onCheckedChange?: (checked: boolean) => void
  label?: string
  disabled?: boolean
}

export function InkSwitch({ checked, defaultChecked = false, onCheckedChange, label = 'Ink Switch', disabled }: InkSwitchProps) {
  const [internal, setInternal] = useState(defaultChecked)
  const on = checked ?? internal
  const control = useRef<HTMLButtonElement>(null)
  const fill = useRef<HTMLSpanElement>(null)
  const knob = useRef<HTMLSpanElement>(null)
  const splash = useRef<HTMLSpanElement>(null)

  function toggle() {
    const next = !on
    setInternal(next)
    onCheckedChange?.(next)
    control.current?.getAnimations({ subtree: true }).forEach(animation => animation.cancel())
    if (control.current?.closest('[data-motion="off"]') || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    knob.current?.animate([{ scale: '1' }, { scale: '1.3 .84', offset: .32 }, { scale: '.94 1.06', offset: .68 }, { scale: '1' }], { duration: 520, easing: 'cubic-bezier(.3,.7,.4,1)' })
    fill.current?.animate(next ? [
      { clipPath: 'circle(0px at 23px 50%)' },
      { clipPath: 'circle(14px at 23px 50%)', offset: .18 },
      { clipPath: 'circle(80px at 23px 50%)' },
    ] : [
      { clipPath: 'circle(80px at 61px 50%)' },
      { clipPath: 'circle(18px at 61px 50%)', offset: .7 },
      { clipPath: 'circle(0px at 61px 50%)' },
    ], { duration: next ? 640 : 460, easing: next ? 'cubic-bezier(.2,.75,.25,1)' : 'cubic-bezier(.5,0,.3,1)' })
    if (next) Array.from(splash.current?.children ?? []).forEach((drop, index) => {
      const angle = (-60 + index * 60) * Math.PI / 180
      const x = Math.cos(angle) * (22 + index * 4)
      const y = Math.sin(angle) * 14
      drop.animate([
        { opacity: 1, transform: 'translate(0,0) scale(1)' },
        { opacity: 1, transform: `translate(${x}px,${y}px) scale(.9)`, offset: .55 },
        { opacity: 0, transform: `translate(${x * 1.25}px,${y * 1.25}px) scale(0)` },
      ], { duration: 460, delay: 40 + index * 30, easing: 'cubic-bezier(.2,.8,.3,1)' })
    })
  }

  return <button className="mf-ink" type="button" role="switch" aria-label={label} aria-checked={on} disabled={disabled} ref={control} onClick={toggle}>
    <span aria-hidden="true" className="mf-ink-fill" ref={fill} />
    <span aria-hidden="true" className="mf-ink-drops" ref={splash}><i /><i /><i /></span>
    <span aria-hidden="true" className="mf-ink-knob" ref={knob} />
  </button>
}
