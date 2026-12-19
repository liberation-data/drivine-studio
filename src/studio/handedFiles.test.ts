import { describe, expect, it } from 'vitest'
import type { StudioConnection } from './database'
import { openedNotice } from './handedFiles'

const connection: StudioConnection = { id: 'c', name: 'store.db', type: 'SQLITE', host: '', database: '/data/app/store.db', graph: 'audit', hasPassword: false, source: 'studio' }

describe('openedNotice (#236)', () => {
  it('says the file, its graph, and that it only reads', () => {
    expect(openedNotice({ connection, graph: 'audit', others: [], reused: false })).toBe('Opened store.db on its graph audit, read-only.')
  })

  it('names the file\'s other graphs, and where to switch', () => {
    expect(openedNotice({ connection, graph: 'audit', others: ['orders'], reused: false })).toBe(
      'Opened store.db on its graph audit, read-only. It also has the graph orders: change the graph in Connections to see it.',
    )
    expect(openedNotice({ connection, graph: 'audit', others: ['b', 'c', 'd'], reused: false })).toBe(
      'Opened store.db on its graph audit, read-only. It also has the graphs b, c and d: change the graph in Connections to see one.',
    )
  })

  it('names the person\'s own connection where it reused one, and says nothing of reading where it may write', () => {
    const mine = { ...connection, name: 'My store', allowWrites: true }
    expect(openedNotice({ connection: mine, graph: 'audit', others: [], reused: true })).toBe('Opened store.db on My store, its graph audit.')
  })

  it('doesn\'t name a reused connection that is named after the file', () => {
    expect(openedNotice({ connection, graph: 'audit', others: [], reused: true })).toBe('Opened store.db on its graph audit, read-only.')
  })
})
