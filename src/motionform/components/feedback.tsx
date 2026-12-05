import { AlertTriangle, Check, CheckCircle2, ChevronDown, CircleHelp, Info, X, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react'
import { OrbitPair } from './reference/OrbitPair'
import { DropdownMenu, type MenuItem } from './overlays'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'solid' | 'quiet' | 'outline'; loading?: boolean; icon?: ReactNode }
export function Button({ children, variant = 'outline', loading, icon, className = '', type = 'button', disabled, ...props }: ButtonProps) {
  return <button {...props} type={type} className={`mf-button ${className}`.trim()} data-variant={variant} aria-busy={loading || undefined} disabled={disabled || loading}>{loading ? <OrbitPair size={17} /> : icon}{children}</button>
}

export function IconButton({ label, icon, pressed, className = '', type = 'button', ...props }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { label: string; icon: ReactNode; pressed?: boolean }) {
  return <button {...props} type={type} className={`mf-icon-button ${className}`.trim()} aria-pressed={pressed} aria-label={label} title={label}>{icon}</button>
}

export function SplitButton({ label, icon, onPrimary, items, onSelect }: { label: string; icon?: ReactNode; onPrimary: () => void; items: readonly MenuItem[]; onSelect?: (id: string) => void }) {
  return <span className="mf-split"><Button variant="solid" icon={icon} onClick={onPrimary}>{label}</Button><DropdownMenu label={`${label} seçenekleri`} iconOnly icon={<ChevronDown />} items={items} onSelect={onSelect} /></span>
}

type Tone = 'neutral' | 'success' | 'warning' | 'error'
const toneIcons: Record<Tone, LucideIcon> = { neutral: Info, success: CheckCircle2, warning: AlertTriangle, error: CircleHelp }

export function Toast({ triggerLabel = 'Bildirim göster', title, message, duration = 4500, tone = 'success' }: { triggerLabel?: string; title: string; message?: string; duration?: number; tone?: Tone }) {
  const [episode, setEpisode] = useState(0)
  const [paused, setPaused] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!episode || paused) return
    const timer = window.setTimeout(() => setEpisode(0), Math.max(1000, duration))
    return () => clearTimeout(timer)
  }, [episode, paused, duration])
  const Icon = toneIcons[tone]
  return <div className="mf-toast-demo">
    <button ref={trigger} className="mf-button" type="button" onClick={() => { setPaused(false); setEpisode(value => value + 1) }}>{triggerLabel}</button>
    <div className="mf-toast-slot" onPointerEnter={() => setPaused(true)} onPointerLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false) }}>
      <div role="status" className={episode ? 'mf-toast mf-feedback-surface' : 'mf-sr'} data-tone={tone}>
        {Boolean(episode) && <><Icon aria-hidden="true" /><div><strong>{title}</strong>{message && <small>{message}</small>}</div></>}
      </div>
      {Boolean(episode) && <IconButton className="mf-toast-close" label="Bildirimi kapat" icon={<X />} onClick={() => { setEpisode(0); trigger.current?.focus() }} />}
    </div>
  </div>
}

export function InlineAlert({ title, description, tone = 'warning', onDismiss }: { title: string; description?: string; tone?: Tone; onDismiss?: () => void }) {
  const Icon = toneIcons[tone]
  return <div className="mf-alert mf-feedback-surface" data-tone={tone}>
    <Icon aria-hidden="true" /><div role={tone === 'error' ? 'alert' : 'status'}><strong>{title}</strong>{description && <small>{description}</small>}</div>{onDismiss && <IconButton label="Uyarıyı kapat" icon={<X />} onClick={onDismiss} />}
  </div>
}

export function ProgressBar({ value, label = 'İlerleme', showValue = true }: { value?: number; label?: string; showValue?: boolean }) {
  const percent = value === undefined || !Number.isFinite(value) ? undefined : Math.max(0, Math.min(100, value))
  return <div className="mf-progress" data-indeterminate={percent === undefined || undefined}>
    <div><span>{label}</span>{showValue && <strong>{percent === undefined ? 'Sürüyor' : `%${Math.round(percent)}`}</strong>}</div>
    <progress max={100} value={percent} aria-label={label} className="mf-sr" /><span className="mf-progress-track" aria-hidden="true"><span style={{ '--mf-progress': (percent ?? 0) / 100 } as CSSProperties} /></span>
  </div>
}

export function Skeleton({ loading = true, children, label = 'İçerik yükleniyor' }: { loading?: boolean; children?: ReactNode; label?: string }) {
  return <div className="mf-skeleton" aria-busy={loading}>{loading ? <>
    <span className="mf-sr" role="status">{label}</span><span aria-hidden="true" className="mf-skeleton-shapes"><i /><span><i /><i /></span></span>
  </> : children}</div>
}

export function EmptyState({ title, description, icon, action }: { title: string; description?: string; icon: ReactNode; action?: ReactNode }) {
  return <div className="mf-empty"><span className="mf-empty-icon" aria-hidden="true">{icon}</span><strong>{title}</strong>{description && <p>{description}</p>}{action}</div>
}

export function Badge({ children, tone = 'neutral', dot }: { children: ReactNode; tone?: Tone | 'info'; dot?: boolean }) {
  return <span className="mf-badge" data-tone={tone}>{dot && <i aria-hidden="true" />}{children}</span>
}

export function Tag({ label, onRemove, selected, onToggle }: { label: string; onRemove?: () => void; selected?: boolean; onToggle?: () => void }) {
  return <span className="mf-tag" data-selected={selected || undefined}>
    {onToggle ? <button type="button" aria-pressed={selected ?? false} onClick={onToggle}>{selected && <Check aria-hidden="true" />}{label}</button> : <span>{label}</span>}
    {onRemove && <button type="button" aria-label={`${label} etiketini kaldır`} onClick={onRemove}><X aria-hidden="true" /></button>}
  </span>
}
