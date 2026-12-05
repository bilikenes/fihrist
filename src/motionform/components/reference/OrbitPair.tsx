import type { CSSProperties } from 'react'

export function OrbitPair({ size = 56, duration = 1.4, color = 'currentColor', label = 'Yükleniyor', active = true }: {
  size?: number; duration?: number; color?: string; label?: string; active?: boolean
}) {
  const style = { '--orbit-size': `${Math.max(12, size)}px`, '--orbit-period': `${Math.max(.2, duration)}s`, color } as CSSProperties
  return <span className="mf-orbit" role={active ? 'status' : undefined} aria-label={active ? label : undefined} aria-hidden={active ? undefined : true} data-active={active || undefined} style={style}>
    <span className="mf-orbit-path" aria-hidden="true" /><span className="mf-orbit-star" aria-hidden="true" /><span className="mf-orbit-star mf-orbit-star-b" aria-hidden="true" />
  </span>
}
