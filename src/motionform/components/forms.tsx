import { CalendarDays, Check, ChevronDown, Eye, EyeOff, Minus, Plus, Search, Upload, X } from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type DragEvent, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type TextareaHTMLAttributes } from 'react'
import { CalendarPanel, dateError, displayDate, FormPopup, parseDate, type DateRules } from './form-popups'

type FieldMeta = { label: string; hint?: string; error?: string }
type FieldProps = InputHTMLAttributes<HTMLInputElement> & FieldMeta
type FieldFrameProps = FieldMeta & { id: string; descriptionId: string; children: ReactNode; action?: ReactNode; icon?: ReactNode; disabled?: boolean; expanded?: boolean }

function FieldFrame({ id, label, hint, error, descriptionId, children, action, icon, disabled, expanded }: FieldFrameProps) {
  return <div className="mf-field" data-invalid={Boolean(error) || undefined} data-disabled={disabled || undefined}>
    <label htmlFor={id} className="mf-field-label">{label}</label>
    <div className="mf-field-control" data-expanded={expanded || undefined}>{icon}{children}{action}</div>
    {(error || hint) && <span id={descriptionId} className="mf-field-hint" aria-live={error ? 'polite' : undefined}>{error || hint}</span>}
  </div>
}

export function TextField({ label, hint, error, id, disabled, ...input }: FieldProps) {
  const generated = useId()
  const fieldId = id ?? generated
  return <FieldFrame id={fieldId} disabled={disabled} label={label} hint={hint} error={error} descriptionId={generated + '-help'}>
    <input {...input} id={fieldId} disabled={disabled} aria-invalid={Boolean(error) || undefined} aria-describedby={hint || error ? generated + '-help' : input['aria-describedby']} />
  </FieldFrame>
}

export function Textarea({ label, hint, error, id, disabled, ...input }: TextareaHTMLAttributes<HTMLTextAreaElement> & FieldMeta) {
  const generated = useId()
  const fieldId = id ?? generated
  return <FieldFrame id={fieldId} disabled={disabled} label={label} hint={hint} error={error} descriptionId={generated + '-help'}>
    <textarea rows={3} {...input} id={fieldId} disabled={disabled} aria-invalid={Boolean(error) || undefined} aria-describedby={hint || error ? generated + '-help' : input['aria-describedby']} />
  </FieldFrame>
}

export function SearchField({ label = 'Ara', placeholder = 'Bir şey yaz…', value, onValueChange }: { label?: string; placeholder?: string; value?: string; onValueChange?: (value: string) => void }) {
  const id = useId()
  const [draft, setDraft] = useState('')
  const text = value ?? draft
  function change(next: string) { setDraft(next); onValueChange?.(next) }
  return <FieldFrame id={id} label={label} descriptionId={id + '-help'} icon={<Search className="mf-field-icon" aria-hidden="true" />} action={text && <button type="button" className="mf-icon-button mf-field-action" aria-label="Aramayı temizle" onClick={event => { change(''); event.currentTarget.parentElement?.querySelector('input')?.focus() }}><X /></button>}>
    <input id={id} type="search" placeholder={placeholder} value={text} onChange={event => change(event.target.value)} />
  </FieldFrame>
}

export function PasswordField({ label = 'Parola', hint, error, id, disabled, ...input }: FieldProps) {
  const generated = useId()
  const fieldId = id ?? generated
  const [visible, setVisible] = useState(false)
  return <FieldFrame id={fieldId} disabled={disabled} label={label} hint={hint} error={error} descriptionId={generated + '-help'}
    action={<button type="button" className="mf-icon-button mf-field-action" aria-label="Parolayı göster" aria-pressed={visible} aria-controls={fieldId} disabled={disabled} onClick={() => setVisible(state => !state)}>{visible ? <EyeOff /> : <Eye />}</button>}>
    <input {...input} id={fieldId} type={visible ? 'text' : 'password'} disabled={disabled} aria-invalid={Boolean(error) || undefined} aria-describedby={hint || error ? generated + '-help' : undefined} />
  </FieldFrame>
}

export function NumberField({ label, defaultValue = 1, min = 0, max = 100, step = 1, onValueChange }: { label: string; defaultValue?: number; min?: number; max?: number; step?: number; onValueChange?: (value: number) => void }) {
  const id = useId()
  const [draft, setDraft] = useState(String(Math.min(max, Math.max(min, defaultValue))))
  function commit(value: number) {
    const bounded = Math.min(max, Math.max(min, Number.isFinite(value) ? value : min))
    setDraft(String(bounded)); onValueChange?.(bounded)
  }
  const number = draft ? Number(draft) : min
  const roundedStep = (delta: number) => Number((number + delta * step).toFixed(10))
  return <FieldFrame id={id} label={label} descriptionId={id + '-help'} action={<span className="mf-number-buttons">
    <button type="button" className="mf-icon-button mf-field-action" aria-label="Değeri azalt" disabled={number <= min} onClick={() => commit(roundedStep(-1))}><Minus /></button>
    <button type="button" className="mf-icon-button mf-field-action" aria-label="Değeri artır" disabled={number >= max} onClick={() => commit(roundedStep(1))}><Plus /></button>
  </span>}>
    <input id={id} type="number" inputMode="decimal" min={min} max={max} step={step} value={draft} onChange={event => {
      setDraft(event.target.value)
      const value = event.target.valueAsNumber
      if (value >= min && value <= max) onValueChange?.(value)
    }} onBlur={() => { if (!draft || number < min || number > max) commit(number) }} />
  </FieldFrame>
}

export function Checkbox({ label, ...input }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label: string }) {
  return <label className="mf-checkbox"><input {...input} type="checkbox" className="mf-sr" /><span className="mf-check-square" aria-hidden="true"><Check className="mf-stroke" /></span><span>{label}</span></label>
}

export interface FormOption { value: string; label: string; disabled?: boolean }
export function RadioGroup({ label, options, defaultValue, onValueChange, name }: { label: string; options: readonly FormOption[]; defaultValue?: string; onValueChange?: (value: string) => void; name?: string }) {
  const id = useId()
  return <fieldset className="mf-radio-group"><legend>{label}</legend>
    <div className="mf-radio-options">
      {options.map(option => <label key={option.value} className="mf-choice-row">
        <input className="mf-sr" type="radio" name={name ?? id} value={option.value} defaultChecked={defaultValue === option.value} disabled={option.disabled} onChange={() => onValueChange?.(option.value)} />
        <span className="mf-radio-label">{option.label}</span>
        <Check className="mf-choice-mark" aria-hidden="true" />
      </label>)}
    </div>
  </fieldset>
}

export function Select({ label, options, value, defaultValue, onValueChange }: { label: string; options: readonly FormOption[]; value?: string; defaultValue?: string; onValueChange?: (value: string) => void }) {
  const id = useId()
  const anchor = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [local, setLocal] = useState(defaultValue)
  const [highlight, setHighlight] = useState(-1)
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  const list = useRef<HTMLUListElement>(null)
  const typeahead = useRef({ prefix: '', last: 0 })
  const enabled = options.flatMap((option, index) => option.disabled ? [] : [index])
  const match = options.findIndex(option => option.value === (value ?? local))
  const selected = match >= 0 ? match : enabled[0] ?? -1
  const active = enabled.includes(highlight) ? highlight : enabled[0] ?? -1
  const listId = id + '-list'

  useLayoutEffect(() => {
    if (!open || active < 0) return
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  const close = useCallback(() => {
    setOpen(false)
    typeahead.current.prefix = ''
  }, [])

  function show(next = selected, byKeyboard = false) {
    setHighlight(enabled.includes(next) ? next : enabled[0] ?? -1)
    setKeyboardFocus(byKeyboard)
    setOpen(true)
  }

  function choose(index: number) {
    const option = options[index]
    if (!option || option.disabled) return
    setLocal(option.value)
    close()
    if (index !== selected) onValueChange?.(option.value)
  }

  function keyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const { key } = event
    if (key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (open && (key === 'Enter' || key === ' ')) {
      event.preventDefault()
      choose(active)
    } else if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
      event.preventDefault()
      const position = enabled.indexOf(active)
      const next = key === 'Home' ? enabled[0] : key === 'End' ? enabled.at(-1) : enabled[(Math.max(0, position) + (key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length]
      if (open) {
        setHighlight(next ?? -1)
        setKeyboardFocus(true)
      } else show(key === 'Home' || key === 'End' ? next : selected, true)
    } else if (key.length === 1 && key !== ' ' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault()
      const letter = key.toLocaleLowerCase('tr')
      const typing = typeahead.current
      typing.prefix = event.timeStamp - typing.last > 550 || typing.prefix === letter ? letter : typing.prefix + letter
      typing.last = event.timeStamp
      const pivot = enabled.indexOf(open ? active : selected) + 1
      const order = typing.prefix.length === 1 ? [...enabled.slice(pivot), ...enabled.slice(0, pivot)] : enabled
      const result = order.find(index => options[index].label.toLocaleLowerCase('tr').startsWith(typing.prefix))
      if (result === undefined) return
      if (open) {
        setHighlight(result)
        setKeyboardFocus(true)
      } else show(result, true)
    }
  }

  return <div className="mf-select-field" ref={anchor}>
    <FieldFrame id={id} label={label} descriptionId={id + '-help'} expanded={open}>
      <button type="button" className="mf-select-trigger" id={id} role="combobox" aria-label={label} aria-haspopup="listbox" aria-expanded={open}
        aria-controls={open ? listId : undefined} aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        disabled={!enabled.length} onKeyDown={keyDown} onBlur={close} onClick={event => open ? close() : show(selected, event.detail === 0)}>
        <span>{options[selected]?.label ?? 'Seçenek yok'}</span><ChevronDown className="mf-select-caret" aria-hidden="true" />
      </button>
    </FieldFrame>
    {open && <FormPopup anchor={anchor} matchWidth onDismiss={close}>
      <ul id={listId} ref={list} className="mf-select-list" role="listbox" aria-label={label}>
        {options.map((option, index) => <li key={option.value} id={`${listId}-${index}`} className="mf-choice-row" role="option" aria-selected={index === selected} aria-disabled={option.disabled || undefined}
          data-active={index === active || undefined} data-keyboard-focus={keyboardFocus && index === active || undefined} onPointerDown={event => event.preventDefault()}
          onPointerMove={event => {
            if (event.pointerType !== 'mouse' || option.disabled) return
            setKeyboardFocus(false)
            setHighlight(index)
          }} onClick={() => choose(index)}>
          <span>{option.label}</span><Check className="mf-choice-mark" aria-hidden="true" />
        </li>)}
      </ul>
    </FormPopup>}
  </div>
}

export function Combobox({ label, options, onValueChange, placeholder = 'Yaz ve seç…' }: { label: string; options: readonly FormOption[]; onValueChange?: (value: string) => void; placeholder?: string }) {
  const id = useId()
  const [draft, setDraft] = useState('')
  const [selection, setSelection] = useState<FormOption>()
  const [open, setOpen] = useState(false)
  const [index, setIndex] = useState(-1)
  const results = options.filter(option => draft === selection?.label || option.label.toLocaleLowerCase('tr').includes(draft.toLocaleLowerCase('tr')))
  function choose(option: FormOption) {
    if (option.disabled) return
    setSelection(option); setDraft(option.label); setOpen(false); setIndex(-1); onValueChange?.(option.value)
  }
  function close() { setOpen(false); setIndex(-1); setDraft(selection?.label ?? '') }

  return <div className="mf-combobox" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) close() }}>
    <FieldFrame id={id} label={label} descriptionId={id + '-help'} action={<ChevronDown className="mf-select-caret" aria-hidden="true" />}>
      <input id={id} role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={id + '-list'} aria-activedescendant={open && results[index] ? `${id}-${index}` : undefined}
        placeholder={placeholder} value={draft} onClick={() => setOpen(true)} onChange={event => { setDraft(event.target.value); setIndex(-1); setOpen(true) }} onKeyDown={event => {
          if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close() }
          if (event.key === 'Enter' && open && results[index]) { event.preventDefault(); choose(results[index]) }
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault(); setOpen(true)
          const indexes = results.flatMap((option, candidate) => option.disabled ? [] : [candidate])
          if (!indexes.length) return
          const position = indexes.indexOf(index)
          if (position === -1) { setIndex(event.key === 'ArrowDown' ? indexes[0] : indexes[indexes.length - 1]); return }
          const delta = event.key === 'ArrowDown' ? 1 : -1
          const next = indexes[(position + delta + indexes.length) % indexes.length]
          setIndex(next)
          document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: 'nearest' })
        }} />
    </FieldFrame>
    <ul role="listbox" id={id + '-list'} aria-label={label} className="mf-menu mf-combo-menu" hidden={!open}>
      {results.length ? results.map((option, candidate) => <li key={option.value} id={`${id}-${candidate}`} className="mf-choice-row" role="option" aria-selected={selection?.value === option.value} aria-disabled={option.disabled || undefined} data-keyboard-focus={candidate === index || undefined} onPointerDown={event => event.preventDefault()} onClick={() => choose(option)}><span>{option.label}</span><Check className="mf-choice-mark" aria-hidden="true" /></li>) : <li role="presentation" className="mf-muted">Sonuç bulunamadı.</li>}
    </ul>
  </div>
}

export function DatePicker({ label, onValueChange, ...input }: Omit<FieldProps, 'type' | 'onChange'> & { onValueChange?: (value: string) => void }) {
  const id = useId()
  const { hint, error, disabled, readOnly, id: inputId, value, defaultValue, min, max, step, name, form, required, onBlur, onKeyDown, ...attributes } = input
  const initial = parseDate(String(defaultValue ?? ''))
  const [local, setLocal] = useState(initial)
  const [text, setText] = useState<string | null>(null)
  const [touched, setTouched] = useState(false)
  const [open, setOpen] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const anchor = useRef<HTMLDivElement>(null)
  const returnFocus = useRef<HTMLElement>(null)
  const dismissCalendar = useCallback(() => setOpen(false), [])
  const selected = value === undefined ? local : parseDate(String(value))
  const numericStep = Number(step)
  const rules: DateRules = {
    min: parseDate(String(min ?? '')) || undefined,
    max: parseDate(String(max ?? '')) || undefined,
    step: step !== 'any' && numericStep > 0 ? numericStep : undefined,
    base: parseDate(String(min ?? '')) || initial || parseDate(String(value ?? '')) || '1970-01-01',
  }
  const draft = text ?? displayDate(selected)
  const parsed = parseDate(draft)
  const problem = parsed ? dateError(parsed, rules) : draft.trim() ? 'Geçerli bir tarihi GG.AA.YYYY biçiminde gir.' : required ? 'Bir tarih gir veya takvimden seç.' : ''
  const shownError = error || (touched ? problem : undefined)
  const help = shownError || hint ? id + '-help' : attributes['aria-describedby']

  useLayoutEffect(() => { field.current?.setCustomValidity(problem) }, [problem])

  useEffect(() => {
    const owner = field.current?.form
    if (!owner) return
    let frame = 0
    const reset = (event: Event) => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (event.defaultPrevented) return
        setLocal(initial)
        setText(null)
        setTouched(false)
        setOpen(false)
      })
    }
    owner.addEventListener('reset', reset)
    return () => { owner.removeEventListener('reset', reset); cancelAnimationFrame(frame) }
  }, [form, initial])

  function apply(next: string) {
    setLocal(next)
    setText(null)
    if (next !== selected) onValueChange?.(next)
  }

  function confirmText() {
    if (text === null) return
    setTouched(true)
    if (!problem) apply(parsed)
  }

  function showCalendar(source: HTMLElement | null) {
    if (disabled || readOnly) return
    returnFocus.current = source
    setOpen(true)
  }

  function closeCalendar(restore: boolean) {
    setOpen(false)
    if (restore) returnFocus.current?.focus({ preventScroll: true })
  }

  return <div className="mf-date-field" ref={anchor}>
    <FieldFrame id={inputId ?? id} label={label} disabled={disabled} hint={hint} error={shownError} descriptionId={id + '-help'} expanded={open}
      action={<button type="button" ref={trigger} className="mf-icon-button mf-field-action mf-calendar-trigger" aria-label="Takvimi aç" aria-haspopup="dialog" aria-expanded={open}
        aria-controls={open ? id + '-calendar' : undefined} disabled={disabled || readOnly} onClick={() => open ? closeCalendar(false) : showCalendar(trigger.current)}><CalendarDays /></button>}>
      <input {...attributes} ref={field} type="text" id={inputId ?? id} value={draft} placeholder={attributes.placeholder ?? 'GG.AA.YYYY'} inputMode={attributes.inputMode ?? 'numeric'}
        disabled={disabled} readOnly={readOnly} required={required} form={form} aria-invalid={Boolean(shownError) || undefined} aria-describedby={help}
        onChange={event => setText(event.currentTarget.value)} onBlur={event => { confirmText(); onBlur?.(event) }} onKeyDown={event => {
          onKeyDown?.(event)
          if (event.defaultPrevented) return
          if (event.altKey && event.key === 'ArrowDown') {
            event.preventDefault()
            showCalendar(field.current)
          } else if (event.key === 'Enter' && text !== null) {
            event.preventDefault()
            confirmText()
          } else if (event.key === 'Escape' && text !== null) {
            event.preventDefault()
            setText(null)
            setTouched(false)
          }
        }} />
      {name && <input type="hidden" name={name} form={form} value={selected} disabled={disabled} />}
    </FieldFrame>
    {open && <FormPopup anchor={anchor} onDismiss={dismissCalendar}>
      <CalendarPanel id={id + '-calendar'} selected={parsed && !problem ? parsed : selected} rules={rules} onClose={closeCalendar} onSelect={next => {
        apply(next)
        setTouched(false)
        closeCalendar(true)
      }} />
    </FormPopup>}
  </div>
}

export function FileDropzone({ label = 'Dosya seç veya bırak', multiple = false, accept, onFiles }: { label?: string; multiple?: boolean; accept?: string; onFiles?: (files: File[]) => void }) {
  const id = useId()
  const [dragging, setDragging] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  const [error, setError] = useState('')
  function collect(incoming: FileList | null) {
    const accepted = accept?.split(',').map(part => part.trim().toLowerCase()).filter(Boolean) ?? []
    const candidates = Array.from(incoming ?? [])
    if (!candidates.length) return
    const valid = candidates.filter(file => !accepted.length || accepted.some(rule => rule.startsWith('.') ? file.name.toLowerCase().endsWith(rule) : rule.endsWith('/*') ? file.type.startsWith(rule.slice(0, -1)) : file.type === rule))
    const next = multiple ? valid : valid.slice(0, 1)
    setFiles(next); setError(valid.length === candidates.length ? '' : 'Bazı dosyaların türü desteklenmiyor.'); onFiles?.(next)
  }
  function drop(event: DragEvent) { event.preventDefault(); setDragging(false); collect(event.dataTransfer.files) }
  function pick(event: ChangeEvent<HTMLInputElement>) { collect(event.currentTarget.files); event.currentTarget.value = '' }
  return <div className="mf-drop-wrap"><label htmlFor={id} className="mf-drop" data-drag={dragging || undefined} onDragOver={event => { event.preventDefault(); setDragging(true) }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false) }} onDrop={drop}>
    <input id={id} type="file" className="mf-sr" accept={accept} multiple={multiple} onChange={pick} /><Upload aria-hidden="true" /><strong>{label}</strong>{accept && <small>{accept}</small>}
  </label><span role="status" className={error ? 'mf-field-hint mf-error-text' : 'mf-drop-status'}>{error || files.map(file => file.name).join(', ')}</span></div>
}
