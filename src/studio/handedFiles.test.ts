import { describe, expect, it } from 'vitest'
import type { StudioConnection } from './database'
import { fileTaker, openedNotice, waitsForConnection } from './handedFiles'

const connection: StudioConnection = { id: 'c', name: 'store.db', type: 'SQLITE', host: '', database: '/data/app/store.db', graph: 'audit', hasPassword: false, source: 'studio' }

describe('openedNotice (#236)', () => {
  it('says the file, its graph, and that it only reads', () => {
    expect(openedNotice({ connection, graph: 'audit', others: [], reused: false, missing: false })).toBe('Opened store.db on its graph audit, read-only.')
  })

  it('names the file\'s other graphs, and where to switch', () => {
    expect(openedNotice({ connection, graph: 'audit', others: ['orders'], reused: false, missing: false })).toBe(
      'Opened store.db on its graph audit, read-only. It also has the graph orders: change the graph in Connections to see it.',
    )
    expect(openedNotice({ connection, graph: 'audit', others: ['b', 'c', 'd'], reused: false, missing: false })).toBe(
      'Opened store.db on its graph audit, read-only. It also has the graphs b, c and d: change the graph in Connections to see one.',
    )
  })

  it('names the person\'s own connection where it reused one, and says nothing of reading where it may write', () => {
    const mine = { ...connection, name: 'My store', allowWrites: true }
    expect(openedNotice({ connection: mine, graph: 'audit', others: [], reused: true, missing: false })).toBe('Opened store.db on My store, its graph audit.')
  })

  it('doesn\'t name a reused connection that is named after the file', () => {
    expect(openedNotice({ connection, graph: 'audit', others: [], reused: true, missing: false })).toBe('Opened store.db on its graph audit, read-only.')
  })
})

describe('openedNotice where a reused connection reads a graph the file lacks (#236)', () => {
  it('says the file doesn\'t have it, and names the graphs it has', () => {
    const mine = { ...connection, name: 'My store', graph: 'gone' }
    expect(openedNotice({ connection: mine, graph: 'gone', others: ['audit'], reused: true, missing: true })).toBe(
      'Opened store.db on My store, its graph gone, which store.db doesn\'t have, read-only. It has the graph audit: change the graph in Connections to see it.',
    )
  })

  it('doesn\'t call the graph the file\'s own where the connection is named after the file', () => {
    expect(openedNotice({ connection: { ...connection, graph: 'gone' }, graph: 'gone', others: ['audit'], reused: true, missing: true })).toBe(
      'Opened store.db on the graph gone, which store.db doesn\'t have, read-only. It has the graph audit: change the graph in Connections to see it.',
    )
  })
})

describe('fileTaker (#236)', () => {
  it('opens the files of a take asked for while one is under way after that one\'s, in turn', async () => {
    const handed = [['a.db'], ['b.db', 'c.db']]
    const opened: string[] = []
    let finish = (): void => undefined
    const open = (path: string) =>
      path === 'a.db' ? new Promise<void>(resolve => (finish = () => { opened.push(path); resolve() })) : Promise.resolve(void opened.push(path))
    const take = fileTaker(() => Promise.resolve(handed.shift() ?? []), open)
    const first = take()
    const second = take()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(opened).toEqual([])
    finish()
    await Promise.all([first, second])
    expect(opened).toEqual(['a.db', 'b.db', 'c.db'])
  })

  it('goes on to the next take after one that failed', async () => {
    const answers = [Promise.reject(new Error('gone')), Promise.resolve(['b.db'])]
    const opened: string[] = []
    const take = fileTaker(() => answers.shift() ?? Promise.resolve([]), path => Promise.resolve(void opened.push(path)))
    await take()
    await take()
    expect(opened).toEqual(['b.db'])
  })
})

describe('waitsForConnection (#236)', () => {
  it('holds a statement to be run on a connection until that is the one in use, and no other', () => {
    expect(waitsForConnection({ statement: 'MATCH (n) RETURN n', parameters: '', runOn: 'c' }, 'other')).toBe(true)
    expect(waitsForConnection({ statement: 'MATCH (n) RETURN n', parameters: '', runOn: 'c' }, undefined)).toBe(true)
    expect(waitsForConnection({ statement: 'MATCH (n) RETURN n', parameters: '', runOn: 'c' }, 'c')).toBe(false)
    expect(waitsForConnection({ statement: 'MATCH (n) RETURN n', parameters: '' }, undefined)).toBe(false)
  })
})
