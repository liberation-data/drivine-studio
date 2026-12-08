import type { Fragment, GraphNode } from './api'
import { collapsedValue, heldText, holdsLarge, vectorProperty } from './largeValues'
import { HeldValues, LargeValue } from './LargeValue'
import { captionOf, colourOf } from './GraphView'
import type { Selection } from './GraphView'

/** What is known of the node or relationship selected in a graph. */
export function Inspector({ selection, nodes, fragments, model = [] }: {
  selection: NonNullable<Selection>
  nodes: readonly GraphNode[]
  fragments: readonly string[]
  /** The model's fragments, which say which of a node's properties are vectors: an embedding's chip says so (#195). */
  model?: readonly Fragment[]
}) {
  if (selection.kind === 'edge') {
    const { edge } = selection
    const end = (id: string) => {
      const node = nodes.find(n => n.id === id)
      return node ? captionOf(node) : id
    }
    return (
      <aside className="studio-inspector" aria-label="Selected relationship">
        <h3>{edge.type}</h3>
        <p className="desk-text-small desk-text-muted">{end(edge.from)} {edge.directed ? '→' : '—'} {end(edge.to)}</p>
        {edge.added && <p className="desk-text-small studio-added-note">Not in the result: drawn because it connects two nodes that are.</p>}
        <Properties values={edge.properties} empty="This relationship carries no properties in this view." />
      </aside>
    )
  }
  const { node } = selection
  return (
    <aside className="studio-inspector" aria-label="Selected node">
      <h3>
        <span className="studio-swatch" style={{ background: colourOf(fragments, node.fragment) }} />
        {captionOf(node)}
      </h3>
      <p className="desk-text-small desk-text-muted">{kindOf(node)}</p>
      <Properties values={node.properties} empty="No properties." vector={key => vectorProperty(model, node, key)} />
      {Object.keys(node.aggregates).length > 0 && (
        <>
          <h4 className="desk-text-small desk-text-muted">Aggregates</h4>
          <Properties values={node.aggregates} empty="" />
        </>
      )}
    </aside>
  )
}

function Properties({ values, empty, vector = () => false }: { values: Record<string, unknown>; empty: string; vector?: (key: string) => boolean }) {
  const entries = Object.entries(values)
  if (entries.length === 0) return empty ? <p className="desk-text-small desk-text-muted">{empty}</p> : null
  return (
    <dl className="studio-properties">
      {entries.map(([name, value]) => (
        <div key={name}>
          <dt className="desk-text-caption desk-text-muted">{name}</dt>
          <dd className={value === null ? 'desk-text-muted' : undefined}>
            {shown(name, value, vector)}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * A property's value as the inspector shows it: a large list as a chip that opens it (#195), a map or a list holding one
 * as its JSON with that chip, opening the whole of it, else as it is.
 */
function shown(name: string, value: unknown, vector: (key: string) => boolean) {
  if (value === null) return 'absent'
  const collapsed = collapsedValue(value, vector(name))
  if (collapsed && Array.isArray(value)) return <LargeValue values={value} collapsed={collapsed} name={name} />
  // A map or a list holding one, as Memgraph and the SQL stores keep: the list is a chip in its JSON, and it opens whole.
  if (holdsLarge(value)) return <HeldValues value={value} text={heldText(value)} name={name} />
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

/**
 * What a node is, under its name: the fragment it was loaded as, then its labels. A node from Cypher has no fragment
 * of its own, so it is told by its first label, and that label is not said twice.
 */
export function kindOf(node: Pick<GraphNode, 'fragment' | 'labels'>): string {
  const labels = node.labels.map(l => `:${l}`).join('')
  return node.fragment === node.labels[0] || !node.fragment ? labels : `${node.fragment} ${labels}`.trim()
}
