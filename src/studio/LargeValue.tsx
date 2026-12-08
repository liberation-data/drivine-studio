import { Button, Sheet } from '@liberation-data/desk/react'
import { useState } from 'react'
import { chipText } from './largeValues'
import type { Collapsed } from './largeValues'

/**
 * A large list collapsed to a chip (#195): `[embedding · 1536 dims]`, `[1536 numbers]` or `[200 items]`. Chosen, it
 * opens every value, scrollable, with how many there are, and Copy as JSON. `name` says whose it is, as the sheet's title.
 */
export function LargeValue({ values, collapsed, name }: { values: readonly unknown[]; collapsed: Collapsed; name: string }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const json = JSON.stringify(values)
  const count = `${collapsed.count} ${collapsed.vector ? 'dimensions' : collapsed.numbers ? 'numbers' : 'items'}`
  const copy = () => {
    void navigator.clipboard?.writeText(json).then(() => setCopied(true), () => setCopied(false))
  }
  return (
    <>
      <button type="button" className="studio-chip" title={`Show all ${count}`} onClick={() => { setCopied(false); setOpen(true) }}>
        {chipText(collapsed)}
      </button>
      <Sheet
        open={open}
        onDismiss={() => setOpen(false)}
        title={name}
        description={collapsed.vector ? `An embedding: ${count}.` : count}
        actions={
          <>
            <Button onClick={copy}>{copied ? 'Copied' : 'Copy as JSON'}</Button>
            <Button intent="default" onClick={() => setOpen(false)}>Done</Button>
          </>
        }
      >
        <pre className="studio-large-values" aria-label={`All ${count}`}>{values.map(v => (typeof v === 'string' ? v : JSON.stringify(v))).join(', ')}</pre>
      </Sheet>
    </>
  )
}
