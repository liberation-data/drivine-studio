import { Button, Sheet } from '@liberation-data/desk/react'
import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { chipText, collapsedValue, holdsLarge } from './largeValues'

/**
 * A value as a view shows it (#195), decided in one place for the Cypher table and the inspector alike, from the whole
 * plain value: a large list is a chip, `[embedding · 1536 dims]`, `[1536 numbers]` or `[200 items]`; a list or a map
 * holding one is a button with the view's own `text` (which shows that list as its chip); anything else is `plain(text)`.
 * Either button opens the whole of `value`, with how many there are, and Copy as JSON copies exactly `value`. `vector` is
 * the model's word that this is a vector property; `name` says whose it is, as the sheet's title.
 */
export function Value({ value, text, name, vector = false, plain = t => t }: {
  value: unknown
  text: string
  name: string
  vector?: boolean
  plain?: (text: string) => ReactNode
}) {
  const collapsed = collapsedValue(value, vector)
  if (collapsed) {
    const count = `${collapsed.count} ${collapsed.vector ? 'dimensions' : collapsed.numbers ? 'numbers' : 'items'}`
    return <Opens label={chipText(collapsed)} value={value} name={name} count={count} vector={collapsed.vector} />
  }
  if (holdsLarge(value)) {
    const size = Array.isArray(value) ? value.length : Object.keys(value as object).length
    const count = Array.isArray(value) ? `${size} ${size === 1 ? 'item' : 'items'}` : `${size} ${size === 1 ? 'entry' : 'entries'}`
    return <Opens label={text} value={value} name={name} count={count} vector={false} className="studio-chip studio-held" />
  }
  return <>{plain(text)}</>
}

function Opens({ label, value, name, count, vector, className = 'studio-chip' }: {
  label: string
  value: unknown
  name: string
  count: string
  vector: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className={className} title={`Show all ${count}`} onClick={() => setOpen(true)}>
        {label}
      </button>
      {/* The values are written out only while open: a table may hold many chips, each of thousands of numbers. */}
      {open && <AllValues value={value} name={name} count={count} vector={vector} onDone={() => setOpen(false)} />}
    </>
  )
}

/** Every value: a list's items, one after another, or a map as its JSON. Copy as JSON copies the value as it is. */
function AllValues({ value, name, count, vector, onDone }: { value: unknown; name: string; count: string; vector: boolean; onDone: () => void }) {
  const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no')
  const text = useMemo(
    () => (Array.isArray(value) ? value.map(v => (typeof v === 'string' ? v : JSON.stringify(v))).join(', ') : JSON.stringify(value)),
    [value],
  )
  const copy = () => {
    const json = JSON.stringify(value)
    const written = navigator.clipboard ? navigator.clipboard.writeText(json) : Promise.reject(new Error('no clipboard'))
    written.then(() => setCopied('yes'), () => setCopied(copiedByCommand(json) ? 'yes' : 'failed'))
  }
  return (
    <Sheet
      open
      onDismiss={onDone}
      title={name}
      description={vector ? `An embedding: ${count}.` : count}
      actions={
        <>
          <Button onClick={copy}>{copied === 'yes' ? 'Copied' : copied === 'failed' ? 'Couldn’t copy' : 'Copy as JSON'}</Button>
          <Button intent="default" onClick={onDone}>Done</Button>
        </>
      }
    >
      <pre className="studio-large-values" aria-label={`All ${count}`}>{text}</pre>
    </Sheet>
  )
}

/**
 * Where there is no clipboard (a page over plain http, or one refused), the older copy command, from a hidden field.
 * The field is put beside what has focus, in the sheet, and focus goes back there after: else it is left on the page,
 * outside the sheet, and the keyboard loses its place.
 */
function copiedByCommand(text: string): boolean {
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const field = document.createElement('textarea')
  field.value = text
  field.setAttribute('readonly', '')
  field.setAttribute('aria-hidden', 'true')
  field.tabIndex = -1
  field.style.position = 'fixed'
  field.style.opacity = '0'
  ;(before?.parentElement ?? document.body).appendChild(field)
  field.select()
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    field.remove()
    before?.focus({ preventScroll: true })
  }
}
