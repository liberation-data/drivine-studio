import { Button, ChoiceGroup, Loading, Sheet, Spinner } from '@liberation-data/desk/react'
import { useEffect, useRef, useState } from 'react'
import { makeSampleGraph, sampleGraphs } from './database'
import type { SampleGraph, StudioConnection } from './database'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** A sample's size, as its card's tag says it: "1,047 nodes, 4,807 relationships". */
export const sizeOf = (sample: Pick<SampleGraph, 'nodes' | 'relationships'>): string =>
  `${sample.nodes.toLocaleString('en')} nodes, ${sample.relationships.toLocaleString('en')} relationships`

/** What New Sample Graph made, for Connections to choose and Cypher to open. */
export interface MadeSampleGraph {
  connection: StudioConnection
  query?: { title: string; cypher: string }
}

/**
 * New Sample Graph (#76): a sample to look at, made here in a new SQLite file, with no server and nothing downloaded,
 * and a connection to it that only reads. Each sample says where its data comes from and under what licence.
 */
export function NewSampleGraph({ onMade, onCancel }: { onMade: (made: MadeSampleGraph) => void; onCancel: () => void }) {
  const [samples, setSamples] = useState<SampleGraph[] | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    sampleGraphs().then(
      listed => {
        setSamples(listed)
        setChosen(c => c ?? listed[0]?.id ?? null)
      },
      (e: unknown) => setProblem(message(e)),
    )
  }, [])

  // Listed after the sheet opened, so its focus went to Cancel, where Return cancels: it goes to the chosen card once
  // there are cards, so the arrows choose and Return creates (HIG.md §6).
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (samples) form.current?.querySelector<HTMLInputElement>('input:checked')?.focus({ preventScroll: true })
  }, [samples])

  // Set at once, before the state is: Return submits as well as the button, and a second press would make a second file.
  const making = useRef(false)
  const make = () => {
    if (making.current || !chosen) return
    making.current = true
    setBusy(true)
    setProblem(null)
    makeSampleGraph(chosen).then(onMade, (e: unknown) => {
      making.current = false
      setBusy(false)
      setProblem(message(e))
    })
  }

  return (
    <Sheet
      open
      onDismiss={() => busy || onCancel()}
      title="New Sample Graph"
      description="Makes a sample graph to look at, in a new SQLite file on this computer, and a connection to it that only reads."
      actions={
        <>
          {/* Seen turning, and said: the disabled button's words alone are neither (HIG.md §7). */}
          {busy && <Spinner label="Creating the sample graph" size="small" />}
          <Button onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button intent="default" onClick={make} disabled={busy || !chosen}>{busy ? 'Creating the Sample Graph…' : 'Create Sample Graph'}</Button>
        </>
      }
    >
      <form
        ref={form}
        className="studio-form"
        onSubmit={event => {
          event.preventDefault()
          make()
        }}
      >
        {samples === null && !problem && <Loading label="Reading the sample graphs" />}
        {samples && (
          <ChoiceGroup
            label="Sample"
            value={chosen}
            onChange={setChosen}
            options={samples.map(s => ({
              value: s.id,
              label: s.title,
              tag: sizeOf(s),
              description: (
                <>
                  {s.description}{' '}
                  <span className="desk-text-muted">
                    From <a href={s.source.url} target="_blank" rel="noreferrer" style={{ color: 'var(--desk-link)' }}>{s.source.name}</a>, under the {s.licence} licence.
                  </span>
                </>
              ),
            }))}
          />
        )}
        {problem && <p className="studio-bad desk-text-small" role="alert">{problem}</p>}
      </form>
    </Sheet>
  )
}
