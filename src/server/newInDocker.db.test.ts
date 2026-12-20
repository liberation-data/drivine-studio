import { afterAll, describe, expect, it } from 'vitest'
import { dockerCommand } from '../studio/docker'
import type { DockerDraft } from '../studio/docker'
import type { DatabaseType } from '../studio/database'
import type { Connection } from './connections'
import { forget, NoGraphError, run } from './datasources'
import { freePort, start, status, stop } from './docker'

/*
 * New in Docker, end to end, on each engine it runs (#248): the container started from its defaults, as the form fills
 * them; a connection marked madeInDocker, as the one New in Docker adds; the empty Drivine graph made on Postgres and
 * Oracle; a write and a read in Cypher; and the container stopped and removed. On Postgres, a fresh spin too: a start
 * after a stop that kept the container runs it again with its data, and one after a remove makes a new, empty graph.
 *
 * With Docker, as the studio chooses it where only Docker answers. Each engine on a port nothing here answers on, and
 * its container removed after, whatever the case did. Part of `npm run test:db`: it downloads the images, Oracle's a
 * few GB.
 */

const WRITES = { writes: true }

/** The draft New in Docker starts from: the type, localhost, a free port, and the rest as its defaults fill them. */
async function draftOf(type: DatabaseType): Promise<DockerDraft> {
  const empty: DockerDraft = { type, host: 'localhost', port: String(await freePort(type)), user: '', password: '', database: '' }
  const made = dockerCommand(empty)
  if (made.kind === 'none') throw new Error(made.why)
  return { ...empty, ...made.fill }
}

/** Starts the draft's container and waits until the database answers, as the form's Start does. */
async function started(draft: DockerDraft, seconds: number): Promise<void> {
  await start(draft)
  for (let waited = 0; ; waited += 2) {
    const now = await status(draft)
    if (now.job?.state === 'ready') return
    if (now.job?.state === 'failed') throw new Error(now.job.error)
    if (waited > seconds) throw new Error(`Not ready in ${seconds} s: ${JSON.stringify(now.job)}`)
    await new Promise(resolve => setTimeout(resolve, 2000))
  }
}

/** The connection New in Docker adds for the draft. */
const connectionOf = (draft: DockerDraft): Connection => ({
  id: `new-in-docker-${draft.type.toLowerCase()}`,
  name: `${draft.type} in Docker`,
  type: draft.type,
  host: draft.host,
  port: Number(draft.port),
  ...(draft.user ? { user: draft.user } : {}),
  ...(draft.password ? { password: draft.password } : {}),
  ...(draft.database ? { database: draft.database } : {}),
  madeInDocker: true,
  allowWrites: true,
  source: 'studio',
})

const names = async (connection: Connection): Promise<unknown[]> =>
  (await run(connection, 'MATCH (p:Probe) RETURN p.name AS name ORDER BY name')).rows.map(row => row[0])

const ENGINES: { type: DatabaseType; seconds: number }[] = [
  { type: 'NEO4J', seconds: 300 },
  { type: 'POSTGRES', seconds: 300 },
  { type: 'ORACLE', seconds: 900 },
  { type: 'MEMGRAPH', seconds: 300 },
  { type: 'FALKORDB', seconds: 300 },
]

describe.each(ENGINES)('New in Docker on $type', ({ type, seconds }) => {
  let draft: DockerDraft | undefined
  let connection: Connection | undefined

  afterAll(async () => {
    if (connection) await forget(connection.id)
    if (draft) await stop(draft, true)
  }, 120_000)

  it('starts the database, makes what it needs, and answers a write and a read', async () => {
    draft = await draftOf(type)
    // The studio's container of this kind, by its one name per kind, removed so this one starts from nothing: one left by
    // a run that was stopped, or one a person made with New in Docker on this machine, data and all.
    await stop(draft, true)
    await started(draft, seconds)
    expect(await status(draft)).toMatchObject({ docker: { kind: 'ready' }, container: { kind: 'running', ours: true, port: Number(draft.port) } })
    connection = connectionOf(draft)
    if (type === 'POSTGRES' || type === 'ORACLE') {
      // Not there until the connection marked madeInDocker makes it.
      const plain = { ...connection, id: `${connection.id}-plain`, madeInDocker: false }
      await expect(run(plain, 'MATCH (n) RETURN n')).rejects.toThrow(NoGraphError)
      await forget(plain.id)
    }
    await run(connection, "CREATE (:Probe {name: 'studio'})", {}, undefined, WRITES)
    expect(await names(connection)).toEqual([{ kind: 'value', value: 'studio' }])
  }, (seconds + 120) * 1000)

  it.runIf(type === 'POSTGRES')('runs the same container again after a stop that kept it, with its data', async () => {
    await forget(connection!.id)
    expect(await stop(draft!, false)).toMatchObject({ kind: 'stopped', ours: true })
    await started(draft!, seconds)
    expect(await names(connection!)).toEqual([{ kind: 'value', value: 'studio' }])
  }, (seconds + 120) * 1000)

  it.runIf(type === 'POSTGRES')('makes a new container, and an empty graph, after a remove', async () => {
    await forget(connection!.id)
    expect(await stop(draft!, true)).toEqual({ kind: 'missing' })
    await started(draft!, seconds)
    expect(await names(connection!)).toEqual([])
  }, (seconds + 120) * 1000)

  it('is stopped and removed', async () => {
    await forget(connection!.id)
    expect(await stop(draft!, true)).toEqual({ kind: 'missing' })
    expect((await status(draft!)).container).toEqual({ kind: 'missing' })
  }, 120_000)
})
