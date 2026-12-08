import { Button, Sheet } from '@liberation-data/desk/react'
import { useMemo, useState } from 'react'
import { chipText } from './largeValues'
import type { Collapsed } from './largeValues'

/**
 * A large list collapsed to a chip (#195): `[embedding · 1536 dims]`, `[1536 numbers]` or `[200 items]`. Chosen, it
 * opens every value, scrollable, with how many there are, and Copy as JSON. `name` says whose it is, as the sheet's title.
 */
export function LargeValue({ values, collapsed, name }: { values: readonly unknown[]; collapsed: Collapsed; name: string }) {
  const [open, setOpen] = useState(false)
  const count = `${collapsed.count} ${collapsed.vector ? 'dimensions' : collapsed.numbers ? 'numbers' : 'items'}`
  return (
    <>
      <button type="button" className="studio-chip" title={`Show all ${count}`} onClick={() => setOpen(true)}>
        {chipText(collapsed)}
      </button>
      {/* The values are written out only while open: a table may hold many chips, each of thousands of numbers. */}
      {open && <AllValues values={values} name={name} count={count} vector={collapsed.vector} onDone={() => setOpen(false)} />}
    </>
  )
}

function AllValues({ values, name, count, vector, onDone }: { values: readonly unknown[]; name: string; count: string; vector: boolean; onDone: () => void }) {
  const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no')
  const text = useMemo(() => values.map(v => (typeof v === 'string' ? v : JSON.stringify(v))).join(', '), [values])
  const copy = () => {
    const json = JSON.stringify(values)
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
