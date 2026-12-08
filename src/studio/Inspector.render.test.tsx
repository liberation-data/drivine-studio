import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { GraphEdge, GraphNode } from './api'
import { Inspector } from './Inspector'

const numbers = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
const node = (properties: Record<string, unknown>): GraphNode => ({ id: 'n1', fragment: 'Doc', labels: ['Doc'], properties, aggregates: {} })

/*
 * A property that is a map or a list holding a large list, as Memgraph and the SQL stores keep: shown as its JSON, the
 * list is a chip in it, and the property opens the whole of it, as a row's cell does (#195). Never every number inline.
 */
describe('the inspector, of a property holding a large list (#195)', () => {
  it('shows a node\'s map holding one with the list as a chip, as a button that opens it', () => {
    const html = renderToStaticMarkup(<Inspector selection={{ kind: 'node', node: node({ m: { v: numbers(100) } }) }} nodes={[]} fragments={[]} />)
    expect(html).not.toContain(numbers(100).join(','))
    expect(html).toMatch(/<button[^>]*>\{&quot;v&quot;:\[100 numbers\]\}<\/button>/)
  })

  it('shows a list of lists holding one, on a relationship too, the same way', () => {
    const edge: GraphEdge = { id: 'r1', from: 'n1', to: 'n2', type: 'R', directed: true, properties: { p: [numbers(40), [1, 2]] } }
    const html = renderToStaticMarkup(<Inspector selection={{ kind: 'edge', edge }} nodes={[]} fragments={[]} />)
    expect(html).not.toContain(numbers(40).join(','))
    expect(html).toMatch(/<button[^>]*>\[\[40 numbers\],\[1,2\]\]<\/button>/)
  })

  it('keeps a small map as its JSON, with no button', () => {
    const html = renderToStaticMarkup(<Inspector selection={{ kind: 'node', node: node({ m: { v: [1, 2] } }) }} nodes={[]} fragments={[]} />)
    expect(html).toContain('{&quot;v&quot;:[1,2]}')
    expect(html).not.toContain('<button')
  })
})
