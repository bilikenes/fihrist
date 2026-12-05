import { Check } from 'lucide-react'
import { useState } from 'react'

export interface ChecklistItem { id: string; label: string }
export function StrokeChecklist({ items, defaultChecked = [], onCheckedChange, label = 'Yapılacaklar' }: {
  items: readonly ChecklistItem[]; defaultChecked?: readonly string[]; onCheckedChange?: (checked: string[]) => void; label?: string
}) {
  const [checked, setChecked] = useState(() => new Set(defaultChecked))
  return <fieldset className="mf-checklist"><legend>{label}</legend>
    {items.map(item => <label key={item.id}>
      <input className="mf-sr" type="checkbox" checked={checked.has(item.id)} onChange={event => {
        const next = new Set(checked)
        if (event.target.checked) next.add(item.id)
        else next.delete(item.id)
        setChecked(next)
        onCheckedChange?.([...next])
      }} />
      <span className="mf-check-square" aria-hidden="true"><Check className="mf-stroke" /></span><span className="mf-checklist-text">{item.label}</span>
    </label>)}
  </fieldset>
}
