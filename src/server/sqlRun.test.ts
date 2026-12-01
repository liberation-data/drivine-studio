import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { runSqlCypher, StatementError } from './sqlRun'
import type { SqlHost, SqlSession } from './sqlRun'

/** A store that keeps what is asked of it, in order, and answers each statement with the next answer. */
function store(...answers: (unknown[] | Error)[]) {
  const log: string[] = []
  const session = (writes: boolean): SqlSession => ({
    query: vi.fn(async (spec: { statement?: { text: string } }) => {
      log.push(`query ${writes ? 'w' : 'r'} ${(spec as never as { statement: { text: string } }).statement.text.slice(0, 6)}`)
      const answer = answers.shift() ?? []
      if (answer instanceof Error) throw answer
      return answer
    }) as never,
    startTransaction: async () => void log.push('start'),
    commitTransaction: async () => void log.push('commit'),
    rollbackTransaction: async () => void log.push('rollback'),
    release: async () => void log.push('release'),
  })
  const host: SqlHost = {
    type: 'SQLITE', graph: 'g', edges: 'g_edge',
    session: async writes => (log.push(`session ${writes ? 'w' : 'r'}`), session(writes)),
    readOnly: async () => void log.push('readOnly'),
    check: async () => void log.push('check'),
    refused: e => e,
  }
  return { host, log }
}
const run = (host: SqlHost, statement: string, writes: boolean, read: (v: unknown) => unknown = v => v) => runSqlCypher(host, statement, {}, 10, read, writes)

describe('running Cypher on a store, whatever opens it', () => {
  it('reads once, where the store refuses a write, even where it may write', async () => {
    for (const writes of [false, true]) {
      const { host, log } = store([1])
      expect((await run(host, 'RETURN 1 AS one', writes)).rows).toEqual([[1]])
      expect(log).toEqual(['session r', 'readOnly', 'check', 'query r CALL {', 'rollback', 'release'])
    }
  })

  it('opens nothing for a write where it may not write', async () => {
    const { host, log } = store()
    await expect(run(host, 'CREATE (n) RETURN n', false)).rejects.toThrow(StatementError)
    expect(log).toEqual([])
  })

  it('writes once, as it was given, its rows read before it commits', async () => {
    const { host, log } = store([{ n: 1 }])
    const result = await run(host, 'CREATE (n:X {n: 1}) RETURN n', true, v => (log.push('read'), v))
    expect(result).toMatchObject({ columns: ['n'], rows: [[{ n: 1 }]], written: { counts: null } })
    expect(log).toEqual(['session w', 'start', 'check', 'query w CREATE', 'read', 'commit', 'release'])
  })

  it('rolls a write back, and sends it no second time, where it fails or its rows can’t be read', async () => {
    const failed = store(new Error('full'))
    await expect(run(failed.host, 'CREATE (n) RETURN n', true)).rejects.toThrow('full')
    expect(failed.log).toEqual(['session w', 'start', 'check', 'query w CREATE', 'rollback', 'release'])
    const unread = store([{ n: 1 }])
    await expect(run(unread.host, 'CREATE (n) RETURN n', true, () => { throw new Error('unread') })).rejects.toThrow('unread')
    expect(unread.log).toEqual(['session w', 'start', 'check', 'query w CREATE', 'rollback', 'release'])
  })

  it('never says a write that may be committed failed, whatever its host makes of errors, or throws before it promises', async () => {
    const lost = (): never => { throw new Error('lost') }
    for (const commitTransaction of [async () => lost(), lost]) {
      const { host, log } = store([])
      const careless: SqlHost = {
        ...host, type: 'POSTGRES',
        session: async writes => ({ ...(await host.session(writes)), commitTransaction }),
        refused: e => new StatementError((e as Error).message),
      }
      const said = await run(careless, 'CREATE (n)', true).catch((e: unknown) => e)
      expect(said).not.toBeInstanceOf(StatementError)
      expect((said as Error).message).toMatch(/may have been committed.*\(lost\)$/)
      expect(log.slice(-2)).toEqual(['rollback', 'release'])
    }
    const { host, log } = store([], [])
    const careless: SqlHost = { ...host, session: async writes => ({ ...(await host.session(writes)), release: lost }) }
    expect(await run(careless, 'CREATE (n)', true)).toMatchObject({ written: { counts: null } })
    expect(log.slice(-1)).toEqual(['commit'])
    // What a rollback throws neither hides what the statement did, nor keeps the session.
    const failed = store(new Error('full'))
    const unrolled: SqlHost = { ...failed.host, session: async writes => ({ ...(await failed.host.session(writes)), rollbackTransaction: lost }) }
    await expect(run(unrolled, 'CREATE (n)', true)).rejects.toThrow('full')
    expect(failed.log.slice(-1)).toEqual(['release'])
  })

  it('says a commit SQLite fails as the host maps it, once, and rolls it back', async () => {
    const full = new Error('database or disk is full')
    const mapped = new StatementError('full')
    for (const commitTransaction of [async () => { throw full }, () => { throw full }]) {
      const { host, log } = store([])
      const refused = vi.fn(() => mapped)
      const failing: SqlHost = { ...host, session: async writes => ({ ...(await host.session(writes)), commitTransaction }), refused }
      await expect(run(failing, 'CREATE (n)', true)).rejects.toBe(mapped)
      expect(refused.mock.calls).toEqual([[full, true]])
      expect(log).toEqual(['session w', 'start', 'check', 'query w CREATE', 'rollback', 'release'])
    }
  })

  it('sends nothing to a graph that is refused, and lets its session go', async () => {
    for (const statement of ['RETURN 1 AS one', 'CREATE (n)']) {
      const { host, log } = store()
      await expect(run({ ...host, check: async () => { throw new StatementError('layout') } }, statement, true)).rejects.toThrow('layout')
      expect(log.filter(it => it.startsWith('query'))).toEqual([])
      expect(log.slice(-2)).toEqual(['rollback', 'release'])
    }
  })

  it('is of no one store or platform: it and what it imports reach nothing of Node’s, nor a store’s client', () => {
    const seen = new Set<string>()
    const outside = new Set<string>()
    const follow = (file: string) => {
      if (seen.has(file)) return
      seen.add(file)
      for (const [, type, from] of readFileSync(file, 'utf8').matchAll(/^(?:import|export)( type)? [^'"]*?from '([^']+)'/gm)) {
        if (type) continue
        if (from!.startsWith('.')) follow(`${join(file, '..', from!)}.ts`)
        else outside.add(from!)
      }
    }
    follow(join(__dirname, 'sqlRun.ts'))
    expect([...outside].sort()).toEqual(['@liberation-data/drivine', '@liberation-data/drivine-cypher-compiler'])
  })
})
