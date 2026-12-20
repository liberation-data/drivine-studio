import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as catalogRoute from '../app/api/catalog/route'
import * as connectRoute from '../app/api/cypher/connect/route'
import * as cypherRoute from '../app/api/cypher/route'
import * as sqlRoute from '../app/api/cypher/sql/route'
import * as compareRoute from '../app/api/cypher/sql/compare/route'
import * as iconsRoute from '../app/api/icons/route'
import * as listsRoute from '../app/api/icons/lists/route'
import * as explainRoute from '../app/api/icons/explain/route'
import * as iconCatalogRoute from '../app/api/icons/catalog/route'
import * as warmRoute from '../app/api/icons/warm/route'
import * as modelsRoute from '../app/api/models/route'
import * as modelFilesRoute from '../app/api/models/files/route'
import * as queriesRoute from '../app/api/queries/route'
import * as foldersRoute from '../app/api/queries/folders/route'
import * as queryRoute from '../app/api/queries/[...id]/route'
import * as schemaRoute from '../app/api/schema/route'
import * as svgRoute from '../app/api/icons/svg/[name]/route'
import { catalog, svg } from '../server/icons/lucide'
import { pageAnswers, PAGE_CONNECTION } from './answers'
import type { Icons, PageGraph } from './answers'
import { kept } from './kept'
import type { Kept } from './kept'
import { pageStore } from './store'
import { nearestBy, vectorsOf } from './nearest'
import type { Embed, Nearest } from './nearest'
import type { Backend } from '../studio/backend'

const inMemory = (): Kept => kept(() => undefined)
const icons: Icons = {
  catalog: async () => catalog(),
  svg: encoded => `icons/${encoded}.svg`,
  load: async url => new Response(svg(url.slice('icons/'.length, -'.svg'.length))),
}
const home = mkdtempSync(join(tmpdir(), 'studio-answers-'))
let page: Backend
let pageKept: Kept
let graph: PageGraph
beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.stubEnv('DRIVINE_STUDIO_HOME', home)
  // The page has no model, so the server is asked without its own.
  ;(globalThis as { drivineStudioEmbed?: unknown }).drivineStudioEmbed = { model: Promise.resolve(null) }
  const store = await pageStore(await sqlite3InitModule(), ["CREATE (:Person {name: 'Ann'})-[:KNOWS {since: 2001}]->(:Film {title: 'X'})"])
  graph = { run: store.run, sql: store.sql, schema: async () => store.schema, compile: async (statement, parameters) => store.compile(statement, parameters), compare: async (statement, parameters) => store.compare(statement, parameters) }
  pageKept = inMemory()
  page = pageAnswers(graph, pageKept, icons)
})
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

type Handler = (request: Request, context: never) => Promise<Response>
/** The server's own answer, by the route that gives it. */
async function server(method: string, path: string, body?: string): Promise<Response> {
  const url = new URL(path, 'http://localhost')
  const of: [RegExp, Record<string, unknown>, (m: RegExpExecArray) => unknown][] = [
    [/^\/api\/cypher$/, cypherRoute, () => ({})], [/^\/api\/cypher\/connect$/, connectRoute, () => ({})], [/^\/api\/cypher\/sql$/, sqlRoute, () => ({})], [/^\/api\/cypher\/sql\/compare$/, compareRoute, () => ({})], [/^\/api\/schema$/, schemaRoute, () => ({})],
    [/^\/api\/catalog$/, catalogRoute, () => ({})], [/^\/api\/models$/, modelsRoute, () => ({})], [/^\/api\/models\/files$/, modelFilesRoute, () => ({})],
    [/^\/api\/icons$/, iconsRoute, () => ({})], [/^\/api\/icons\/lists$/, listsRoute, () => ({})], [/^\/api\/icons\/explain$/, explainRoute, () => ({})],
    [/^\/api\/icons\/catalog$/, iconCatalogRoute, () => ({})], [/^\/api\/icons\/warm$/, warmRoute, () => ({})], [/^\/api\/icons\/svg\/([^/]+)$/, svgRoute, m => ({ name: decodeURIComponent(m[1]!) })],
    [/^\/api\/queries$/, queriesRoute, () => ({})], [/^\/api\/queries\/folders$/, foldersRoute, () => ({})],
    [/^\/api\/queries\/(.+)$/, queryRoute, m => ({ id: m[1]!.split('/').map(decodeURIComponent) })],
  ]
  for (const [pattern, module, params] of of) {
    const m = pattern.exec(url.pathname)
    if (!m) continue
    const handler = module[method] as Handler
    return handler(new Request(url, { method, headers: { host: 'localhost' }, ...(body !== undefined ? { body } : {}) }), { params: Promise.resolve(params(m)) } as never)
  }
  throw new Error(`no route for ${path}`)
}
/** An answer as the page's callers see it, with what is of the moment left out. */
const seen = async (r: Response) => {
  // An answer with no body, as a 204's, reads as null.
  const body = JSON.parse((await r.text() || 'null').replace(/"saved":"[^"]*"/g, '"saved":""')) as { queries?: { name: string; id: string }[] } | null
  // Queries of one name, in different folders, come as the disk gives them.
  if (Array.isArray(body?.queries)) body.queries.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
  return { ok: r.ok, status: r.status, body }
}
const both = async (method: string, path: string, body?: unknown) => {
  const text = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  const [mine, theirs] = [await seen(await page.ask(path, { method, ...(text !== undefined ? { body: text } : {}) })), await seen(await server(method, path, text))]
  expect({ method, path, asked: body, ...mine }).toEqual({ method, path, asked: body, ...theirs })
  return mine
}

/** What is asked of icons, through each list's life: the same of the page and the server, with and without a model. */
const iconSteps = (): [string, string, unknown?][] => {
  const labels = ['Person', 'ChunkNode', 'Order2', 'Zzyzx', '__proto__', 'constructor', 'Work History', '', 'Person']
  return [
    ['POST', '/api/icons', { labels }], ['POST', '/api/icons/explain', { labels }], ['POST', '/api/icons/explain', { labels: ['Person'], picks: 0 }],
    ['POST', '/api/icons', {}], ['POST', '/api/icons', { labels: [1] }], ['POST', '/api/icons', { labels: Array(501).fill('a') }], ['POST', '/api/icons/explain', { labels: 'x' }],
    ['PUT', '/api/icons', { label: 'Zzyzx', icon: 'cat' }], ['PUT', '/api/icons', { label: 'Person', icon: null }], ['PUT', '/api/icons', { label: '__proto__', icon: 'dog' }],
    ['PUT', '/api/icons', { label: 'X', icon: 'no-such-icon' }], ['PUT', '/api/icons', { label: 'X', icon: 'constructor' }], ['PUT', '/api/icons', { label: 'X' }], ['PUT', '/api/icons', { label: '' }], ['PUT', '/api/icons'],
    ['POST', '/api/icons', { labels }], ['PUT', '/api/icons', { label: 'Person', forget: true }], ['POST', '/api/icons', { labels }],
    ['PUT', '/api/icons/lists', { word: 'Work History', icon: 'briefcase' }], ['PUT', '/api/icons/lists', { word: 'person', icon: 'cat' }], ['PUT', '/api/icons/lists', { word: '!!', icon: 'cat' }],
    ['PUT', '/api/icons/lists', { word: 'x', icon: 'nope' }], ['POST', '/api/icons', { labels }], ['POST', '/api/icons/explain', { labels }], ['PUT', '/api/icons/lists', { word: 'person', forget: true }],
    ['PUT', '/api/icons/lists', { onlyByName: 'dog', listed: true }], ['PUT', '/api/icons/lists', { onlyByName: 'cat', listed: true }], ['PUT', '/api/icons/lists', { onlyByName: 'dog', listed: true }],
    ['PUT', '/api/icons/lists', { onlyByName: 'dog', listed: false }], ['PUT', '/api/icons/lists', { onlyByName: 'dog' }], ['PUT', '/api/icons/lists', { onlyByName: 'nope', listed: true }],
    ['PUT', '/api/icons/lists', {}], ['PUT', '/api/icons/lists', '"probe"'], ['PUT', '/api/icons/lists', 'null'], ['PUT', '/api/icons/lists', '[]'], ['PUT', '/api/icons/lists', { word: 1 }],
    ['PUT', '/api/icons/lists', { word: '__proto__', icon: 'cat' }], ['PUT', '/api/icons/lists', { word: 'constructor', icon: 'cat' }], ['PUT', '/api/icons/lists', { word: 'constructor', forget: true }], ['PUT', '/api/icons/lists', { word: 'proto', forget: true }],
    ['POST', '/api/icons', 'null'], ['POST', '/api/icons', '[]'], ['POST', '/api/icons/explain', 'null'], ['POST', '/api/icons/explain', { labels, picks: 'x' }], ['POST', '/api/icons/explain', { labels, picks: null }], ['POST', '/api/icons/explain', { labels: ['x'.repeat(10_000)] }],
    ['PUT', '/api/icons', 'null'], ['PUT', '/api/icons', 'true'], ['PUT', '/api/icons', { label: 'X', icon: 1 }], ['PUT', '/api/icons', { label: 'X', icon: 'cat', forget: 'yes' }], ['PUT', '/api/icons', { label: 'X', icon: 'nope', forget: true }], ['PUT', '/api/icons', { label: '__proto__', forget: true }], ['GET', '/api/icons/lists'], ['GET', '/api/icons/catalog'], ['POST', '/api/icons/warm'],
  ]
}

describe('answered in the page as the server answers', () => {
  it('saved queries, through their life', async () => {
    // The server's start with none; the page's with its examples, unless something was kept (tested below).
    pageKept.set('queries', { folders: [], queries: [] })
    const query = (name: string, folder = '', extra = {}) => ({ name, statement: 'RETURN 1\n', parameters: '', folder, ...extra })
    const steps: [string, string, unknown?][] = [
      ['GET', '/api/queries'],
      ['POST', '/api/queries', query('Keanu')], ['POST', '/api/queries', query('Keanu')], ['POST', '/api/queries', query('  ')], ['POST', '/api/queries', query('..')],
      ['POST', '/api/queries', query('a/b: "c"')], ['POST', '/api/queries', query('x'.repeat(121))], ['POST', '/api/queries', query('Empty', '', { statement: ' ' })],
      ['POST', '/api/queries', query('P', '', { parameters: ' {"a": 1} \n', statement: 'RETURN $a\n\n' })], ['POST', '/api/queries', query('Q', '', { parameters: '*/' })],
      ['POST', '/api/queries', query('F', 'Films')], ['POST', '/api/queries'], ['POST', '/api/queries', 'not json'], ['POST', '/api/queries', '"text"'], ['POST', '/api/queries', 'null'],
      ['POST', '/api/queries/folders', { path: 'Films' }], ['POST', '/api/queries/folders', { path: 'Films' }], ['POST', '/api/queries/folders', { path: ' Films/Keanu ' }],
      ['POST', '/api/queries/folders', { path: 'No/Where' }], ['POST', '/api/queries/folders', { path: '' }], ['POST', '/api/queries/folders', {}], ['POST', '/api/queries/folders', { path: 'a//b' }],
      ['POST', '/api/queries/folders', { path: '../up' }], ['POST', '/api/queries/folders', { path: 'Films/Keanu/3/4' }], ['POST', '/api/queries/folders', { path: 'a/b/c/d/e' }],
      ['POST', '/api/queries', query('In', 'Films')], ['POST', '/api/queries', query('In', 'Films/Keanu')], ['GET', '/api/queries'],
      ['PUT', '/api/queries/Films/In.cypher', query('In', 'Films', { statement: 'RETURN 2' })], ['PUT', '/api/queries/Films/In.cypher', query('Out')],
      ['PUT', '/api/queries/Films/In.cypher', query('Gone')], ['PUT', '/api/queries/Out.cypher', query('Keanu')], ['PUT', '/api/queries/Out.cypher', query('Moved', 'Nowhere')],
      ['PUT', '/api/queries/Out.cypher', query('é ü', 'Films/Keanu')], ['PUT', '/api/queries/Films/Keanu/%C3%A9%20%C3%BC.cypher', query('Back')], ['PUT', '/api/queries/nothing', query('A')],
      ['DELETE', '/api/queries/folders', { path: 'Films' }], ['DELETE', '/api/queries/Films/Keanu/In.cypher'], ['DELETE', '/api/queries/folders', { path: 'Films/Keanu' }],
      ['DELETE', '/api/queries/folders', { path: 'Films' }], ['DELETE', '/api/queries/folders', { path: 'Films' }], ['DELETE', '/api/queries/folders', {}],
      // A file and a folder of one name are never both there.
      ['POST', '/api/queries/folders', { path: 'Back.cypher' }], ['POST', '/api/queries/folders', { path: 'Dir.cypher' }], ['POST', '/api/queries', query('Dir')],
      ['PUT', '/api/queries/Back.cypher', query('Dir')], ['DELETE', '/api/queries/folders', { path: 'Dir.cypher' }],
      ['POST', '/api/queries', query('__proto__')], ['DELETE', '/api/queries/__proto__.cypher'], ['POST', '/api/queries', query('x'.repeat(120))], ['DELETE', `/api/queries/${'x'.repeat(120)}.cypher`],
      ['POST', '/api/queries', query('100% #1 + ü?&')], ['PUT', `/api/queries/${encodeURIComponent('100% #1 + ü &.cypher')}`, query('100% #2')], ['DELETE', '/api/queries/100%25%20%232.cypher'],
      ['POST', '/api/queries', '[]'], ['POST', '/api/queries', '1'], ['POST', '/api/queries', ''], ['POST', '/api/queries/folders', 'null'], ['DELETE', '/api/queries/folders', '[]'],
      ['DELETE', '/api/queries/Back.cypher'], ['DELETE', '/api/queries/Back.cypher'], ['DELETE', '/api/queries/x%2F..%2Fy.cypher'], ['DELETE', '/api/queries/.hidden.cypher'],
      ['GET', '/api/queries'],
    ]
    for (const [method, path, body] of steps) await both(method, path, body)
  })

  it('icons: found by words, chosen, and the lists they are found by', async () => {
    for (const [method, path, body] of iconSteps()) await both(method, path, body)
    for (const name of ['cat', 'a-arrow-down']) {
      expect(await (await page.ask(`/api/icons/svg/${name}`)).text()).toBe(await (await server('GET', `/api/icons/svg/${name}`)).text())
    }
    for (const name of ['nope', '..%2F..%2Fpackage', 'constructor', 'Cat']) await both('GET', `/api/icons/svg/${name}`)
  })

  it('icons by a model, as the server finds them by the same one, and none where it fails', async () => {
    const dir = join(process.cwd(), 'src', 'server', 'icons')
    const bytes = readFileSync(join(dir, 'icon-vectors.bin'))
    const vectors = vectorsOf(JSON.parse(readFileSync(join(dir, 'icon-vectors.json'), 'utf8')), bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
    // A model of its own, the same for both: each text as an icon's vector, so some labels are near one, and those an
    // icon only by name takes are near none.
    const of = (...names: string[]) => {
      const sum = new Array<number>(vectors.dimensions).fill(0)
      for (const name of names) {
        const at = vectors.names.indexOf(name)
        for (let j = 0; j < vectors.dimensions; j++) sum[j]! += vectors.values[at * vectors.dimensions + j]!
      }
      const length = Math.hypot(...sum)
      return sum.map(v => v / length)
    }
    // Near one icon; away from all, so near none enough; and near one an icon only by name, or the person's list, takes.
    const known: Record<string, number[]> = {
      spaceship: of('rocket'), wombat: of('rocket').map(v => -v),
      zzyzx: of('cat'), galaxy: of('orbit'),
    }
    const embed: Embed = async text => {
      if (known[text]) return known[text]
      let hash = 0
      for (const c of text) hash = (hash * 31 + c.codePointAt(0)!) >>> 0
      const at = hash % vectors.names.length
      return Array.from(vectors.values.subarray(at * vectors.dimensions, (at + 1) * vectors.dimensions), v => v / 127)
    }
    const shared = globalThis as { drivineStudioEmbed?: unknown }
    const before = shared.drivineStudioEmbed
    let near: Nearest | null = null
    page = pageAnswers(graph, pageKept, icons, () => near)
    try {
      for (const [model, ours] of [[embed, nearestBy(embed, vectors)], [async () => { throw new Error('no model') }, nearestBy(async () => { throw new Error('no model') }, vectors)]] as const) {
        shared.drivineStudioEmbed = { model: Promise.resolve(model) }
        near = ours
        for (const [method, path, body] of iconSteps()) await both(method, path, body)
        const labels = ['Spaceship', 'Wombat', 'Zzyzx', 'Galaxy', 'GalaxyNode']
        for (const [method, path, body] of [
          ['POST', '/api/icons', { labels }], ['POST', '/api/icons/explain', { labels, picks: 3 }], ['POST', '/api/icons/explain', { labels, picks: 20 }],
          ['PUT', '/api/icons/lists', { onlyByName: 'orbit', listed: true }], ['POST', '/api/icons', { labels }], ['POST', '/api/icons/explain', { labels }],
          ['PUT', '/api/icons/lists', { onlyByName: 'orbit', listed: false }],
        ] as [string, string, unknown?][]) await both(method, path, body)
      }
      const found = (await (await page.ask('/api/icons/explain', { method: 'POST', body: JSON.stringify({ labels: ['Zzyzx', 'Spaceship'] }) })).json()) as Record<string, { source: string; picks: unknown[] }>
      near = nearestBy(embed, vectors)
      const found2 = (await (await page.ask('/api/icons/explain', { method: 'POST', body: JSON.stringify({ labels: ['Zzyzx', 'Spaceship', 'Galaxy', 'Wombat'] }) })).json()) as Record<string, { source: string; picks: unknown[] }>
      // The fake model put some label above the line, so the page's own answer is one the model gave.
      expect(Object.values(found2).some(it => it.source === 'nearest')).toBe(true)
      expect(Object.values(found2).every(it => it.picks.length === 5)).toBe(true)
      expect(Object.values(found).every(it => it.picks.length === 0)).toBe(true)
    } finally {
      shared.drivineStudioEmbed = before
      page = pageAnswers(graph, pageKept, icons)
    }
  })

  it('no model files, as where there are none', async () => {
    for (const path of ['/api/catalog', '/api/models', '/api/models/files', '/api/models/files?path=', '/api/models/files?path=x']) await both('GET', path)
  })

  it('refuses what is asked wrongly, in the server’s words', async () => {
    for (const body of [undefined, 'null', '[]', '""', '1', {}, { connection: 'page', statement: 'x', limit: '1' }, { connection: 'page', statement: 'x', limit: -1 }, { connection: '__proto__', statement: 'RETURN 1' }, { connection: 'page' }, { connection: 'page', statement: 1 }, { connection: 'page', statement: 'x', parameters: [] }, { connection: 'page', statement: 'x', parameters: 'a' },
      { connection: 'page', statement: 'x', limit: 0 }, { connection: 'page', statement: 'x', limit: 1.5 }, { connection: 'page', statement: 'x', limit: 1e9 }, { connection: 'elsewhere', statement: 'RETURN 1' }]) {
      await both('POST', '/api/cypher', body)
    }
    for (const body of [undefined, 'null', '[]', {}, { connection: 'elsewhere', ids: ['1'] }, { connection: 'page', ids: 'x' }, { connection: 'page', ids: [1] }, { connection: 'page', ids: Array(5001).fill('1') }, { connection: 'elsewhere', ids: ['1', '2'] }]) {
      await both('POST', '/api/cypher/connect', body)
    }
    for (const body of [undefined, 'null', '[]', {}, { connection: 'page' }, { connection: 'page', statement: 1 }, { connection: 'page', statement: 'x', parameters: [] }, { connection: 'elsewhere', statement: 'RETURN 1' }]) {
      await both('POST', '/api/cypher/sql', body)
    }
    for (const body of [undefined, 'null', '[]', {}, { statement: 1 }, { connection: 7, statement: 'x' }, { statement: 'x', parameters: [] }, { statement: 'x', parameters: 'a' }, { connection: 'elsewhere', statement: 'RETURN 1' }]) {
      await both('POST', '/api/cypher/sql/compare', body)
    }
    for (const path of ['/api/schema', '/api/schema?connection=', '/api/schema?connection=elsewhere']) await both('GET', path)
  })
})

describe('the page’s graph', () => {
  const json = async (path: string, method = 'GET', body?: unknown) => {
    const r = await page.ask(path, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
    return { status: r.status, body: (await r.json()) as Record<string, unknown> }
  }
  const cypher = (statement: string, extra = {}) => json('/api/cypher', 'POST', { connection: 'page', statement, ...extra })

  it('gives the SQL a statement compiles to on its graph, without running it, or the compiler’s refusal', async () => {
    const sql = (statement: string, extra = {}) => json('/api/cypher/sql', 'POST', { connection: 'page', statement, ...extra })
    const compiled = (await sql('CREATE (p:Person {name: $name}) RETURN p.name AS name', { parameters: { name: 'Bo' } })).body
    // A write on SQLite is bound its parameters as one.
    expect(compiled).toMatchObject({ store: 'SQLITE', parameters: [{ name: '_cy_params', value: '{"name":"Bo"}' }] })
    expect(compiled.sql).toContain('studio_node')
    expect((await cypher('MATCH (p:Person {name: \'Bo\'}) RETURN count(p) AS c')).body).toMatchObject({ rows: [[{ kind: 'value', value: 0 }]] })
    expect((await sql('MATCH p = ()-->() RETURN p')).body).toEqual({ store: 'SQLITE', refusal: expect.stringMatching(/^A path is not a value/) as string })
  })

  it('gives the SQL a statement compiles to on each store, with no connection or with its own, and runs nothing', async () => {
    const compare = (body: unknown) => json('/api/cypher/sql/compare', 'POST', body)
    for (const body of [{}, { connection: 'page' }]) {
      const { status, body: compared } = await compare({ ...body, statement: "CREATE (c:Cat {name: 'Tom'}) RETURN c.name AS name" })
      expect(status).toBe(200)
      // On Postgres a write is a function run first, which the SQL calls: the page's tables are named in either.
      expect((compared.stores as { store: string; sql: string; setup: string[] }[]).map(it => [it.store, [it.sql, ...it.setup].join('\n').includes('studio_node')]))
        .toEqual([['POSTGRES', true], ['ORACLE', true], ['SQLITE', true]])
    }
    // Compiled, never run: the write it compiled made no cat.
    expect((await cypher('MATCH (c:Cat) RETURN count(c) AS c')).body).toMatchObject({ rows: [[{ kind: 'value', value: 0 }]] })
    expect((await compare({ statement: 'RETURN 1', parameters: [1] })).status).toBe(400)
    expect((await compare({ statement: 1 })).status).toBe(400)
    expect(await compare({ connection: 'missing', statement: 'RETURN 1' })).toMatchObject({ status: 400, body: { error: 'There is no connection missing.' } })
  })

  it('is its one connection, which is up, and may be written to', async () => {
    expect((await json('/api/connections')).body).toEqual([PAGE_CONNECTION])
    expect((await json('/api/connections/page/test', 'POST')).body).toEqual({ milliseconds: expect.any(Number) as number })
  })

  it('runs Cypher, connects its nodes, and says what it is made of', async () => {
    expect((await cypher('MATCH (p:Person) RETURN p.name AS name')).body).toMatchObject({ columns: ['name'], rows: [[{ kind: 'value', value: 'Ann' }]] })
    expect((await cypher('MATCH (p:Person {name: $n}) RETURN count(p) AS c', { parameters: { n: 'Ann' }, limit: 1 })).body).toMatchObject({ rows: [[{ kind: 'value', value: 1 }]] })
    expect((await json('/api/cypher/connect', 'POST', { connection: 'page', ids: ['1', '2', 'x'] })).body).toMatchObject({ relationships: [{ type: 'KNOWS', from: '1', to: '2' }], truncated: false })
    expect((await json('/api/cypher/connect', 'POST', { connection: 'page', ids: ['1'] })).body).toEqual({ relationships: [], truncated: false })
    expect((await json('/api/schema?connection=page')).body).toEqual({ labels: ['Film', 'Person'], relationshipTypes: ['KNOWS'], propertyKeys: ['name', 'since', 'title'], milliseconds: expect.any(Number) as number })
    expect(await cypher('CREATE (:Cat)')).toMatchObject({ status: 200, body: { written: { counts: null } } })
  })

  it('says what is wrong with a statement as the person’s to fix', async () => {
    for (const statement of ['MATCH (n RETURN n', '  ', 'RETURN 1 / 0 AS x', 'MATCH p = ()-->() RETURN p']) {
      const said = await cypher(statement)
      expect(said).toMatchObject({ status: 400, body: { error: expect.stringMatching(/./) as string } })
    }
  })

  it('has no connection to add or change, and no Docker', async () => {
    for (const [method, path] of [['POST', '/api/connections'], ['PUT', '/api/connections/page'], ['DELETE', '/api/connections/page'], ['GET', '/api/docker?type=NEO4J'], ['POST', '/api/docker'],
      ['POST', '/api/models'], ['GET', '/api/constructor'], ['PUT', '/api/queries'], ['POST', '/api/query']] as const) {
      expect(await json(path, method, method === 'GET' ? undefined : {})).toMatchObject({ status: 404, body: { error: 'The studio in the browser has nothing there.' } })
    }
  })
})

describe('what its callers rely on', () => {
  it('rejects at once where its signal is aborted, before or while it is answered, and gives no late answer', async () => {
    const run = vi.fn(() => new Promise<never>(() => undefined))
    const slow = pageAnswers({ ...graph, run }, inMemory(), icons)
    const body = JSON.stringify({ connection: 'page', statement: 'RETURN 1' })
    const controller = new AbortController()
    const asked = slow.ask('/api/cypher', { method: 'POST', body, signal: controller.signal })
    controller.abort()
    await expect(asked).rejects.toMatchObject({ name: 'AbortError' })
    run.mockClear()
    await expect(slow.ask('/api/cypher', { method: 'POST', body, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' })
    expect(run).not.toHaveBeenCalled()
  })

  it('gives where an icon is at once, safe unquoted in CSS', () => {
    for (const name of ['cat', 'a b', "a'b", 'a(b)', 'a"b']) {
      const url = page.url(`/api/icons/svg/${encodeURIComponent(name)}`)
      expect(url).toMatch(/^icons\/[^\s"'()\\]+\.svg$/)
    }
    expect(page.url('/desk/x.png')).toBe('/desk/x.png')
  })

  it('never says a write failed for what it returned not being carried', async () => {
    const given = (extra: object) => pageAnswers({ ...graph, run: async () => ({ rows: [[1n]], ...extra }) as never }, inMemory(), icons)
      .ask('/api/cypher', { method: 'POST', body: JSON.stringify({ connection: 'page', statement: 'x' }) }).then(r => r.json())
    expect(await given({ written: { counts: null } })).toMatchObject({ error: expect.stringMatching(/is written, but what it returned can't be read: don't run it again/) as string })
    expect(await given({})).toMatchObject({ error: expect.not.stringMatching(/written/) as string })
  })

  it('says of the studio’s own read of what connects a result that it ends by itself, so the graph is not lost for it', async () => {
    const run = vi.fn(async () => ({ graph: { relationships: [] }, truncated: false }) as never)
    await pageAnswers({ ...graph, run }, inMemory(), icons).ask('/api/cypher/connect', { method: 'POST', body: JSON.stringify({ connection: 'page', ids: ['1', '2'] }) })
    expect(run).toHaveBeenCalledWith(expect.any(String), { ids: [1, 2] }, expect.objectContaining({ ends: true }))
  })

  it('reaches nothing but the studio’s own code, so nothing of Node’s is in the page', () => {
    const reached = new Set<string>()
    const others: string[] = []
    const follow = (file: string) => {
      if (reached.has(file)) return
      reached.add(file)
      for (const [, from] of readFileSync(file, 'utf8').matchAll(/^(?:import|export)\s+(?!type\b)[^'"]*?from '([^']+)'/gm)) {
        if (!from!.startsWith('.')) others.push(`${file}: ${from}`)
        else follow([`${join(dirname(file), from!)}.ts`, `${join(dirname(file), from!)}.tsx`].find(existsSync)!)
      }
    }
    for (const name of ['answers', 'remote', 'kept', 'queries']) follow(join(import.meta.dirname, `${name}.ts`))
    expect(others).toEqual([])
    expect(reached.size).toBeGreaterThan(5)
  })

  it('says a fault of its own as one, not as the person’s', async () => {
    const broken = pageAnswers({ ...graph, run: async () => { throw new TypeError('broken') } }, inMemory(), icons)
    const r = await broken.ask('/api/cypher', { method: 'POST', body: JSON.stringify({ connection: 'page', statement: 'x' }) })
    expect([r.status, await r.json()]).toEqual([502, { error: 'broken' }])
  })
})

describe('the examples', () => {
  it('are what saved queries start with, in a folder of their own, and once changed stay as they were left', async () => {
    const there = new Map<string, string>()
    const store = () => ({ getItem: (k: string) => there.get(k) ?? null, setItem: (k: string, v: string) => void there.set(k, v) })
    const ask = (method: string, path: string, body?: unknown) =>
      pageAnswers(graph, kept(store), icons).ask(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) }).then(r => r.json() as Promise<{ folders: { path: string; queries: number }[]; queries: { id: string }[] }>)
    const first = await ask('GET', '/api/queries')
    expect(first.folders).toEqual([{ path: 'Examples', name: 'Examples', folders: 0, queries: 7 }])
    expect(first.queries.every(q => q.id.startsWith('Examples/') && q.id.endsWith('.cypher'))).toBe(true)
    // Nothing is kept until something is changed.
    expect(there.size).toBe(0)
    const remove = (id: string) => ask('DELETE', `/api/queries/${id.split('/').map(encodeURIComponent).join('/')}`)
    // The first change keeps the rest of the examples with it.
    const [one, ...rest] = first.queries
    await remove(one!.id)
    expect(await ask('GET', '/api/queries')).toMatchObject({ folders: [{ path: 'Examples', queries: 6 }], queries: rest.map(({ id }) => ({ id })) })
    for (const { id } of rest) await remove(id)
    await ask('DELETE', '/api/queries/folders', { path: 'Examples' })
    expect(await ask('GET', '/api/queries')).toEqual({ folders: [], queries: [] })
  })
})

describe('what is kept between visits', () => {
  const storage = () => {
    const held = new Map<string, string>()
    return { held, getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v) }
  }
  it('is there for the next page, and only for it', async () => {
    const there = storage()
    const ask = (b: Backend, method: string, path: string, body?: unknown) => b.ask(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) }).then(r => r.json())
    await ask(pageAnswers(graph, kept(() => there), icons), 'POST', '/api/queries', { name: 'A', statement: 'RETURN 1', parameters: '', folder: '' })
    await ask(pageAnswers(graph, kept(() => there), icons), 'PUT', '/api/icons', { label: 'Zed', icon: 'cat' })
    const next = pageAnswers(graph, kept(() => there), icons)
    // A query added on the first visit is kept beside the examples it started with.
    expect(await ask(next, 'GET', '/api/queries')).toMatchObject({ folders: [{ path: 'Examples', queries: 7 }], queries: expect.arrayContaining([expect.objectContaining({ id: 'A.cypher' })]) as unknown })
    expect(await ask(next, 'POST', '/api/icons', { labels: ['Zed'] })).toEqual({ Zed: { icon: 'cat', source: 'chosen' } })
    expect([...there.held.keys()].every(k => k.startsWith('drivine-studio.page.'))).toBe(true)
  })
  it('is read as none where it is not what it was, or can’t be read, and kept for the visit where it can’t be written', async () => {
    const there = storage()
    for (const bad of ['"text"', '[]', '{"queries":[1,null,{}],"folders":3}', '{"queries":[{"id":"A.cypher","statement":"x"},{"id":"B.cypher","statement":"x","name":1}]}']) {
      there.held.set('drivine-studio.page.queries', bad)
      const r = await pageAnswers(graph, kept(() => there), icons).ask('/api/queries')
      expect([r.status, await r.json()]).toEqual([200, { folders: [], queries: [] }])
    }
    // What can't be read as JSON at all is read as nothing kept: the first visit's examples.
    there.held.set('drivine-studio.page.queries', '{')
    expect(await (await pageAnswers(graph, kept(() => there), icons).ask('/api/queries')).json()).toMatchObject({ folders: [{ path: 'Examples' }] })
    for (const denied of [() => { throw new Error('denied') }, () => undefined, () => ({ getItem: () => { throw new Error('x') }, setItem: () => { throw new Error('full') } })]) {
      const it = kept(denied as never)
      expect(it.get('a')).toBeNull()
      it.set('a', { b: 1 })
      expect(it.get('a')).toEqual({ b: 1 })
    }
  })
})
