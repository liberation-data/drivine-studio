import { DatabaseRegistry, DatabaseType, OracleConnection, OracleGraph, PostgresGraph } from '@liberation-data/drivine'
import neo4j from 'neo4j-driver'
import { createServer } from 'node:net'
import type { AddressInfo, Socket } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import type { Connection as DrivineConnection, ConnectionProvider } from '@liberation-data/drivine'
import { ConnectionError } from './connections'
import type { Connection } from './connections'
import { boltParameters, falkorCounts, forget, guarded, noGraphNext, NoGraphError, providerFor, readRows, readSql, run, StatementError, suspend } from './datasources'
import type { Flight } from './datasources'
import { hostedEnv } from './fixtures/hosted'

describe('run', () => {
  it.each([
    ['POSTGRES', "CREATE (:Intruder {name: 'x'})"],
    ['POSTGRES', "MATCH (p:Person) SET p.name = 'x' RETURN p"],
    ['POSTGRES', 'MATCH (p) DETACH DELETE p'],
    ['ORACLE', "MERGE (:Intruder {name: 'x'})"],
    ['ORACLE', 'MATCH (p) CALL { WITH p REMOVE p:Person } RETURN p'],
  ] as const)('refuses a statement that writes on %s, before connecting: %s', async (type, statement) => {
    const connection: Connection = { id: type, name: type, type, host: 'nowhere.invalid', database: 'db', source: 'studio' }
    await expect(run(connection, statement)).rejects.toThrow(StatementError)
    await expect(run(connection, statement)).rejects.toThrow(/^This connection is read-only: a statement that writes is not sent\.$/)
  })

  it.each(['POSTGRES', 'ORACLE', 'SQLITE'] as const)('refuses a write in a UNION on %s, which Drivine does not compile', async type => {
    const connection: Connection = { id: `union-${type}`, name: type, type, host: 'nowhere.invalid', database: '/nowhere/db', source: 'studio' }
    const statement = 'MATCH (p) RETURN p.name AS n UNION MATCH (q) FOREACH (x IN [1] | SET q.x = x) RETURN q.name AS n'
    await expect(run(connection, statement)).rejects.toThrow(StatementError)
    await expect(run(connection, statement)).rejects.toThrow(/^A write in a UNION/)
  })

  it.each(['POSTGRES', 'ORACLE'] as const)('says where a statement is not Cypher, or is Cypher Drivine does not compile, on %s, before connecting', async type => {
    const connection: Connection = { id: type, name: type, type, host: 'nowhere.invalid', database: 'db', source: 'studio' }
    await expect(run(connection, 'MATCH (n RETURN n')).rejects.toThrow(StatementError)
    await expect(run(connection, 'MATCH (n RETURN n')).rejects.toThrow(/not Cypher, at line 1/)
    await expect(run(connection, 'CALL apoc.help("x") YIELD name RETURN name')).rejects.toThrow(StatementError)
    // A UNION is compiled whole by the studio, but what is wrong with one is said as Drivine's compiler says it.
    await expect(run(connection, 'MATCH (n) RETURN n UNION MATCH (m) RETURN m')).rejects.toThrow(StatementError)
    await expect(run(connection, 'MATCH (n) RETURN n UNION MATCH (m) RETURN m')).rejects.toThrow(/Each query of a UNION returns the same names/)
  })

  it.each(['POSTGRES', 'ORACLE'] as const)('never connects on %s as Drivine\'s provider does, which makes the graph\'s tables, if it has no other way', async type => {
    const connection: Connection = { id: `${type}-no-way`, name: type, type, host: 'nowhere.invalid', database: 'db', source: 'studio' }
    const probe = DatabaseRegistry.getInstance().builder().withType(type as DatabaseType).host('nowhere.invalid').databaseName('db')
      .register(`${type}-no-way-probe`)
    const Provider = Object.getPrototypeOf(probe) as { connectUnjudged?: unknown; connect: () => Promise<unknown> }
    const connectUnjudged = Provider.connectUnjudged
    const connect = vi.spyOn(Provider, 'connect')
    delete Provider.connectUnjudged
    try {
      await expect(run(connection, 'MATCH (n) RETURN n')).rejects.toThrow(/has no connection that makes nothing/)
      expect(connect).not.toHaveBeenCalled()
    } finally {
      Provider.connectUnjudged = connectUnjudged
      connect.mockRestore()
      await forget(connection.id)
      await probe.end()
    }
  })

  it.each([
    ['POSTGRES', { code: '25006' }],
    ['ORACLE', { errorNum: 1456 }],
  ] as const)('says a write the read-only transaction turned down on %s is the studio\'s doing, and rolls back', async (type, refusal) => {
    const connection: Connection = { id: `${type}-refuses`, name: type, type, host: 'nowhere.invalid', database: 'db', source: 'studio' }
    const probe = DatabaseRegistry.getInstance().builder().withType(type as DatabaseType).host('nowhere.invalid').databaseName('db')
      .register(`${type}-refuses-probe`)
    const Provider = Object.getPrototypeOf(probe) as Record<string, unknown>
    const write = Object.assign(new Error('cannot execute INSERT in a read-only transaction'), refusal)
    const rollback = vi.fn(async () => undefined)
    // Postgres's session is Drivine's connection; Oracle's is oracledb's own, from the pool, which the studio wraps.
    const spy = type === 'POSTGRES'
      ? vi.spyOn(Provider as { connectUnjudged: () => Promise<unknown> }, 'connectUnjudged').mockResolvedValue({
        startTransaction: async () => undefined,
        query: async (spec: { statement: { language: string } }) => (spec.statement.language === 'CYPHER' ? Promise.reject(write) : []),
        rollbackTransaction: rollback,
        release: async () => undefined,
      })
      : vi.spyOn(Provider as { poolOf: () => Promise<unknown> }, 'poolOf').mockResolvedValue({
        getConnection: async () => ({
          // Only the statement itself is turned down: Drivine asks the catalog and the store's functions first.
          execute: vi.fn(async (sql: string) => (sql !== new OracleGraph('drivine').tablesMade && sql.includes('drivine_node') ? Promise.reject(write) : { rows: [] })),
          rollback,
          close: async () => undefined,
        }),
      })
    try {
      await expect(run(connection, 'MATCH (n) RETURN n')).rejects.toThrow(StatementError)
      await expect(run(connection, 'MATCH (n) RETURN n')).rejects.toThrow(/^This connection is read-only:.* read-only transaction$/)
      expect(rollback).toHaveBeenCalled()
    } finally {
      spy.mockRestore()
      await forget(connection.id)
      await probe.end()
    }
  })

  it('says it does not know a type the environment names wrongly, rather than calling it Postgres', async () => {
    const connection = { id: 'environment', name: 'Env', type: 'neo4j', host: 'nowhere.invalid', source: 'environment' } as unknown as Connection
    await expect(run(connection, 'RETURN 1')).rejects.toThrow(StatementError)
    await expect(run(connection, 'RETURN 1')).rejects.toThrow(/neo4j/)
    await expect(run(connection, 'RETURN 1')).rejects.not.toThrow(/Postgres/)
  })
})

/** A Postgres connection whose provider gives the session asked for, and Drivine's provider of it to end after. */
async function onPostgres(id: string, session: Record<string, unknown>) {
  const connection: Connection = { id, name: id, type: 'POSTGRES', host: 'nowhere.invalid', database: 'db', source: 'studio' }
  const probe = DatabaseRegistry.getInstance().builder().withType(DatabaseType.POSTGRES).host('nowhere.invalid').databaseName('db')
    .register(`${id}-probe`)
  const Provider = Object.getPrototypeOf(probe) as { connectUnjudged: () => Promise<unknown> }
  const asked = session.query as ((spec: { statement: { text: string } }) => Promise<unknown>) | undefined
  const { tablesMade } = new PostgresGraph('drivine')
  const spy = vi.spyOn(Provider, 'connectUnjudged').mockResolvedValue({
    startTransaction: async () => undefined,
    release: async () => undefined,
    ...session,
    // The layout's question has its tests on SQLite: here the graph is one with no tables, which asks no more.
    query: async (spec: { statement: { text: string } }) => (spec.statement.text === tablesMade ? [{ made: 0 }] : asked?.(spec)),
  })
  return {
    connection,
    done: async () => {
      spy.mockRestore()
      await forget(id)
      await probe.end()
    },
  }
}

describe('run, where it may write', () => {
  it('runs a statement that writes on Postgres as Drivine compiles it, commits it, and names what it returns', async () => {
    const query = vi.fn(async () => [[{ name: 'Ada' }, 1]])
    const commit = vi.fn(async () => undefined)
    const rollback = vi.fn(async () => undefined)
    const { connection, done } = await onPostgres('postgres-writes', { query, commitTransaction: commit, rollbackTransaction: rollback })
    try {
      const result = await run(connection, "CREATE (n:Person {name: $name}) RETURN n, 1 AS one", { name: 'Ada' }, 10, { writes: true })
      expect(query).toHaveBeenCalledOnce()
      const [spec] = query.mock.calls[0] as unknown as [{ statement: { text: string; language: string }; parameters: unknown }]
      expect(spec.statement).toEqual({ text: 'CREATE (n:Person {name: $name}) RETURN n, 1 AS one', language: 'CYPHER' })
      expect(spec.parameters).toEqual({ name: 'Ada' })
      expect(commit).toHaveBeenCalledOnce()
      expect(rollback).not.toHaveBeenCalled()
      expect(result.columns).toEqual(['n', 'one'])
      expect(result.rows).toEqual([[{ kind: 'map', entries: [{ key: 'name', value: { kind: 'value', value: 'Ada' } }] }, { kind: 'value', value: 1 }]])
      expect(result.written).toEqual({ counts: null })
    } finally {
      await done()
    }
  })

  it('gives a write\'s rows of one item each as a row of its own, a list among them, and stops at the limit', async () => {
    const query = vi.fn(async () => [{ name: 'Ada' }, [1, 2], { name: 'Cy' }])
    const commit = vi.fn(async () => undefined)
    const { connection, done } = await onPostgres('postgres-writes-limit', { query, commitTransaction: commit, rollbackTransaction: async () => undefined })
    try {
      const result = await run(connection, 'UNWIND [1, 2, 3] AS i CREATE (n:Person) RETURN n', {}, 2, { writes: true })
      expect(commit).toHaveBeenCalledOnce()
      expect(result.columns).toEqual(['n'])
      expect(result.rows).toEqual([
        [{ kind: 'map', entries: [{ key: 'name', value: { kind: 'value', value: 'Ada' } }] }],
        [{ kind: 'list', items: [{ kind: 'value', value: 1 }, { kind: 'value', value: 2 }] }],
      ])
      expect(result.truncated).toBe(true)
    } finally {
      await done()
    }
  })

  it('rolls back a write that fails, and commits nothing', async () => {
    const commit = vi.fn(async () => undefined)
    const rollback = vi.fn(async () => undefined)
    const query = vi.fn(async () => Promise.reject(Object.assign(new Error('division by zero'), { code: '22012' })))
    const { connection, done } = await onPostgres('postgres-write-fails', { query, commitTransaction: commit, rollbackTransaction: rollback })
    try {
      await expect(run(connection, 'CREATE (n {x: 1 / 0})', {}, 10, { writes: true })).rejects.toThrow(StatementError)
      expect(commit).not.toHaveBeenCalled()
      expect(rollback).toHaveBeenCalledOnce()
    } finally {
      await done()
    }
  })

  it('says a write may have been committed, where the database fell silent as it was', async () => {
    const commit = vi.fn(async () => Promise.reject(new Error('Connection terminated unexpectedly')))
    const query = vi.fn(async () => [])
    const { connection, done } = await onPostgres('postgres-write-unsure', { query, commitTransaction: commit, rollbackTransaction: async () => undefined })
    try {
      await expect(run(connection, 'CREATE (n:Person)', {}, 10, { writes: true }))
        .rejects.toThrow(/may have been committed.*before running it again.*\(Connection terminated unexpectedly\)/)
      expect(query).toHaveBeenCalledOnce()
      expect(commit).toHaveBeenCalledOnce()
    } finally {
      await done()
    }
  })

  it('says there is no graph where Oracle turns down the block a write is, for a table that is not there', async () => {
    const connection: Connection = { id: 'oracle-no-graph', name: 'o', type: 'ORACLE', host: 'nowhere.invalid', database: 'db', source: 'studio' }
    const probe = DatabaseRegistry.getInstance().builder().withType(DatabaseType.ORACLE).host('nowhere.invalid').databaseName('db').register('oracle-no-graph-probe')
    const block = Object.assign(new Error('ORA-06550: line 9, column 5:\nPL/SQL: ORA-00942: table or view does not exist'), { errorNum: 6550 })
    const spy = vi.spyOn(Object.getPrototypeOf(probe) as { poolOf: () => Promise<unknown> }, 'poolOf').mockResolvedValue({
      getConnection: async () => ({
        execute: async (sql: string) => (sql.startsWith('DECLARE') ? Promise.reject(block) : { rows: sql === new OracleGraph('drivine').tablesMade ? [{ made: 0 }] : [] }),
        rollback: async () => undefined,
        close: async () => undefined,
      }),
    })
    try {
      await expect(run(connection, 'CREATE (n:Person)', {}, 10, { writes: true })).rejects.toThrow(NoGraphError)
    } finally {
      spy.mockRestore()
      await forget(connection.id)
      await probe.end()
    }
  })

  it('says a refusal to write is the database\'s, not the studio\'s, where the statement may write', async () => {
    const refusal = Object.assign(new Error('cannot execute INSERT in a read-only transaction'), { code: '25006' })
    const query = vi.fn(async () => Promise.reject(refusal))
    const { connection, done } = await onPostgres('postgres-write-refused', {
      query, commitTransaction: async () => undefined, rollbackTransaction: async () => undefined,
    })
    try {
      const failed = run(connection, 'CREATE (n:Person)', {}, 10, { writes: true })
      await expect(failed).rejects.toThrow(StatementError)
      await expect(failed).rejects.toThrow(/^cannot execute INSERT in a read-only transaction$/)
    } finally {
      await done()
    }
  })

  it('gives a write\'s RETURN * as its variables, each named', async () => {
    const query = vi.fn(async () => [{ n: { name: 'Ada' } }])
    const { connection, done } = await onPostgres('postgres-writes-star', {
      query, commitTransaction: async () => undefined, rollbackTransaction: async () => undefined,
    })
    try {
      const result = await run(connection, "CREATE (n:Person {name: 'Ada'}) RETURN *", {}, 10, { writes: true })
      expect(result.columns).toEqual(['n'])
      expect(result.rows).toHaveLength(1)
      expect(result.rows[0]).toHaveLength(1)
    } finally {
      await done()
    }
  })

  it('still runs a statement that only reads read-only, and rolls it back, with nothing said to be written', async () => {
    const query = vi.fn(async (spec: { statement: { text: string } }) => (spec.statement.text.startsWith('SET') ? [] : [1]))
    const commit = vi.fn(async () => undefined)
    const rollback = vi.fn(async () => undefined)
    const { connection, done } = await onPostgres('postgres-writes-reads', {
      query, commitTransaction: commit, rollbackTransaction: rollback,
    })
    try {
      const result = await run(connection, 'RETURN 1 AS one', {}, 10, { writes: true })
      expect(result.rows).toEqual([[{ kind: 'value', value: 1 }]])
      expect(result).not.toHaveProperty('written')
      expect(query.mock.calls.map(([spec]) => spec.statement.text)).toEqual(['SET TRANSACTION READ ONLY', 'CALL {\nRETURN 1 AS one\n}\nRETURN `one` AS studio_c0'])
      expect(commit).not.toHaveBeenCalled()
      expect(rollback).toHaveBeenCalledOnce()
    } finally {
      await done()
    }
  })

  it('runs over Bolt in a write session, commits, and counts every change, where it may write; in a read session, rolled back, where not', async () => {
    const connection: Connection = { id: 'bolt-writes', name: 'Neo4j', type: 'NEO4J', host: 'nowhere.invalid', user: 'neo4j', password: 'x', source: 'studio' }
    const probe = neo4j.driver('bolt://nowhere.invalid')
    const commit = vi.fn(async () => undefined)
    const rollback = vi.fn(async () => undefined)
    const modes: unknown[] = []
    const spy = vi.spyOn(Object.getPrototypeOf(probe) as { session: (config: unknown) => unknown }, 'session').mockImplementation(config => {
      modes.push((config as { defaultAccessMode: unknown }).defaultAccessMode)
      return {
        close: async () => undefined,
        beginTransaction: () => ({
          commit,
          rollback,
          run: () => ({
            keys: async () => ['one'],
            async *[Symbol.asyncIterator]() { yield { get: () => 1 } },
            summary: async () => ({ counters: { updates: () => ({ nodesCreated: 2, propertiesSet: 1, indexesAdded: 0 }) } }),
          }),
        }),
      }
    })
    try {
      const written = await run(connection, 'CREATE (n), (m) SET n.x = 1 RETURN 1 AS one', {}, 10, { writes: true })
      expect(written.rows).toEqual([[{ kind: 'value', value: 1 }]])
      expect(written.written).toEqual({
        counts: { nodesCreated: 2, nodesDeleted: 0, relationshipsCreated: 0, relationshipsDeleted: 0, propertiesSet: 1, labelsAdded: 0, labelsRemoved: 0 },
      })
      expect(commit).toHaveBeenCalledOnce()
      expect(rollback).not.toHaveBeenCalled()
      const read = await run(connection, 'RETURN 1 AS one')
      expect(read).not.toHaveProperty('written')
      expect(commit).toHaveBeenCalledOnce()
      expect(rollback).toHaveBeenCalledOnce()
      expect(modes).toEqual([neo4j.session.WRITE, neo4j.session.READ])
    } finally {
      spy.mockRestore()
      await probe.close()
      await forget(connection.id)
    }
  })

  it('runs FalkorDB\'s query that may write, and says what it changed, where it may write; its read-only query where not', async () => {
    const connection: Connection = { id: 'falkor-writes', name: 'FalkorDB', type: 'FALKORDB', host: 'nowhere.invalid', source: 'studio' }
    const probe = DatabaseRegistry.getInstance().builder().withType(DatabaseType.FALKORDB).host('nowhere.invalid').register('falkor-writes-probe')
    const reply = { data: [{ one: 1 }], metadata: ['Nodes created: 1', 'Query internal execution time: 0.1 milliseconds'] }
    const query = vi.fn(async () => reply)
    const roQuery = vi.fn(async () => reply)
    const spy = vi.spyOn(Object.getPrototypeOf(probe) as { connect: () => Promise<unknown> }, 'connect')
      .mockResolvedValue({ graph: { query, roQuery }, release: async () => undefined })
    const built = () => (globalThis as { drivineStudioProviders?: { built: number } }).drivineStudioProviders?.built
    try {
      const written = await run({ ...connection, allowWrites: true }, 'CREATE (n) RETURN 1 AS one', {}, 10, { writes: true })
      expect(query).toHaveBeenCalledOnce()
      expect(roQuery).not.toHaveBeenCalled()
      expect(written.rows).toEqual([[{ kind: 'value', value: 1 }]])
      expect(written.written).toEqual({ counts: { nodesCreated: 1 } })
      // The setting alone does not let a statement write, as a connection's test and the Canvas's loads run it.
      const read = await run({ ...connection, allowWrites: true }, 'RETURN 1 AS one')
      expect(roQuery).toHaveBeenCalledOnce()
      expect(query).toHaveBeenCalledOnce()
      expect(read).not.toHaveProperty('written')
      const before = built()
      await run(connection, 'RETURN 1 AS one')
      // Whether a connection allows writes is not the provider's: turning it off keeps the provider.
      expect(built()).toBe(before)
    } finally {
      spy.mockRestore()
      await forget(connection.id)
      await probe.end()
    }
  })

  describe('a write FalkorDB may have done', () => {
    class ErrorReply extends Error {}
    const asked = async (query: () => Promise<unknown>, writes: boolean) => {
      const connection: Connection = { id: 'falkor-unanswered', name: 'FalkorDB', type: 'FALKORDB', host: 'nowhere.invalid', source: 'studio' }
      const probe = DatabaseRegistry.getInstance().builder().withType(DatabaseType.FALKORDB).host('nowhere.invalid').register('falkor-unanswered-probe')
      const sent = vi.fn(query)
      const spy = vi.spyOn(Object.getPrototypeOf(probe) as { connect: () => Promise<unknown> }, 'connect')
        .mockResolvedValue({ graph: { query: sent, roQuery: sent }, release: async () => undefined })
      try {
        return await run({ ...connection, allowWrites: writes }, 'CREATE (n) RETURN n', {}, 10, { writes }).catch((e: unknown) => e as Error)
      } finally {
        expect(sent).toHaveBeenCalledOnce()
        spy.mockRestore()
        await forget(connection.id)
        await probe.end()
      }
    }
    const unreadable = { get n(): unknown { throw new Error('unread') } }

    it('is not said to have failed where its answer is lost', async () => {
      const said = await asked(async () => { throw new Error('Socket closed unexpectedly') }, true) as Error
      expect(said).not.toBeInstanceOf(StatementError)
      expect(said.message).toMatch(/^FalkorDB .*may be written: look before running it again\. \(Socket closed unexpectedly\)$/)
    })

    it('is said to be written where what it returned can\'t be read', async () => {
      const said = await asked(async () => ({ data: [unreadable], metadata: [] }), true) as Error
      expect(said.message).toMatch(/what it writes is written.*don't run it again\. \(unread\)$/)
    })

    it('is not said to have failed where Redis stopped waiting for it', async () => {
      const said = await asked(async () => { throw new ErrorReply('UNBLOCKED force unblock from blocking operation, instance state changed (master -> replica?)') }, true) as Error
      expect(said).not.toBeInstanceOf(StatementError)
      expect(said.message).toMatch(/may be written: look before running it again/)
    })

    // FalkorDB's own client, with a server that answers as given.
    const serve = async (answer: (socket: Socket, text: string) => void) => {
      const server = createServer(socket => {
        socket.on('error', () => undefined)
        socket.on('data', data => {
          for (const [, command, text] of data.toString().matchAll(/\*\d+\r\n\$\d+\r\n([A-Z._]+)\r\n(?:\$\d+\r\n[^\r]*\r\n\$\d+\r\n([^\r]*))?/g)) {
            if (command === 'INFO') socket.write('$0\r\n\r\n')
            else if (!command!.startsWith('GRAPH.')) socket.write('+OK\r\n')
            else answer(socket, text!)
          }
        })
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      return { server, port: (server.address() as AddressInfo).port }
    }
    const REPLY = ['*3', '*1', '*2', ':1', '$1', 'n', '*1', '*1', '*2', ':8', '*3', ':0', '*1', ':0', '*0', '*1', '$16', 'Nodes created: 1', ''].join('\r\n')
    const DENIED = "-NOPERM User x has no permissions to run the 'graph.ro_query' command\r\n"
    it.each([
      ['its connection is lost as it is answered', undefined, undefined, /^FalkorDB didn't answer.*may be written: look before running it again/, true],
      ['it is answered, and the labels are refused', REPLY, DENIED, /^FalkorDB ran the statement.*don't run it again\. \(NOPERM/, true],
      ['it is answered, and the connection is lost as the labels are read', REPLY, undefined, /^FalkorDB ran the statement.*don't run it again/, true],
      ['it is turned down', '-errMsg: Invalid input\r\n', undefined, /^errMsg: Invalid input$/, true],
      ['it only reads, and the labels are refused', REPLY, DENIED, /^NOPERM/, false],
    ] as const)('is sent once, and said right, by FalkorDB\'s client where %s', async (_, query, names, says, writes) => {
      let sent = 0
      const give = (socket: Socket, reply: string | undefined) => (reply === undefined ? socket.destroy() : socket.write(reply))
      const { server, port } = await serve((socket, text) => {
        if (text.startsWith('CALL db.')) return give(socket, names)
        sent++
        give(socket, query)
      })
      const connection: Connection = { id: `falkor-served-${port}`, name: 'FalkorDB', type: 'FALKORDB', host: '127.0.0.1', port, source: 'studio' }
      try {
        const said = await run({ ...connection, allowWrites: writes }, 'CREATE (n:A) RETURN n', {}, 10, { writes }).catch((e: unknown) => e)
        expect((said as Error).message).toMatch(says)
        expect(sent).toBe(1)
      } finally {
        await forget(connection.id)
        server.close()
      }
    })

    it('keeps each of several sent at once to its own answer, and FalkorDB\'s client connects again after it is lost', async () => {
      // The first three are answered together, once all of them are in.
      const held: (() => void)[] = []
      const { server, port } = await serve((socket, text) => {
        if (text.startsWith('CALL db.')) socket.write(DENIED)
        else if (text.includes('Lost')) socket.destroy()
        else if (text.includes('Later')) socket.write('*1\r\n*1\r\n$16\r\nNodes created: 1\r\n')
        else {
          held.push(() => socket.write(text.includes('Refused') ? '-errMsg: Invalid input\r\n' : REPLY))
          if (held.length === 3) held.forEach(answer => answer())
        }
      })
      const connection: Connection = { id: `falkor-several-${port}`, name: 'FalkorDB', type: 'FALKORDB', host: '127.0.0.1', port, source: 'studio', allowWrites: true }
      const write = (label: string) => run(connection, `CREATE (n:${label}) RETURN n`, {}, 10, { writes: true }).catch((e: unknown) => e as Error)
      try {
        const [one, refused, two] = await Promise.all([write('One'), write('Refused'), write('Two')]) as Error[]
        expect(one!.message).toMatch(/don't run it again/)
        expect(refused).toBeInstanceOf(StatementError)
        expect(refused!.message).toBe('errMsg: Invalid input')
        expect(two!.message).toMatch(/don't run it again/)

        expect((await write('Lost') as Error).message).toMatch(/may be written/)
        expect(await write('Later')).toMatchObject({ written: { counts: { nodesCreated: 1 } } })
        const { client } = await providerFor(connection) as unknown as { client: Promise<NodeJS.EventEmitter> }
        expect((await client).listenerCount('error')).toBe(1)
      } finally {
        await forget(connection.id)
        server.close()
      }
    })

    it('is said to be turned down where FalkorDB did so', async () => {
      const said = await asked(async () => { throw new ErrorReply('errMsg: Invalid input') }, true)
      expect(said).toBeInstanceOf(StatementError)
      expect((said as Error).message).toBe('errMsg: Invalid input')
    })

    it('is only of a write: a read that fails says what it says', async () => {
      expect((await asked(async () => { throw new Error('Socket closed unexpectedly') }, false) as Error).message).toBe('Socket closed unexpectedly')
      expect((await asked(async () => ({ data: [unreadable], metadata: [] }), false) as Error).message).toBe('unread')
    })
  })

  it.each([
    ['NEO4J', Object.assign(new Error('Connection was closed by server'), { code: 'ServiceUnavailable' })],
    ['MEMGRAPH', Object.assign(new Error('At least one SYNC replica has not confirmed'), { code: 'Memgraph.ClientError.MemgraphError.MemgraphError' })],
  ] as const)('doesn\'t say a write failed on %s where its commit isn\'t answered that it was', async (type, lost) => {
    const connection: Connection = { id: `${type}-unanswered`, name: type, type, host: 'nowhere.invalid', user: 'neo4j', password: 'x', source: 'studio' }
    const result = {
      keys: async () => ['one'],
      async *[Symbol.asyncIterator]() { yield { get: () => 1 } },
      summary: async () => ({ counters: { updates: () => ({}) } }),
    }
    const commit = vi.fn(async () => Promise.reject(lost))
    const sent = vi.fn(() => result)
    const probe = neo4j.driver('bolt://nowhere.invalid')
    const spy = vi.spyOn(Object.getPrototypeOf(probe) as { session: () => unknown }, 'session')
      .mockReturnValue({ beginTransaction: () => ({ run: sent, commit, rollback: async () => undefined }), close: async () => undefined })
    try {
      const said = await run({ ...connection, allowWrites: true }, 'CREATE (n) RETURN 1 AS one', {}, 10, { writes: true }).catch((e: unknown) => e)
      expect((said as Error).message).toMatch(/may have been committed: look before running it again/)
      expect((said as { code?: unknown }).code).toBeUndefined()
      expect(sent).toHaveBeenCalledOnce()
      expect(commit).toHaveBeenCalledOnce()
    } finally {
      spy.mockRestore()
      await probe.close()
      await forget(connection.id)
    }
  })

  it.each([
    ['NEO4J', 'Neo.ClientError.Schema.ConstraintValidationFailed', 'Node(0) with label `A` must have the property `name`'],
    ['MEMGRAPH', 'Memgraph.ClientError.MemgraphError.MemgraphError', 'Unable to commit due to unique constraint violation on :A(name)'],
  ] as const)('says a write was turned down on %s where a constraint is broken as it commits', async (type, code, message) => {
    const connection: Connection = { id: `${type}-constraint`, name: type, type, host: 'nowhere.invalid', user: 'neo4j', password: 'x', source: 'studio' }
    const refusal = Object.assign(new Error(message), { code })
    const result = { keys: async () => [], async *[Symbol.asyncIterator]() {}, summary: async () => ({ counters: { updates: () => ({}) } }) }
    const probe = neo4j.driver('bolt://nowhere.invalid')
    const spy = vi.spyOn(Object.getPrototypeOf(probe) as { session: () => unknown }, 'session')
      .mockReturnValue({ beginTransaction: () => ({ run: () => result, commit: async () => Promise.reject(refusal), rollback: async () => undefined }), close: async () => undefined })
    try {
      await expect(run({ ...connection, allowWrites: true }, 'CREATE (:A)', {}, 10, { writes: true })).rejects.toBe(refusal)
    } finally {
      spy.mockRestore()
      await probe.close()
      await forget(connection.id)
    }
  })

  it('says, before connecting, where Drivine does not compile a statement that writes', async () => {
    const connection: Connection = { id: 'pg-no-compile', name: 'Postgres', type: 'POSTGRES', host: 'nowhere.invalid', database: 'db', source: 'studio' }
    await expect(run(connection, 'CREATE (n) RETURN apoc.x(n)', {}, 10, { writes: true })).rejects.toThrow(StatementError)
    await forget(connection.id)
  })
})

describe('readSql', () => {
  it('runs the studio\'s own SQL in a transaction made read-only first, and rolls it back', async () => {
    const query = vi.fn(async (spec: { statement: { text: string } }) => (spec.statement.text.startsWith('SET') ? [] : [{ v: 'Person' }]))
    const rollback = vi.fn(async () => undefined)
    const { connection, done } = await onPostgres('postgres-read-sql', { query, rollbackTransaction: rollback })
    try {
      expect(await readSql(connection, 'SELECT 1 AS v')).toEqual([{ v: 'Person' }])
      expect(query.mock.calls.map(([spec]) => spec.statement)).toEqual([
        { text: 'SET TRANSACTION READ ONLY', language: 'SQL' },
        { text: 'SELECT 1 AS v', language: 'SQL' },
      ])
      expect(rollback).toHaveBeenCalledOnce()
    } finally {
      await done()
    }
  })

  it('says what the database said, as a statement refused, and still rolls back', async () => {
    const rollback = vi.fn(async () => undefined)
    const query = vi.fn(async (spec: { statement: { text: string } }) => {
      if (spec.statement.text.startsWith('SET')) return []
      throw new Error('relation "movies_node" does not exist')
    })
    const { connection, done } = await onPostgres('postgres-read-sql-fails', { query, rollbackTransaction: rollback })
    try {
      await expect(readSql(connection, 'SELECT v FROM movies_node')).rejects.toThrow(/movies_node/)
      expect(rollback).toHaveBeenCalledOnce()
    } finally {
      await done()
    }
  })

  it('refuses a store that doesn\'t take SQL, before connecting', async () => {
    const connection: Connection = { id: 'neo4j-read-sql', name: 'Neo4j', type: 'NEO4J', host: 'nowhere.invalid', source: 'studio' }
    await expect(readSql(connection, 'SELECT 1')).rejects.toThrow(new StatementError("Neo4j doesn't take SQL."))
  })
})

describe('noGraphNext', () => {
  it('offers New in Docker only where the studio runs containers: not hosted (#267)', () => {
    expect(noGraphNext(false)).toContain('New in Docker')
    expect(noGraphNext(true)).not.toContain('Docker')
    expect(noGraphNext(true)).toContain('Create the Graph')
  })
})

describe('falkorCounts', () => {
  it('reads what FalkorDB says it changed, and leaves out its other lines', () => {
    expect(falkorCounts([
      'Labels added: 1', 'Nodes created: 2', 'Properties set: 3', 'Relationships created: 1', 'Nodes deleted: 4',
      'Relationships deleted: 5', 'Labels removed: 6', 'Cached execution: 0', 'Query internal execution time: 0.31 milliseconds',
    ])).toEqual({
      labelsAdded: 1, nodesCreated: 2, propertiesSet: 3, relationshipsCreated: 1, nodesDeleted: 4, relationshipsDeleted: 5, labelsRemoved: 6,
    })
    expect(falkorCounts(['Query internal execution time: 0.1 milliseconds'])).toEqual({})
  })
})

describe('run, with nothing to run', () => {
  it('says so, before connecting', async () => {
    const connection: Connection = { id: 'blank', name: 'Blank', type: 'NEO4J', host: 'nowhere.invalid', source: 'studio' }
    await expect(run(connection, ' \n ')).rejects.toThrow(new StatementError('There is no statement to run.'))
  })
})

describe('run, on a connection Drivine will not build', () => {
  it('says what to fix, as the person\'s to fix, before connecting', async () => {
    const connection: Connection = { id: 'no-user', name: 'No user', type: 'NEO4J', host: 'nowhere.invalid', source: 'studio' }
    await expect(run(connection, 'RETURN 1')).rejects.toThrow(ConnectionError)
    await expect(run(connection, 'RETURN 1')).rejects.toThrow(/username/)
  })
})

describe('providerFor', () => {
  it("connects with the connection's protocol, as the environment's gives it, and Bolt's where it gives none", async () => {
    const connection = (id: string, protocol?: string): Connection => ({
      id, name: id, type: 'NEO4J', host: 'nowhere.invalid', port: 7687, user: 'u', password: 'p', source: 'studio', ...(protocol ? { protocol } : {}),
    })
    try {
      expect(await providerFor(connection('protocol-given', 'neo4j+s'))).toMatchObject({ protocol: 'neo4j+s' })
      expect(await providerFor(connection('protocol-none'))).toMatchObject({ protocol: 'bolt' })
    } finally {
      await forget('protocol-given')
      await forget('protocol-none')
    }
  })
})

describe('boltParameters', () => {
  it('sends a whole number as an integer, everywhere in the parameters, and anything else as it is', () => {
    const sent = boltParameters({ born: 1815, ratio: 1.5, names: ['Ada'], nested: { ids: [1, 2] }, none: null })
    expect(neo4j.isInt(sent.born)).toBe(true)
    expect(sent.ratio).toBe(1.5)
    expect(sent.names).toEqual(['Ada'])
    expect(sent.nested.ids.every((id: unknown) => neo4j.isInt(id))).toBe(true)
    expect(sent.none).toBeNull()
  })
})

describe('connecting a result’s nodes', () => {
  it('asks each store by its own ids: elementId on Neo4j, id() as a number elsewhere, as text on Neptune', async () => {
    const { connecting } = await import('./datasources')
    expect(connecting('NEO4J', ['4:a:1', '4:a:2'])).toEqual({
      statement: 'MATCH (a)-[r]->(b) WHERE elementId(a) IN $ids AND elementId(b) IN $ids RETURN r',
      parameters: { ids: ['4:a:1', '4:a:2'] },
    })
    expect(connecting('POSTGRES', ['14', '15', 'x'])).toEqual({
      statement: 'MATCH (a)-[r]->(b) WHERE id(a) IN $ids AND id(b) IN $ids RETURN r',
      parameters: { ids: [14, 15] },
    })
    expect(connecting('NEPTUNE', ['a', 'b']).parameters).toEqual({ ids: ['a', 'b'] })
  })
})

/** The flights under way, which every route shares (see datasources.ts). */
const registry = () => (globalThis as unknown as { drivineStudioFlights: { flights: Set<Flight>; landed: Set<() => void> } }).drivineStudioFlights

/** A write under way on the connection, as a statement run to write has one, until `finish` lands it. */
function writing(connection: string): { finish: () => void } {
  const flight: Flight = { connection, writes: true, cancels: new Set(), cancelled: false, ended: Promise.resolve() }
  registry().flights.add(flight)
  return {
    finish: () => {
      registry().flights.delete(flight)
      for (const landed of registry().landed) landed()
    },
  }
}

/** A write that fails at once, as one does when nothing listens on its port (1, on this machine). */
const failedWrite = (id: string) => {
  const connection: Connection = { id, name: id, type: 'POSTGRES', host: '127.0.0.1', port: 1, user: 'u', password: 'p', database: 'db', source: 'studio' }
  return readRows(connection, 'CREATE (:Cat)', {}, 1, value => value, { writes: true })
}

describe('suspend', () => {
  const connection = (id: string): Connection =>
    ({ id, name: id, type: 'POSTGRES', host: 'nowhere.invalid', user: 'u', password: 'p', database: 'db', source: 'studio' })

  it('closes every provider, and says the studio may be stopped', async () => {
    const before = await providerFor(connection('suspend-a'))
    const ended = vi.spyOn(before, 'end')
    expect(await suspend()).toEqual({ stoppable: true })
    expect(ended).toHaveBeenCalled()
    // Used again, the connection is opened again.
    expect(await providerFor(connection('suspend-a'))).not.toBe(before)
    await forget('suspend-a')
  })

  it("answers after the grace, without waiting for a provider that won't close", async () => {
    const stuck = await providerFor(connection('suspend-stuck'))
    vi.spyOn(stuck, 'end').mockReturnValue(new Promise(() => undefined))
    const started = performance.now()
    expect(await suspend({ grace: 50 })).toEqual({ stoppable: true })
    expect(performance.now() - started).toBeLessThan(1_000)
  })

  it("leaves a write's connection open, says the studio can't be stopped, and answers again once it has ended", async () => {
    const writer = await providerFor(connection('suspend-writer'))
    const other = await providerFor(connection('suspend-other'))
    const writerEnded = vi.spyOn(writer, 'end')
    const otherEnded = vi.spyOn(other, 'end')
    const write = writing('suspend-writer')
    expect(await suspend({ grace: 10 })).toEqual({ stoppable: false })
    expect(writerEnded).not.toHaveBeenCalled()
    expect(otherEnded).toHaveBeenCalled()
    expect(await providerFor(connection('suspend-writer'))).toBe(writer)

    let answered = false
    const later = suspend({ untilWritten: true, grace: 10 }).then(it => ((answered = true), it))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(answered).toBe(false)
    write.finish()
    expect(await later).toEqual({ stoppable: true })
    expect(writerEnded).toHaveBeenCalled()
  })

  it('leaves alone the connection of a write begun while it waits, and says the studio cannot be stopped', async () => {
    const writer = await providerFor(connection('suspend-late-writer'))
    const writerEnded = vi.spyOn(writer, 'end')
    const suspending = suspend({ grace: 10 })
    const write = writing('suspend-late-writer')
    expect(await suspending).toEqual({ stoppable: false })
    expect(writerEnded).not.toHaveBeenCalled()
    write.finish()
    await forget('suspend-late-writer')
  })

  it("cancels each read's statement before it closes the providers, and never a write's", async () => {
    const reader = await providerFor(connection('suspend-cancel'))
    const said: string[] = []
    vi.spyOn(reader, 'end').mockImplementation(async () => void said.push('closed'))
    const flights = registry().flights
    const flight = (writes: boolean): Flight =>
      ({ connection: writes ? 'suspend-cancel-writer' : 'suspend-cancel', writes, cancels: new Set([async () => void said.push(writes ? 'write cancelled' : 'read cancelled')]), cancelled: false, ended: Promise.resolve() })
    const read = flight(false)
    const write = flight(true)
    flights.add(read).add(write)
    try {
      expect(await suspend({ grace: 10 })).toEqual({ stoppable: false })
    } finally {
      flights.delete(read)
      flights.delete(write)
    }
    expect(said).toEqual(['read cancelled', 'closed'])
    expect(read.cancelled).toBe(true)
    expect(write.cancelled).toBe(false)
  })

  it('counts a write that failed as ended', async () => {
    await expect(failedWrite('suspend-failed')).rejects.toThrow(/ECONNREFUSED/)
    await forget('suspend-failed')
    expect(await suspend({ untilWritten: true, grace: 10 })).toEqual({ stoppable: true })
  })
})

describe('a read suspend() cancelled', () => {
  it('says so, however it ended, and a write never does', async () => {
    const connection: Connection = { id: 'suspend-read', name: 'r', type: 'POSTGRES', host: 'nowhere.invalid', user: 'u', password: 'p', database: 'db', source: 'studio' }
    // Cancelled while its connection is still being opened: it fails as the provider closes under it.
    const reading = readSql(connection, 'SELECT 1')
    await suspend({ grace: 10 })
    await expect(reading).rejects.toThrow('The studio was suspended')
    await expect(failedWrite('suspend-read')).rejects.toThrow(/ECONNREFUSED/)
  }, 30_000)
})

describe("a read's session", () => {
  const flight = (): Flight => ({ connection: 'c', writes: false, cancels: new Set(), cancelled: false, ended: Promise.resolve() })
  const session = () => ({ query: vi.fn(async () => []), release: vi.fn(async (_err?: Error) => undefined) })
  const guard = (it: ReturnType<typeof session>, f: Flight) =>
    guarded(it as unknown as DrivineConnection, {} as ConnectionProvider, f)

  it('is cancellable only until it is released, so a cancel never lands on whoever takes it from the pool next', async () => {
    const f = flight()
    const opened = session()
    const s = guard(opened, f)
    expect(f.cancels.size).toBe(1)
    await s.release()
    expect(f.cancels.size).toBe(0)
    expect(opened.release).toHaveBeenCalledWith(undefined)
  })

  it('is closed rather than pooled where released once cancelled, and sends nothing more', async () => {
    const f = flight()
    const opened = session()
    const s = guard(opened, f)
    f.cancelled = true
    await expect(s.query({} as never)).rejects.toThrow('The studio was suspended')
    expect(opened.query).not.toHaveBeenCalled()
    await s.release()
    expect(opened.release.mock.calls[0]![0]).toBeInstanceOf(StatementError)
  })

  it('is dropped from the pool on Oracle where released once cancelled, as a break sent to it may not have landed yet', async () => {
    const f = flight()
    const close = vi.fn(async (_options?: { drop?: boolean }) => undefined)
    const opened = Object.assign(Object.create(OracleConnection.prototype) as object, { connection: { close } }, session())
    const s = guard(opened as ReturnType<typeof session>, f)
    f.cancelled = true
    await s.release()
    expect(close).toHaveBeenCalledWith({ drop: true })
    expect((opened as ReturnType<typeof session>).release).not.toHaveBeenCalled()
  })
})

describe('a connection New in Docker made', () => {
  it('has its graph made by any route, as Next may give each route its own copy of this module', async () => {
    const connection: Connection = {
      id: 'made-in-docker-routes', name: 'Postgres in Docker', type: 'POSTGRES', host: 'nowhere.invalid', user: 'u', password: 'p', database: 'db', madeInDocker: true, source: 'studio',
    }
    // One route builds its provider, as a test made before its container ran does.
    const provider = await providerFor(connection)
    const made = vi.spyOn(provider, 'connect').mockResolvedValue({ release: async () => undefined } as unknown as DrivineConnection)
    vi.spyOn(provider as ConnectionProvider & { connectUnjudged: () => Promise<DrivineConnection> }, 'connectUnjudged').mockRejectedValue(new Error('no session here'))
    vi.resetModules()
    vi.doMock('./docker', () => ({ runsInOwnContainer: async () => true }))
    try {
      // Another route, with its own copy, runs a statement on it, the container now up.
      const other = await import('./datasources')
      await expect(other.run(connection, 'MATCH (n) RETURN n')).rejects.toThrow('no session here')
      expect(made).toHaveBeenCalledOnce()
    } finally {
      vi.doUnmock('./docker')
      await forget(connection.id)
    }
  })

  it('hosted, has no graph made and no container looked for: its statement goes on to its own answer (#267)', async () => {
    const connection: Connection = {
      id: 'made-in-docker-hosted', name: 'Postgres in Docker', type: 'POSTGRES', host: 'nowhere.invalid', user: 'u', password: 'p', database: 'db', madeInDocker: true, source: 'studio',
    }
    const saved = { ...process.env }
    Object.assign(process.env, hostedEnv())
    const provider = await providerFor(connection)
    const made = vi.spyOn(provider, 'connect').mockResolvedValue({ release: async () => undefined } as unknown as DrivineConnection)
    vi.spyOn(provider as ConnectionProvider & { connectUnjudged: () => Promise<DrivineConnection> }, 'connectUnjudged').mockRejectedValue(new Error('no session here'))
    const looked = vi.fn(async () => true)
    vi.resetModules()
    vi.doMock('./docker', () => ({ runsInOwnContainer: looked }))
    try {
      const other = await import('./datasources')
      await expect(other.run(connection, 'MATCH (n) RETURN n')).rejects.toThrow('no session here')
      expect(looked).not.toHaveBeenCalled()
      expect(made).not.toHaveBeenCalled()
    } finally {
      vi.doUnmock('./docker')
      process.env = saved
      await forget(connection.id)
    }
  })
})
