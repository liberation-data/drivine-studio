import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { SqliteConnection } from '@liberation-data/drivine/browser/index.mjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StatementError } from '../server/sqlRun'
import * as sqlCypher from '../server/sqlCypher'
import { oneAtATime, pageStore } from './store'
import type { PageStore } from './store'

vi.mock('../server/sqlCypher', async original => ({ ...(await original<typeof import('../server/sqlCypher')>()) }))

const SAMPLE = ["CREATE (:Person {name: 'Ann', n: 9007199254740993})-[:KNOWS {since: 2001}]->(:Person {name: 'Bo'})"]
const WRITES = { writes: true }
let store: PageStore
beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  store = await pageStore(await sqlite3InitModule(), SAMPLE)
})
afterEach(() => vi.restoreAllMocks())

const count = async (label: string) => (await store.run(`MATCH (n:${label}) RETURN count(n) AS n`)).rows[0]![0]
const value = (v: unknown) => ({ kind: 'value', value: v })

describe('a graph in the page', () => {
  it('gives rows, and the graph in them, as the server gives them', async () => {
    const result = await store.run('MATCH (a)-[r]->(b) RETURN a, r, b, a.n AS n')
    expect(result.columns).toEqual(['a', 'r', 'b', 'n'])
    expect(result.graph).toEqual({
      nodes: [
        { id: '1', labels: ['Person'], properties: { name: 'Ann', n: '9007199254740993' } },
        { id: '2', labels: ['Person'], properties: { name: 'Bo' } },
      ],
      relationships: [{ id: '1', type: 'KNOWS', from: '1', to: '2', properties: { since: 2001 } }],
    })
    expect(result.rows[0]![3]).toEqual({ kind: 'value', value: '9007199254740993', type: 'int' })
  })

  it('binds parameters, and reads no more than the limit, saying so', async () => {
    expect((await store.run('MATCH (n {name: $m.name}) RETURN n.name AS name', { m: { name: 'Bo' } })).rows).toEqual([[value('Bo')]])
    expect(await store.run('UNWIND range(1, 5) AS i RETURN i', {}, { limit: 2 })).toMatchObject({ rows: [[value(1)], [value(2)]], truncated: true })
  })

  it('writes once where it may, and says so', async () => {
    expect(await store.run('CREATE (n:Cat {name: $name}) RETURN n.name AS name', { name: 'Cy' }, WRITES)).toMatchObject({ rows: [[value('Cy')]], written: { counts: null } })
    expect(await count('Cat')).toEqual(value(1))
  })

  it('sends no write where it may not', async () => {
    const query = vi.spyOn(SqliteConnection.prototype, 'query')
    await expect(store.run('CREATE (n:Cat)')).rejects.toThrow(StatementError)
    expect(query).not.toHaveBeenCalled()
    expect(await count('Cat')).toEqual(value(0))
  })

  it('is refused a write by SQLite itself, should one be taken for a read', async () => {
    const unseen = vi.spyOn(sqlCypher, 'statementWrites').mockReturnValue(false)
    for (const statement of ['CREATE (n:Cat)', 'MATCH (n) DETACH DELETE n', "MATCH (n) SET n.name = 'x' RETURN n"]) {
      await expect(store.run(statement, {}, WRITES)).rejects.toThrow(/readonly database/)
    }
    expect(unseen).toHaveBeenCalled()
    unseen.mockRestore()
    expect(await count('Person')).toEqual(value(2))
  })

  it('keeps nothing of a write that fails partway, and goes on', async () => {
    await expect(store.run('UNWIND [1, 0] AS x CREATE (c:Cat {x: 1 / x})', {}, WRITES)).rejects.toThrow(StatementError)
    expect(await count('Cat')).toEqual(value(0))
    await store.run('CREATE (:Cat)', {}, WRITES)
    expect(await count('Cat')).toEqual(value(1))
  })

  it('reads SQL of the studio’s own, where it can’t write', async () => {
    expect(await store.sql('SELECT count(*) AS n FROM studio_node')).toEqual([{ n: 2 }])
    await expect(store.sql('DELETE FROM studio_node')).rejects.toThrow(/readonly database/)
    expect(await count('Person')).toEqual(value(2))
  })

  it('closes the copy each read was made on, whatever came of it', async () => {
    const sqlite3 = await sqlite3InitModule()
    const mine = await pageStore(sqlite3, SAMPLE)
    const { DB } = sqlite3.oo1
    const close = vi.spyOn(DB.prototype, 'close')
    for (const statement of ['RETURN 1 AS x', 'RETURN 1 / 0 AS x', 'MATCH (n RETURN n', 'MATCH (n) RETURN n']) await mine.run(statement).catch(() => undefined)
    await mine.sql('SELECT 1').catch(() => undefined)
    await mine.sql('SELECT nowhere').catch(() => undefined)
    // The statement that isn't Cypher opens none.
    expect(close).toHaveBeenCalledTimes(5)
  })

  it('refuses a graph of a layout this Drivine doesn’t read, read or written', async () => {
    await store.run("CREATE (:DrivineStore {key: 'singleton', storeId: 's', engine: 'SQLITE', layout: 1})", {}, WRITES)
    await expect(store.run('MATCH (n) RETURN n')).rejects.toThrow(/layout/)
    await expect(store.run('CREATE (:Cat)', {}, WRITES)).rejects.toThrow(/layout/)
    expect(await store.sql("SELECT count(*) AS n FROM studio_node WHERE labels LIKE '%Cat%'")).toEqual([{ n: 0 }])
  })

  it('goes back as it started', async () => {
    await store.run('CREATE (:Cat)', {}, WRITES)
    await store.run('MATCH (n:Person) DETACH DELETE n', {}, WRITES)
    await store.reset()
    expect([await count('Cat'), await count('Person')]).toEqual([value(0), value(2)])
  })

  it('changes nothing, and goes on, where it can’t be put back', async () => {
    await store.run('CREATE (:Cat)', {}, WRITES)
    const original = SqliteConnection.prototype.query
    let asked = 0
    const query = vi.spyOn(SqliteConnection.prototype, 'query').mockImplementation(async function (this: SqliteConnection, spec) {
      // The graph is emptied, and then filled.
      if (++asked === 2) throw new Error('not filled')
      return original.call(this, spec) as never
    })
    await expect(store.reset()).rejects.toThrow('not filled')
    query.mockRestore()
    expect([await count('Cat'), await count('Person')]).toEqual([value(1), value(2)])
    await store.run('CREATE (:Cat)', {}, WRITES)
    expect(await count('Cat')).toEqual(value(2))
  })

  it('leaves no transaction open where putting it back isn’t committed', async () => {
    await store.run('CREATE (:Cat)', {}, WRITES)
    vi.spyOn(SqliteConnection.prototype, 'commitTransaction').mockImplementationOnce(async function (this: SqliteConnection) {
      // As it goes: the connection holds itself to be in no transaction, and SQLite has one open.
      ;(this as unknown as { lockedAt?: number }).lockedAt = undefined
      throw new Error('not committed')
    })
    await expect(store.reset()).rejects.toThrow('not committed')
    expect([await count('Cat'), await count('Person')]).toEqual([value(1), value(2)])
    await store.run('CREATE (:Cat)', {}, WRITES)
    expect(await count('Cat')).toEqual(value(2))
  })

  it('is written to alone, where another is made beside it', async () => {
    const sqlite3 = await sqlite3InitModule()
    const [one, two] = await Promise.all([pageStore(sqlite3, ['CREATE (:One)']), pageStore(sqlite3, ['CREATE (:Two)'])])
    const labels = async (it: PageStore) => (await it.run('MATCH (n) RETURN labels(n)[0] AS l ORDER BY l')).rows
    expect([await labels(one), await labels(two)]).toEqual([[[value('One')]], [[value('Two')]]])
    // A connection that can't be kept is not replaced by one to the other's.
    const { SqliteConnectionProvider } = await import('@liberation-data/drivine/browser/index.mjs')
    const connect = vi.spyOn(SqliteConnectionProvider.prototype, 'connect').mockImplementation(async function (this: InstanceType<typeof SqliteConnectionProvider>) {
      await this.end()
      return this.connectUnjudged()
    })
    await one.run('CREATE (:Cat)', {}, WRITES)
    expect(connect).toHaveBeenCalled()
    expect([await labels(one), await labels(two)]).toEqual([[[value('Cat')], [value('One')]], [[value('Two')]]])
  })

  it('doesn’t open again, once another may have been used, what it couldn’t open at once', async () => {
    const sqlite3 = await sqlite3InitModule()
    vi.spyOn(sqlite3.oo1.DB.prototype, 'exec').mockImplementationOnce(() => { throw new Error('database is locked') })
    const [one, two] = await Promise.allSettled([pageStore(sqlite3, ['CREATE (:One)']), pageStore(sqlite3, ['CREATE (:Two)'])])
    expect(one).toMatchObject({ status: 'rejected', reason: { message: expect.stringContaining('locked') } })
    const made = (two as PromiseFulfilledResult<PageStore>).value
    expect((await made.run('MATCH (n) RETURN labels(n)[0] AS l')).rows).toEqual([[value('Two')]])
  })

  it('reads, and keeps nothing of a write, where the write couldn’t be rolled back', async () => {
    const rollback = vi.spyOn(SqliteConnection.prototype, 'rollbackTransaction').mockImplementation(async function (this: SqliteConnection) {
      // As it goes where there is no memory for it: the connection holds itself to be in no transaction, and SQLite has one open.
      ;(this as unknown as { lockedAt?: number }).lockedAt = undefined
      throw new Error('out of memory')
    })
    vi.spyOn(SqliteConnection.prototype, 'commitTransaction').mockImplementationOnce(async () => { throw new Error('not committed') })
    await expect(store.run('CREATE (:Cat)', {}, WRITES)).rejects.toThrow('not committed')
    rollback.mockRestore()
    expect(await store.sql('SELECT count(*) AS n FROM studio_node')).toEqual([{ n: 2 }])
    expect(await count('Cat')).toEqual(value(0))
    await store.run('CREATE (:Cat)', {}, WRITES)
    expect(await count('Cat')).toEqual(value(1))
  })

  it('isn’t held up by an error whose words are those of a lock', async () => {
    const started = performance.now()
    await expect(store.run("RETURN 'a' =~ '(SQLITE_BUSY' AS x")).rejects.toThrow(StatementError)
    expect(performance.now() - started).toBeLessThan(3000)
  })
})

describe('what is asked of it at once', () => {
  /** Holds each session's `method` until let go, so that what is asked meanwhile would run in the middle of it. */
  const held = (method: 'startTransaction' | 'query' | 'commitTransaction' | 'rollbackTransaction') => {
    const original = SqliteConnection.prototype[method] as (...a: unknown[]) => Promise<unknown>
    vi.spyOn(SqliteConnection.prototype, method).mockImplementation(async function (this: unknown, ...args: unknown[]) {
      for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve))
      const result = await original.apply(this, args)
      for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve))
      return result as never
    })
  }

  it.each(['startTransaction', 'query', 'commitTransaction', 'rollbackTransaction'] as const)(
    'does not run in the middle of a write, wherever it is: %s held open', async method => {
      held(method)
      const asked = [
        store.run('CREATE (:Cat {i: 1})', {}, WRITES),
        store.run('MATCH (c:Cat) RETURN count(c) AS n'),
        store.run('UNWIND [1, 0] AS x CREATE (c:Cat {x: 1 / x})', {}, WRITES),
        store.run('CREATE (:Cat {i: 2})', {}, WRITES),
        store.run('MATCH (n RETURN n'),
        store.sql('SELECT count(*) AS n FROM studio_node'),
        store.run('CREATE (n:Cat) RETURN 1 / 0 AS x', {}, WRITES),
        store.run('MATCH (c:Cat) RETURN count(c) AS n'),
      ]
      const said = await Promise.allSettled(asked as Promise<unknown>[])
      expect(said.map(it => it.status)).toEqual(['fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'rejected', 'fulfilled', 'rejected', 'fulfilled'])
      expect((said[1] as PromiseFulfilledResult<{ rows: unknown }>).value.rows).toEqual([[value(1)]])
      expect((said[5] as PromiseFulfilledResult<unknown>).value).toEqual([{ n: 4 }])
      expect((said[7] as PromiseFulfilledResult<{ rows: unknown }>).value.rows).toEqual([[value(2)]])
    })

  it.each(['startTransaction', 'query', 'commitTransaction'] as const)('is not put back in the middle of a write: %s held open', async method => {
    held(method)
    await Promise.all([store.run('CREATE (:Cat {i: 1})', {}, WRITES), store.reset(), store.run('CREATE (:Cat {i: 2})', {}, WRITES)])
    expect((await store.run('MATCH (c:Cat) RETURN c.i AS i')).rows).toEqual([[value(2)]])
    expect(await count('Person')).toEqual(value(2))
  })

  it('applies each of many writes once, beside reads and failures', async () => {
    const writes = Array.from({ length: 60 }, (_, i) => store.run('CREATE (:Cat {i: $i}) RETURN $i AS i', { i }, WRITES).then(r => r.rows[0]![0]))
    const reads = Array.from({ length: 60 }, () => store.run('MATCH (n:Cat) RETURN count(n) AS n'))
    const failures = Array.from({ length: 20 }, () => store.run('UNWIND [1, 0] AS x CREATE (c:Cat {x: 1 / x})', {}, WRITES).catch(() => 'refused'))
    expect(await Promise.all(writes)).toEqual(Array.from({ length: 60 }, (_, i) => value(i)))
    expect(await Promise.all(failures)).toEqual(Array(20).fill('refused'))
    await Promise.all(reads)
    expect((await store.run('MATCH (n:Cat) RETURN count(n) AS n, count(DISTINCT n.i) AS i')).rows).toEqual([[value(60), value(60)]])
  })

  it('would be clobbered by a rollback of another’s, were it not for the order: the reason for it', async () => {
    const { wasmSqliteDriver, SqliteFunctions, PostgresResultMapper } = await import('@liberation-data/drivine/browser/index.mjs')
    const driver = wasmSqliteDriver(await sqlite3InitModule())
    const session = () => {
      const db = new driver.DatabaseSync('x.db')
      SqliteFunctions.register(db)
      return new SqliteConnection(db, new PostgresResultMapper(), 1000, it => it.close(), 'x')
    }
    const [writing, other] = [session(), session()]
    const { QuerySpecification } = await import('@liberation-data/drivine/browser/index.mjs')
    const sql = (text: string) => new QuerySpecification<unknown>().withStatement({ text, language: 'SQL' })
    await writing.query(sql('CREATE TABLE t(a)'))
    await writing.startTransaction()
    await writing.query(sql('INSERT INTO t VALUES (1)'))
    await other.rollbackTransaction()
    await expect(writing.commitTransaction()).rejects.toThrow(/no transaction is active/)
    expect(await writing.query(sql('SELECT count(*) AS n FROM t'))).toEqual([{ n: 0 }])
  })
})

describe('one thing at a time', () => {
  it('keeps the order asked, gives each its own answer, and goes on after what fails or throws at once', async () => {
    const queue = oneAtATime()
    const log: string[] = []
    const step = (name: string, fail = false) => queue(async () => {
      log.push(`${name} starts`)
      await new Promise(resolve => setTimeout(resolve, 1))
      log.push(`${name} ends`)
      if (fail) throw new Error(name)
      return name
    })
    const said = await Promise.allSettled([step('a'), step('b', true), queue(() => { throw new Error('at once') }), step('c')])
    expect(said.map(it => (it.status === 'fulfilled' ? it.value : (it.reason as Error).message))).toEqual(['a', 'b', 'at once', 'c'])
    expect(log).toEqual(['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends'])
  })
})
