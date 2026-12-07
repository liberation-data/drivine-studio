import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CONNECTION_WIDGET, connectionWidget } from './connectionWidget'
import type { StudioConnection } from './database'

const local = { id: 'local', name: 'Local graph', type: 'NEO4J' } as StudioConnection
const shown = (w: ReturnType<typeof connectionWidget>) => renderToStaticMarkup(<>{w.content}</>)

describe('the connection widget', () => {
  it('names the connection in use and its database, with a green lamp once it answers', () => {
    const w = connectionWidget(local, { local: true })
    expect(w.id).toBe(CONNECTION_WIDGET)
    expect(w.label).toBe('Connection')
    expect(shown(w)).toContain('Local graph')
    expect(shown(w)).toContain('Neo4j')
    expect(shown(w)).toMatch(/green/)
  })

  it('says why the connection in use cannot be used, with a red lamp', () => {
    expect(shown(connectionWidget(local, { local: false }))).toContain('Neo4j · not running')
    expect(shown(connectionWidget(local, { local: false }))).toMatch(/red/)
    const wrong = { ...local, problem: 'no host' } as StudioConnection
    expect(shown(connectionWidget(wrong, {}))).toContain('can’t be used as set')
  })

  it('says it is checking, with the lamp off, before the first try settles, and says nothing aloud yet', () => {
    const w = connectionWidget(local, {})
    expect(shown(w)).toContain('checking…')
    expect(shown(w)).toMatch(/off/)
    expect(w.announce).toBeUndefined()
  })

  it('says aloud the connection and its state once known, so a change of either is heard', () => {
    expect(connectionWidget(local, { local: true }).announce).toBe('Local graph, Neo4j')
    expect(connectionWidget(local, { local: false }).announce).toBe('Local graph, Neo4j · not running')
  })

  it('says there is no connection, with no lamp, where there is none', () => {
    const w = connectionWidget(null, {})
    expect(shown(w)).toContain('No connection')
    expect(shown(w)).not.toMatch(/desk-led/)
    expect(w.announce).toBe('No connection')
  })

  it('is a button that opens Connections only where there is a Connections window to open', () => {
    let opened = 0
    const w = connectionWidget(local, { local: true }, () => opened++)
    w.onSelect?.()
    expect(opened).toBe(1)
    expect(connectionWidget(local, { local: true }).onSelect).toBeUndefined()
  })
})
