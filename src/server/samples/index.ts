import { readFileSync, readdirSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { addConnection } from '../connections'
import type { Connection, ConnectionInput } from '../connections'
import { forget, makeGraph, readRows } from '../datasources'
import { studioHome } from '../home'

/**
 * The sample graphs (#76): each a folder here, with sample.json (what it is, its source and licence, its saved
 * queries), load.cypher (the statements that make it, `;` between them) and, where its statements take rows,
 * data.json (each parameter by name). A statement is Cypher, run through Drivine, so a sample loads on every store.
 */

/** A saved query that comes with a sample, opened in Cypher. */
export interface SampleQuery {
  title: string
  cypher: string
}

/** What a sample is, as its sample.json says. */
export interface Sample {
  id: string
  title: string
  description: string
  /** Where its data comes from, and its licence (an SPDX id), with the notice the licence asks for in LICENSE beside it. */
  source: { name: string; url: string }
  licence: string
  /** How many nodes and relationships it makes: pinned by the tests. */
  nodes: number
  relationships: number
  queries: SampleQuery[]
}

/** Where the samples are: beside this file in the source, and so in the standalone build (next.config.ts traces them). */
const SAMPLES = join(process.cwd(), 'src', 'server', 'samples')

/** Every sample, by id, read once. */
let read: Sample[] | undefined
export function samples(): Sample[] {
  read ??= readdirSync(SAMPLES)
    .filter(id => statSync(join(SAMPLES, id)).isDirectory())
    .map(id => ({ id, ...(JSON.parse(readFileSync(join(SAMPLES, id, 'sample.json'), 'utf8')) as Omit<Sample, 'id'>) }))
    .sort((a, b) => a.title.localeCompare(b.title))
  return read
}

/** A sample by id; throws for one there isn't. */
export function sample(id: string): Sample {
  const found = samples().find(s => s.id === id)
  if (!found) throw new SampleError(`There is no sample graph ${id}.`)
  return found
}

/** A sample that can't be made: none of that name, or its graph didn't load. */
export class SampleError extends Error {}

/** A sample's statements, from load.cypher: split at a `;` that ends a line, with `//` comment lines dropped. */
export function statements(id: string): string[] {
  const text = readFileSync(join(SAMPLES, id, 'load.cypher'), 'utf8')
  return text
    .split(/;\s*$/m)
    .map(s => s.split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n').trim())
    .filter(s => s !== '')
}

/** A sample's rows, from data.json: each statement's parameters by name; none for a sample without one. */
export function data(id: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(join(SAMPLES, id, 'data.json'), 'utf8')) as Record<string, unknown>
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw e
  }
}

/** A new file's path for a sample, in the studio's home, beside any made before: northwind.db, then northwind-2.db. */
async function newFile(id: string): Promise<string> {
  const dir = join(studioHome(), 'samples')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  for (let n = 1; ; n++) {
    const file = join(dir, n === 1 ? `${id}.db` : `${id}-${n}.db`)
    try {
      // wx: made new, never one there already.
      await writeFile(file, '', { flag: 'wx', mode: 0o600 })
      return file
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
}

/** What New sample graph made: its connection, and the query to open in Cypher. */
export interface MadeSample {
  connection: Connection
  query: SampleQuery | undefined
}

/**
 * New sample graph: a new SQLite file in the studio's home, the sample loaded into it, and a connection to it named
 * after the sample, that only reads, as a sample is for looking at. Offline, with no server. Loaded on a connection
 * of its own that isn't saved, so that Connections never lists a graph half made, nor can it be run on meanwhile; the
 * connection is added once the sample is in. Where a statement fails, the file is removed again, as a half-made
 * sample is no use to look at and would push the next one to a numbered name, and why is said.
 */
export async function makeSample(id: string): Promise<MadeSample> {
  const it = sample(id)
  const file = await newFile(id)
  const input: ConnectionInput = { name: it.title, type: 'SQLITE', host: '', database: file, graph: 'drivine' }
  const loading: Connection = { ...input, id: `sample-${randomUUID()}`, source: 'studio' }
  try {
    await makeGraph(loading)
    const rows = data(id)
    for (const statement of statements(id)) {
      await readRows(loading, statement, rows, 0, value => value, { writes: true })
    }
  } catch (e) {
    await forget(loading.id)
    await Promise.all(['', '-wal', '-shm', '-journal'].map(end => rm(`${file}${end}`, { force: true })))
    throw new SampleError(`The sample graph ${it.title} didn't load: ${e instanceof Error ? e.message : String(e)}`)
  }
  await forget(loading.id)
  return { connection: await addConnection(input), query: it.queries[0] }
}
