import { DatabaseRegistry, DatabaseType, QuerySpecification } from '@liberation-data/drivine'
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ConnectionError } from './connections'
import type { Connection } from './connections'
import { check, connect, forget, makeGraph, NoGraphError, providerFor, readRows, readSql, run, StatementError, suspend, toWrite } from './datasources'
import { owner, shm } from './fixtures/sqliteOwner'
import type { Owner } from './fixtures/sqliteOwner'
import { readSchema } from './schema'
import * as sqlCypherModule from './sqlCypher'

// Its functions, so that one can be replaced: an ES module's own can't be.
vi.mock('./sqlCypher', async original => ({ ...(await original<typeof import('./sqlCypher')>()) }))

// SQLite needs no database running: each file here is made in a folder of the test's own, by Drivine, as an
// application using it would make one.

let dir: string
let made = 0
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'studio-sqlite-'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** A file holding a small graph, written by Drivine through a provider of the test's own. */
async function graphFile(graph = 'drivine'): Promise<string> {
  const file = join(dir, `graph-${++made}.db`)
  const provider = DatabaseRegistry.getInstance().builder().withType(DatabaseType.SQLITE).databaseName(file).defaultGraphPath(graph)
    .register(`sqlite-fixture-${made}`)
  const session = await provider.connect()
  try {
    await session.query(new QuerySpecification().withStatement({
      text: "CREATE (:Person {name: 'Ann', born: 1970})-[:KNOWS {since: 2001}]->(:Person:Pet {name: 'Bo'})",
      language: 'CYPHER',
    }))
  } finally {
    await session.release()
    await provider.end()
  }
  return file
}

/** A file with no graph in it: SQLite's own, with a table of someone else's. */
function otherFile(): string {
  const file = join(dir, `other-${++made}.db`)
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE notes (body TEXT)')
  db.close()
  return file
}

/** A connection to the file, made for the test, and forgotten after it. */
const connections: Connection[] = []
const on = (file: string, more: Partial<Connection> = {}): Connection => {
  const connection: Connection = { id: `sqlite-${++made}`, name: 'SQLite', type: 'SQLITE', host: '', database: file, source: 'studio', ...more }
  connections.push(connection)
  return connection
}
afterAll(async () => {
  for (const c of connections) await forget(c.id)
})

/**
 * The file, and what its write-ahead log holds, where a write would go first. A reader of a file in that mode may
 * leave the log there empty, as any reader does, and its shared index changes with a read: neither is a write.
 */
const written = (file: string): { file: string; log: number } => ({
  file: readFileSync(file).toString('base64'),
  log: existsSync(`${file}-wal`) ? readFileSync(`${file}-wal`).length : 0,
})

/** The tables in the file, read as anyone may read them. */
function tablesIn(file: string): string[] {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map(row => String(row.name))
  } finally {
    db.close()
  }
}

describe('run, on SQLite', () => {
  it('compiles Cypher to SQLite\'s SQL, and gives each node and relationship whole', async () => {
    const connection = on(await graphFile())
    const result = await run(connection, 'MATCH (a)-[r:KNOWS]->(b) RETURN a, r, b.name AS name')
    expect(result.columns).toEqual(['a', 'r', 'name'])
    expect(result.rows).toEqual([[
      { kind: 'node', node: { id: '1', labels: ['Person'], properties: { name: 'Ann', born: 1970 } } },
      { kind: 'relationship', relationship: { id: '1', type: 'KNOWS', from: '1', to: '2', properties: { since: 2001 } } },
      { kind: 'value', value: 'Bo' },
    ]])
    const listed = await run(connection, 'MATCH (n:Person) RETURN collect(n) AS people')
    expect(listed.graph.nodes.map(n => n.id).sort()).toEqual(['1', '2'])
  })

  it('refuses a path, saying what to return in its place, and gives its nodes and relationships whole', async () => {
    const connection = on(await graphFile())
    await expect(run(connection, 'MATCH p = ()-->() RETURN p')).rejects.toThrow(/use nodes\(p\), relationships\(p\)/)
    const { graph } = await run(connection, 'MATCH p = ()-->() RETURN nodes(p) AS ns, relationships(p) AS rs')
    expect(graph.nodes.map(n => n.labels)).toEqual([['Person'], ['Person', 'Pet']])
    expect(graph.relationships).toEqual([{ id: '1', type: 'KNOWS', from: '1', to: '2', properties: { since: 2001 } }])
  })

  it.each([
    ['a comment after it', "MATCH (n:Pet) RETURN n // the pet", ['n'], 1],
    ['an empty comment after a semicolon', 'MATCH (n:Pet) RETURN n; //', ['n'], 1],
    ['a semicolon after it', 'MATCH (n) RETURN n;', ['n'], 2],
    ['a comment after a semicolon', 'MATCH (n:Pet) RETURN n; // the pet', ['n'], 1],
    ['names that need quoting', 'MATCH (n:Pet) RETURN n AS `the pet`', ['the pet'], 1],
    ['names that hold a backtick', 'MATCH (n:Pet) RETURN n AS `a``b`', ['a`b'], 1],
    ['an item with no alias', 'MATCH (n:Pet) RETURN n, n.name', ['n', 'n.name'], 1],
    ['a star', 'MATCH (b)<-[r]-(a) RETURN *', ['a', 'b', 'r'], 1],
    ['a UNION', 'MATCH (n:Pet) RETURN n UNION MATCH (n:Person) RETURN n', ['n'], 2],
    ['a list of nodes and a list of relationships', 'MATCH (a)-[r]->(b) RETURN [a, b] AS ns, collect(r) AS rs', ['ns', 'rs'], 1],
    ['a node that is not there', 'OPTIONAL MATCH (n:Nobody) RETURN n', ['n'], 1],
    ['a variable of the name the studio gives a list item', 'MATCH (studio_x:Pet) RETURN collect(studio_x) AS studio_x', ['studio_x'], 1],
  ])('runs a statement with %s', async (_, statement, columns, rows) => {
    const result = await run(on(await graphFile()), statement)
    expect(result.columns).toEqual(columns)
    expect(result.rows).toHaveLength(rows)
    const kinds = JSON.stringify(result.rows)
    expect(kinds).toMatch(/"kind":"(node|null)"/)
    expect(result.graph.relationships.every(r => r.from === '1' && r.to === '2')).toBe(true)
  })

  it('never takes a semicolon or a comment mark in a text or a quoted name for the statement\'s end', async () => {
    const result = await run(on(await graphFile()), "MATCH (n:Pet) RETURN n, 'a;//' AS `x;/*` /* done; */ ;")
    expect(result.columns).toEqual(['n', 'x;/*'])
    expect(result.rows[0]).toMatchObject([{ kind: 'node' }, { kind: 'value', value: 'a;//' }])
  })

  it.each([[false, 'MATCH (n) RETURN n'], [true, "CREATE (:Person {name: 'x'})"]])(
    'refuses a graph kept in an earlier layout, and changes nothing in it (writes: %s)', async (writes, statement) => {
      const file = await graphFile()
      const db = new DatabaseSync(file)
      // The stamp an application's manager gives a store, as an earlier layout's was.
      db.exec(`INSERT INTO drivine_node (labels, props) VALUES ('["DrivineStore"]', '{"key":"singleton","storeId":"s","engine":"SQLITE","layout":1}')`)
      db.close()
      const before = written(file)
      const connection = on(file, { allowWrites: true })
      const refusal = run(connection, statement, {}, 10, { writes })
      await expect(refusal).rejects.toThrow(StatementError)
      await expect(refusal).rejects.toThrow(/layout/)
      await expect(readSql(connection, 'SELECT 1')).rejects.toThrow(/layout/)
      expect(written(file)).toEqual(before)
    })

  it('runs no statement twice: one that writes adds what it adds once, whatever it returns', async () => {
    const connection = on(await graphFile(), { allowWrites: true })
    for (const tail of ['', ' RETURN c', ' RETURN c.name AS name', ' RETURN *', ' RETURN collect(c) AS cs;']) {
      await run(connection, `CREATE (c:Cat {name: $name})${tail}`, { name: 'Cy' }, 10, { writes: true })
    }
    expect((await run(connection, 'MATCH (c:Cat) RETURN count(c) AS c')).rows).toEqual([[{ kind: 'value', value: 5 }]])
  })

  it('gives a node in a map, or picked by an expression, as its properties, and one named first whole', async () => {
    const connection = on(await graphFile())
    const bo = { kind: 'map', entries: [{ key: 'name', value: { kind: 'value', value: 'Bo' } }] }
    expect((await run(connection, 'MATCH (n:Pet) RETURN head(collect(n)) AS n')).rows).toEqual([[bo]])
    expect((await run(connection, 'MATCH (n:Pet) RETURN {n: n} AS m')).rows).toEqual([[{ kind: 'map', entries: [{ key: 'n', value: bo }] }]])
    expect((await run(connection, 'MATCH (n:Pet) WITH n LIMIT 1 RETURN n')).rows).toMatchObject([[{ kind: 'node' }]])
  })

  it('gives a node or a relationship that is not there, in a list, as null', async () => {
    const result = await run(on(await graphFile()), 'MATCH (n:Pet) OPTIONAL MATCH (n)-[r:KNOWS]->(x) RETURN [n, x] AS ns, [r] AS rs')
    expect(result.rows).toMatchObject([[{ kind: 'list', items: [{ kind: 'node' }, { kind: 'null' }] }, { kind: 'list', items: [{ kind: 'null' }] }]])
  })

  it.each([
    ['WITH * WHERE true MATCH (n:Person) RETURN n.name AS name ORDER BY name LIMIT 2', 'name', ['Ann', 'Bo']],
    ['CALL db.labels()', 'label', ['Person', 'Pet']],
  ])('runs a statement the compiler doesn\'t take inside another as it is, its own LIMIT kept: %s', async (statement, column, values) => {
    const connection = on(await graphFile())
    const result = await run(connection, statement)
    expect(result.columns).toEqual([column])
    expect(result.rows.map(([cell]) => (cell?.kind === 'value' ? cell.value : cell)).sort()).toEqual(values)
    const first = await run(connection, statement, {}, 1)
    expect(first.rows).toHaveLength(1)
    expect(first.truncated).toBe(true)
  })

  it('is refused a write by SQLite itself, should one be taken for a read', async () => {
    const file = await graphFile()
    const before = written(file)
    const connection = on(file, { allowWrites: true })
    const unseen = vi.spyOn(sqlCypherModule, 'statementWrites').mockReturnValue(false)
    try {
      for (const statement of ['CREATE (:Intruder)', 'CREATE (i:Intruder) RETURN i', 'MATCH (n) DETACH DELETE n', 'MATCH (n) SET n.x = 1 RETURN n']) {
        await expect(run(connection, statement, {}, 10, { writes: true })).rejects.toThrow(/readonly database/)
      }
      expect(unseen).toHaveBeenCalledTimes(4)
    } finally {
      unseen.mockRestore()
    }
    expect(written(file)).toEqual(before)
  })

  it.each([
    "CALL { CREATE (c:Cat) RETURN c } RETURN c",
    'MATCH (n:Pet) CALL (n) { SET n.x = 1 } RETURN n',
    'FOREACH (x IN [1] | CREATE (:Cat))',
    "/* MATCH (n) RETURN n */ MERGE (c:Cat {name: 'RETURN'}) // RETURN\n RETURN c",
    'MATCH (n:Pet) REMOVE n.name',
    'MATCH (n:Pet) WITH n LIMIT 1 DETACH DELETE n',
    'CREATE (`MATCH (n) RETURN n`:Cat)',
  ])('takes a statement for one that writes, wherever its write is: %s', async statement => {
    const file = await graphFile()
    const before = written(file)
    await expect(run(on(file), statement)).rejects.toThrow(/is not sent\.$/)
    expect(written(file)).toEqual(before)
    expect(await run(on(file), statement, {}, 10, { writes: true })).toMatchObject({ written: { counts: null } })
  })

  it.each([
    'MATCH (n) RETURN n } CREATE (m:Cat) //',
    'MATCH (n) RETURN n } CREATE (m:Cat) WITH m CALL { RETURN 1 AS n',
    'MATCH (n) RETURN n; CREATE (m:Cat)',
    'MATCH (n) RETURN n; CREATE (m:Cat);',
  ])('refuses a statement that would close the block it is run in, or is two: %s', async statement => {
    const file = await graphFile()
    const before = written(file)
    await expect(run(on(file), statement, {}, 10, { writes: true })).rejects.toThrow(/not Cypher/)
    expect(written(file)).toEqual(before)
  })

  it.each([
    ["'CREATE (n)' AS v", 'CREATE (n)'],
    ['1 AS v // SET n.x = 1', 1],
    ['1 AS v /* } DELETE n; */', 1],
  ])('takes a statement for one that reads, whatever its texts and comments say: RETURN %s', async (item, value) => {
    expect((await run(on(await graphFile()), `RETURN ${item}`)).rows).toEqual([[{ kind: 'value', value }]])
  })

  it('commits nothing of a write that fails partway, or whose rows can\'t be read, so that running it again adds it once', async () => {
    const file = await graphFile()
    const connection = on(file)
    const cats = async () => (await run(connection, 'MATCH (c:Cat) RETURN count(c) AS c')).rows
    await expect(run(connection, 'UNWIND [1, 0] AS x CREATE (c:Cat {x: 1 / x})', {}, 10, { writes: true })).rejects.toThrow(StatementError)
    const unread = () => { throw new Error('unread') }
    await expect(readRows(connection, 'CREATE (c:Cat) RETURN c', {}, 10, unread, { writes: true })).rejects.toThrow('unread')
    expect(await cats()).toEqual([[{ kind: 'value', value: 0 }]])
    // The file is not left locked.
    await run(connection, 'CREATE (c:Cat)', {}, 10, { writes: true })
    expect(await cats()).toEqual([[{ kind: 'value', value: 1 }]])
  })

  it('runs writes asked for at once each once, beside reads', async () => {
    const connection = on(await graphFile())
    await Promise.all(Array.from({ length: 20 }, (_, i) => Promise.all([
      run(connection, 'CREATE (c:Cat {i: $i}) RETURN c', { i }, 10, { writes: true }), run(connection, 'MATCH (n) RETURN n'),
    ])))
    expect((await run(connection, 'MATCH (c:Cat) RETURN count(c) AS c, count(DISTINCT c.i) AS i')).rows)
      .toEqual([[{ kind: 'value', value: 20 }, { kind: 'value', value: 20 }]])
  })

  it('asks a file\'s layout again where the file is another than was asked', async () => {
    const file = await graphFile()
    const connection = on(file)
    await run(connection, 'MATCH (n) RETURN n')
    const other = `${file}.other`
    copyFileSync(file, other)
    const db = new DatabaseSync(other)
    db.exec(`INSERT INTO drivine_node (labels, props) VALUES ('["DrivineStore"]', '{"key":"singleton","storeId":"s","engine":"SQLITE","layout":1}')`)
    db.close()
    for (const log of ['-wal', '-shm']) rmSync(`${file}${log}`, { force: true })
    renameSync(other, file)
    await expect(run(connection, 'CREATE (:Cat)', {}, 10, { writes: true })).rejects.toThrow(/layout/)
    await expect(run(connection, 'MATCH (n) RETURN n')).rejects.toThrow(/layout/)
  })

  it('reads a graph of this layout that has no stamp, and gives it none', async () => {
    const file = await graphFile()
    const before = written(file)
    const connection = on(file)
    expect((await run(connection, 'MATCH (n:Person) RETURN n')).rows).toHaveLength(2)
    expect((await run(connection, 'MATCH (s:DrivineStore) RETURN count(s) AS n')).rows).toEqual([[{ kind: 'value', value: 0 }]])
    expect(written(file)).toEqual(before)
  })

  it('refuses a graph an earlier Drivine made and left empty, and stamps nothing in it', async () => {
    const file = await graphFile()
    const db = new DatabaseSync(file)
    db.exec(`DELETE FROM drivine_node; INSERT INTO drivine_node (labels, props) VALUES ('["DrivineStore"]', '{"key":"singleton","storeId":"s","engine":"SQLITE","layout":1}')`)
    db.close()
    const before = written(file)
    await expect(run(on(file), 'CREATE (:Cat)', {}, 10, { writes: true })).rejects.toThrow(/made by an earlier Drivine and holds nothing yet/)
    expect(written(file)).toEqual(before)
  })

  it('keeps the order and the limit of the statement', async () => {
    const connection = on(await graphFile())
    const names = async (statement: string) => (await run(connection, statement)).graph.nodes.map(n => n.properties.name)
    expect(await names('MATCH (n) RETURN n ORDER BY n.name DESC')).toEqual(['Bo', 'Ann'])
    expect(await names('MATCH (n) RETURN n ORDER BY n.name DESC SKIP 1 LIMIT 1')).toEqual(['Ann'])
  })

  it('binds a map whose keys start with a dollar, as the compiler\'s tags do', async () => {
    const result = await run(on(await graphFile()), "RETURN $m['$float'] AS v", { m: { $float: 'x' } })
    expect(result.rows).toEqual([[{ kind: 'value', value: 'x' }]])
  })

  it('binds a statement\'s parameters, where it reads and where it writes', async () => {
    const connection = on(await graphFile(), { allowWrites: true })
    const read = await run(connection, 'MATCH (n) WHERE n.name IN $names AND n.born >= $born RETURN n.name AS name', { names: ['Ann', 'Bo'], born: 1960 })
    expect(read.rows).toEqual([[{ kind: 'value', value: 'Ann' }]])
    await run(connection, 'CREATE (c:Cat {name: $name}) RETURN c.name AS name', { name: 'Cy' }, 10, { writes: true })
    expect((await run(connection, 'MATCH (c:Cat {name: $name}) RETURN count(c) AS c', { name: 'Cy' })).rows).toEqual([[{ kind: 'value', value: 1 }]])
  })

  it('gives booleans, nulls, floats, lists, maps and text that looks like JSON as the values they are', async () => {
    const result = await run(on(await graphFile()), `RETURN true AS t, null AS n, 1.5 AS f, [1, 'a', false, null] AS l, {k: 'v'} AS m, '{"a":1}' AS j`)
    expect(result.rows).toEqual([[
      { kind: 'value', value: true },
      { kind: 'null' },
      { kind: 'value', value: 1.5 },
      { kind: 'list', items: [{ kind: 'value', value: 1 }, { kind: 'value', value: 'a' }, { kind: 'value', value: false }, { kind: 'null' }] },
      { kind: 'map', entries: [{ key: 'k', value: { kind: 'value', value: 'v' } }] },
      { kind: 'value', value: '{"a":1}' },
    ]])
  })

  it('reads at most the limit, and says there were more', async () => {
    const result = await run(on(await graphFile()), 'MATCH (n) RETURN n.name AS name ORDER BY name', {}, 1)
    expect(result.rows).toEqual([[{ kind: 'value', value: 'Ann' }]])
    expect(result.truncated).toBe(true)
  })

  it('leaves the file as it was where it may not write: a CREATE is refused, and SQL that writes is refused by SQLite', async () => {
    const file = await graphFile()
    const before = written(file)
    const connection = on(file)
    await expect(run(connection, "CREATE (:Intruder {name: 'x'})")).rejects.toThrow(/^This connection is read-only:.* is not sent\.$/)
    // The studio's own SQL is never sent a write, but the file is opened read-only all the same, which SQLite holds to.
    const insert = readSql(connection, `INSERT INTO drivine_node (labels, props) VALUES ('["Intruder"]', '{}')`)
    await expect(insert).rejects.toThrow(StatementError)
    await expect(readSql(connection, 'DELETE FROM drivine_node')).rejects.toThrow(/^This connection is read-only:.*readonly database/)
    await run(connection, 'MATCH (n) RETURN n')
    await check(connection)
    expect(written(file)).toEqual(before)
    expect((await run(connection, 'MATCH (n) RETURN count(n) AS c')).rows).toEqual([[{ kind: 'value', value: 2 }]])
  })

  it('runs a statement that writes, and commits it, where the connection allows writes', async () => {
    const connection = on(await graphFile(), { allowWrites: true })
    const written = await run(connection, "MATCH (a {name: 'Ann'}) CREATE (a)-[:OWNS]->(c:Cat {name: 'Cy'}) RETURN c.name AS name", {}, 10, { writes: true })
    expect(written).toMatchObject({ columns: ['name'], rows: [[{ kind: 'value', value: 'Cy' }]], written: { counts: null } })
    const read = await run(connection, 'MATCH (:Person)-[:OWNS]->(c:Cat) RETURN c.name AS name')
    expect(read.rows).toEqual([[{ kind: 'value', value: 'Cy' }]])
  })

  it('refuses a path with no file there, and makes none, even where the connection allows writes', async () => {
    const file = join(dir, 'missing.db')
    const connection = on(file, { allowWrites: true })
    await expect(check(connection)).rejects.toThrow(ConnectionError)
    await expect(check(connection)).rejects.toThrow(`There is no SQLite file at ${file}.`)
    await expect(run(connection, 'CREATE (:Person)', {}, 1, { writes: true })).rejects.toThrow(ConnectionError)
    expect(existsSync(file)).toBe(false)
    expect(readdirSync(dir).filter(name => name.startsWith('missing'))).toEqual([])
  })

  it('opens a file to write without making it, should it go between its check and its opening', () => {
    const file = join(dir, 'gone #1?.db')
    expect(() => new DatabaseSync(toWrite(file))).toThrow(/unable to open/)
    expect(existsSync(file)).toBe(false)
    const there = otherFile()
    const db = new DatabaseSync(toWrite(there))
    try {
      db.exec('INSERT INTO notes VALUES (1)')
    } finally {
      db.close()
    }
  })

  it('refuses a folder as the file', async () => {
    await expect(check(on(dir))).rejects.toThrow(`${dir} is not a file.`)
  })

  it('says a file without the graph\'s tables doesn\'t hold the graph, and makes none, even where the connection allows writes', async () => {
    const file = otherFile()
    const connection = on(file, { allowWrites: true })
    await expect(check(connection)).rejects.toThrow(NoGraphError)
    await expect(check(connection)).rejects.toThrow(`SQLite has no graph drivine in ${file}: the table drivine_node is not there.`)
    await expect(run(connection, 'CREATE (:Person)', {}, 1, { writes: true })).rejects.toThrow(NoGraphError)
    expect(tablesIn(file)).toEqual(['notes'])
  })

  it('says the graph it has no tables for is one it can make, when asked to', async () => {
    const error = await check(on(otherFile())).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(NoGraphError)
    expect((error as NoGraphError).makeable).toBe(true)
  })

  it('makes the graph when asked to (#176), with Drivine\'s first connection, whether or not the connection allows writes', async () => {
    const file = otherFile()
    const connection = on(file, { graph: 'movies' })
    await expect(makeGraph(connection)).resolves.toEqual({ graph: 'movies' })
    expect(tablesIn(file)).toEqual(expect.arrayContaining(['notes', 'movies_node', 'movies_edge']))
    await expect(check(connection)).resolves.toMatchObject({ milliseconds: expect.any(Number) })
    // Asked again, nothing more is made, and nothing is refused.
    const tables = tablesIn(file)
    await expect(makeGraph(connection)).resolves.toEqual({ graph: 'movies' })
    expect(tablesIn(file)).toEqual(tables)
  })

  it('says where the file may only be read that it made no graph, and tries again when asked again', async () => {
    const file = otherFile()
    const connection = on(file)
    chmodSync(file, 0o444)
    try {
      await expect(makeGraph(connection)).rejects.toThrow('SQLite did not make the graph drivine: the user may not make tables in this database, or the database may only be read.')
      expect(tablesIn(file)).toEqual(['notes'])
    } finally {
      chmodSync(file, 0o644)
    }
    await expect(makeGraph(connection)).resolves.toEqual({ graph: 'drivine' })
    expect(tablesIn(file)).toEqual(expect.arrayContaining(['drivine_node', 'drivine_edge']))
  })

  it('makes no file to make a graph in', async () => {
    const file = join(dir, 'nowhere.db')
    await expect(makeGraph(on(file))).rejects.toThrow(`There is no SQLite file at ${file}.`)
    expect(existsSync(file)).toBe(false)
  })

  it('makes no graph on a connection that only reads, as the world\'s graph hosted', async () => {
    const file = otherFile()
    await expect(makeGraph(on(file, { readOnly: true }))).rejects.toThrow('SQLite only reads: the studio makes no graph in its database.')
    expect(tablesIn(file)).toEqual(['notes'])
  })

  it('makes no graph on the environment\'s connection, read-only or not, which never writes', async () => {
    const file = otherFile()
    await expect(makeGraph(on(file, { name: 'World graph', source: 'environment' })))
      .rejects.toThrow('World graph is the environment\'s: the studio makes no graph in its database.')
    expect(tablesIn(file)).toEqual(['notes'])
  })

  it('leaves a graph that is there already as it is, without Drivine\'s first connection, which may bring it up to date', async () => {
    const connection = on(await graphFile())
    const first = vi.spyOn(await providerFor(connection), 'connect')
    await expect(makeGraph(connection)).resolves.toEqual({ graph: 'drivine' })
    expect(first).not.toHaveBeenCalled()
  })

  it('is a write of the studio\'s own while it makes the graph, so that suspending neither closes it nor lets the studio stop', async () => {
    const file = otherFile()
    const connection = on(file)
    const provider = await providerFor(connection)
    const connecting = provider.connect.bind(provider)
    let go!: () => void
    const gate = new Promise<void>(resolve => (go = resolve))
    let asked!: () => void
    const reached = new Promise<void>(resolve => (asked = resolve))
    vi.spyOn(provider, 'connect').mockImplementation(async () => {
      asked()
      await gate
      return connecting()
    })
    const making = makeGraph(connection)
    await reached
    expect(await suspend({ grace: 50 })).toEqual({ stoppable: false })
    go()
    await expect(making).resolves.toEqual({ graph: 'drivine' })
    expect(tablesIn(file)).toEqual(expect.arrayContaining(['drivine_node', 'drivine_edge']))
  })

  it('reads the graph the connection names, and says where it is another the file holds', async () => {
    const file = await graphFile('movies')
    await expect(check(on(file, { graph: 'movies' }))).resolves.toMatchObject({ milliseconds: expect.any(Number) })
    await expect(check(on(file))).rejects.toThrow(/no graph drivine/)
    expect(tablesIn(file)).toEqual(expect.arrayContaining(['movies_edge', 'movies_node', 'movies_schema']))
    expect(tablesIn(file).filter(name => name.startsWith('drivine'))).toEqual([])
  })

  it('says a file that is not SQLite\'s is not', async () => {
    const file = join(dir, 'notes.txt')
    rmSync(file, { force: true })
    writeFileSync(file, 'not a database, but long enough to be read as a header of one, which it is not.')
    await expect(check(on(file))).rejects.toThrow(/not a SQLite database/)
  })

  it('refuses a relative path from the environment, which the studio\'s server would read from its own folder', async () => {
    const connection = on('data/graph.db', { id: 'environment-sqlite', source: 'environment' })
    await expect(check(connection)).rejects.toThrow(/whole path/)
  })

  it('says a value a statement could not take is the person\'s to fix', async () => {
    const connection = on(await graphFile())
    await expect(run(connection, "MATCH (n) WHERE n.name =~ '[' RETURN n")).rejects.toThrow(StatementError)
  })

  it('connects a result\'s nodes by the ids it gave them, reading only', async () => {
    const file = await graphFile()
    const before = written(file)
    expect(await connect(on(file), ['1', '2'])).toEqual({
      relationships: [{ id: '1', type: 'KNOWS', from: '1', to: '2', properties: { since: 2001 } }],
      truncated: false,
    })
    expect(written(file)).toEqual(before)
  })
})

describe('a SQLite file another application has open in WAL mode (#251)', () => {
  const owners: Owner[] = []
  afterAll(async () => {
    await Promise.all(owners.splice(0).map(it => it.close()))
  })
  const held = async (file: string): Promise<Owner> => {
    const it = await owner(file)
    owners.push(it)
    return it
  }

  it("is read from a copy: each statement sees what the application last committed, and its -shm is left as it was", async () => {
    const file = await graphFile()
    const it = await held(file)
    const connection = on(file)
    const before = shm(file)
    expect((await run(connection, 'MATCH (n:Person) RETURN count(n) AS c')).rows).toEqual([[{ kind: 'value', value: 2 }]])
    expect((await readSchema(connection)).labels).toEqual(expect.arrayContaining(['Person', 'Pet']))
    await expect(check(connection)).resolves.toEqual({ milliseconds: expect.any(Number), inUse: true })
    expect(shm(file)).toBe(before)
    // What the application writes after is there for the next statement.
    await it.write()
    expect((await readSql(connection, 'SELECT count(*) AS n FROM t'))).toEqual([{ n: 2 }])
  })

  it('is written nothing, even where the connection allows writes, saying why; and is once the application has closed it', async () => {
    const file = await graphFile()
    const it = await held(file)
    const connection = on(file, { allowWrites: true })
    const before = shm(file)
    const write = run(connection, "CREATE (:Cat {name: 'Cy'})", {}, 1, { writes: true })
    await expect(write).rejects.toThrow(StatementError)
    await expect(run(connection, "CREATE (:Cat {name: 'Cy'})", {}, 1, { writes: true })).rejects.toThrow(
      /^Didn't write to graph-\d+\.db: another application has it open, and Studio writing to it then could crash that application\./,
    )
    expect(shm(file)).toBe(before)
    expect((await run(connection, 'MATCH (c:Cat) RETURN count(c) AS c')).rows).toEqual([[{ kind: 'value', value: 0 }]])
    await it.close()
    // Its test no longer says another application has it open.
    await expect(check(connection)).resolves.toEqual({ milliseconds: expect.any(Number) })
    await run(connection, "CREATE (:Cat {name: 'Cy'})", {}, 1, { writes: true })
    expect((await run(connection, 'MATCH (c:Cat) RETURN count(c) AS c')).rows).toEqual([[{ kind: 'value', value: 1 }]])
    // Nor after Studio's own write, which leaves no -wal or -shm of its own to be taken for another application's.
    await expect(check(connection)).resolves.toEqual({ milliseconds: expect.any(Number) })
  })

  it("is written to once Create the Graph has made the graph in it, as the provider that made it is closed, and isn't taken for another application", async () => {
    const file = otherFile()
    const connection = on(file, { allowWrites: true })
    await expect(makeGraph(connection)).resolves.toEqual({ graph: 'drivine' })
    expect(existsSync(`${file}-wal`) || existsSync(`${file}-shm`)).toBe(false)
    await run(connection, "CREATE (:Cat {name: 'Cy'})", {}, 1, { writes: true })
    expect((await run(connection, 'MATCH (c:Cat) RETURN count(c) AS c')).rows).toEqual([[{ kind: 'value', value: 1 }]])
  })

  it("leaves no -wal or -shm of its own beside a file in WAL mode that a write found without the graph, so Create the Graph isn't refused after", async () => {
    const file = await graphFile()
    const connection = on(file, { allowWrites: true, graph: 'audit' })
    await expect(run(connection, "CREATE (:Cat {name: 'Cy'})", {}, 1, { writes: true })).rejects.toThrow(NoGraphError)
    expect(existsSync(`${file}-wal`) || existsSync(`${file}-shm`)).toBe(false)
    await expect(makeGraph(connection)).resolves.toEqual({ graph: 'audit' })
  })

  it('has no graph made in it, saying why, and a graph there already is said to be there', async () => {
    const file = otherFile()
    await held(file)
    const before = shm(file)
    await expect(makeGraph(on(file))).rejects.toThrow(/^Didn't make a graph in other-\d+\.db: another application has it open/)
    expect(shm(file)).toBe(before)
    expect(tablesIn(file)).toEqual(['notes', 't'])
    const graph = await graphFile()
    await held(graph)
    await expect(makeGraph(on(graph))).resolves.toEqual({ graph: 'drivine' })
  })
})

describe('readSchema, on SQLite', () => {
  it('reads every label and relationship type, and the property keys, from the graph\'s tables', async () => {
    expect(await readSchema(on(await graphFile()))).toEqual({
      labels: ['Person', 'Pet'],
      relationshipTypes: ['KNOWS'],
      propertyKeys: ['born', 'name', 'since'],
    })
  })

  it('reads labels and keys with quotes, dots and letters past ASCII as they are, not as JSON writes them', async () => {
    const file = await graphFile()
    await run(on(file, { allowWrites: true }), "CREATE (:`Odd \"La'bel`:`ünï cødé` {`we\"ird key`: 1, `a.b`: 2})", {}, 1, { writes: true })
    expect(await readSchema(on(file))).toEqual({
      labels: ['Odd "La\'bel', 'Person', 'Pet', 'ünï cødé'],
      relationshipTypes: ['KNOWS'],
      propertyKeys: ['a.b', 'born', 'name', 'since', 'we"ird key'],
    })
  })
})
