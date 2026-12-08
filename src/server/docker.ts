import { spawn } from 'node:child_process'
import { connect } from 'node:net'

import { DEFAULT_PORTS, dockerArgs, dockerCommand, foundName, sameKind, STUDIO_LABEL } from '../studio/docker'
import type { Container, DockerDraft, DockerHere, DockerOfConnection, DockerRun, DockerStatus, Found, Job, PortHere } from '../studio/docker'
import { DATABASE_TYPES } from '../studio/database'
import type { DatabaseType } from '../studio/database'
import { ConnectionError } from './connections'
import type { Connection } from './connections'
import { check, forget, StatementError } from './datasources'

/*
 * A database to try the studio on, started in Docker on this machine, as Neo4j Desktop starts one: the container the
 * connection editor's command describes, run by the studio's server rather than pasted into a terminal. The server
 * builds the container from the connection's fields alone (`dockerCommand`), runs `docker` with a list of arguments and
 * no shell, and stops or removes only a container that carries the studio's label.
 */

/** How long a database is waited for: Oracle Free opens its database for the first time in a minute or two. */
const WAIT_MS: Partial<Record<DatabaseType, number>> = { ORACLE: 6 * 60_000 }
const WAIT_DEFAULT_MS = 2 * 60_000
const POLL_MS = 2_000

/**
 * Where Docker's command is, as well as the PATH given. The desktop app, opened from the Finder, is given the system's
 * PATH only, which has neither Docker Desktop's nor Homebrew's directory in it.
 */
const PATH = [
  process.env.PATH ?? '',
  '/usr/local/bin',
  '/opt/homebrew/bin',
  '/Applications/Docker.app/Contents/Resources/bin',
].filter(Boolean).join(':')

interface Ran {
  code: number
  out: string
  err: string
}

/** Runs `docker` with these arguments, each line it prints given to `line` as it comes. Never through a shell. */
export function docker(args: readonly string[], line?: (text: string) => void): Promise<Ran> {
  return new Promise(resolve => {
    let out = ''
    let err = ''
    let child
    try {
      child = spawn('docker', args, { env: { ...process.env, PATH }, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      resolve({ code: -1, out: '', err: e instanceof Error ? e.message : String(e) })
      return
    }
    const each = (chunk: Buffer, into: 'out' | 'err') => {
      const text = chunk.toString()
      if (into === 'out') out += text
      else err += text
      for (const part of text.split(/[\r\n]+/)) if (part.trim()) line?.(part.trim())
    }
    child.stdout.on('data', (chunk: Buffer) => each(chunk, 'out'))
    child.stderr.on('data', (chunk: Buffer) => each(chunk, 'err'))
    child.on('error', (e: NodeJS.ErrnoException) => resolve({ code: -1, out, err: e.code === 'ENOENT' ? 'ENOENT' : e.message }))
    child.on('close', code => resolve({ code: code ?? -1, out, err }))
  })
}

/** Whether Docker is installed, and its engine running. */
export async function dockerHere(): Promise<DockerHere> {
  const ran = await docker(['version', '--format', '{{.Server.Version}}'])
  if (ran.code === 0) return { kind: 'ready' }
  if (ran.err === 'ENOENT') {
    return { kind: 'absent', installed: false, why: 'Docker is not installed here. Install Docker Desktop (docker.com), start it, and try again.' }
  }
  return { kind: 'absent', installed: true, why: 'Docker is installed but its engine is not running. Start Docker Desktop, and try again.' }
}

/** What `docker inspect` says of a container, as far as the studio needs it. */
export function containerOf(inspected: unknown, run: Pick<DockerRun, 'inside'>): Container {
  const it = (Array.isArray(inspected) ? inspected[0] : inspected) as
    | { State?: { Running?: boolean }; Config?: { Labels?: Record<string, string> | null }; HostConfig?: { PortBindings?: Record<string, { HostPort?: string }[] | null> | null } }
    | undefined
  if (!it) return { kind: 'missing' }
  const binding = it.HostConfig?.PortBindings?.[`${run.inside}/tcp`]?.[0]?.HostPort
  return {
    kind: it.State?.Running ? 'running' : 'stopped',
    ours: it.Config?.Labels?.[STUDIO_LABEL] === '1',
    port: binding ? Number(binding) : null,
  }
}

async function container(run: DockerRun): Promise<Container> {
  const ran = await docker(['container', 'inspect', run.name])
  if (ran.code !== 0) return { kind: 'missing' }
  try {
    return containerOf(JSON.parse(ran.out), run)
  } catch {
    return { kind: 'missing' }
  }
}

// One start at a time for each container, kept across the dev server's reloads of this module.
const jobs: Map<string, Job> = ((globalThis as { __studioDockerJobs?: Map<string, Job> }).__studioDockerJobs ??= new Map())

const active = (job: Job | undefined) => job !== undefined && job.state !== 'ready' && job.state !== 'failed'

/** The container for a draft, or why there is none. */
function runOf(draft: DockerDraft): { run: DockerRun; fill: Partial<DockerDraft> } {
  const made = dockerCommand(draft)
  if (made.kind === 'none') throw new ConnectionError(made.why)
  return { run: made.run, fill: made.fill }
}

/**
 * Whether a connection is to a database the studio runs here: its own container, carrying the studio's label, running
 * and publishing the connection's port. One New in Docker made whose container never started, as on a port the
 * person's own database holds, reaches that database instead, where the studio makes nothing.
 */
export async function runsInOwnContainer(connection: Connection): Promise<boolean> {
  const made = dockerCommand({
    type: connection.type,
    host: connection.host,
    port: connection.port ? String(connection.port) : '',
    user: connection.user ?? '',
    password: connection.password ?? '',
    database: connection.database ?? '',
  })
  if (made.kind === 'none') return false
  const there = await container(made.run)
  return there.kind === 'running' && there.ours && there.port === made.run.port
}

export async function status(draft: DockerDraft): Promise<DockerStatus> {
  const { run } = runOf(draft)
  const here = await dockerHere()
  const there: Container = here.kind === 'ready' ? await container(run) : { kind: 'missing' }
  // The container's own port is not taken from it: only something else on it is said.
  const own = there.kind === 'running' && there.port === run.port
  return { docker: here, container: there, port: own ? { kind: 'free' } : await portHere(run.port, here.kind === 'ready'), job: jobs.get(run.name) ?? null }
}

/**
 * Whether anything answers on the port here, and if so what: the container that publishes it, when Docker's does, and
 * the kind of database, from the image the container was made from or else from how the port answers a greeting.
 */
/**
 * A port to start a database of a kind on: its usual one, else the next that nothing here answers on, so a new one
 * never lands on one already running. Twenty tries, then the usual one, for the start to say what holds it.
 */
export const freePort = (type: DatabaseType): Promise<number> => firstFreeFrom(Number(DEFAULT_PORTS[type]))

/** The first of twenty ports from this one that nothing here answers on, or this one when all are taken. */
export async function firstFreeFrom(usual: number): Promise<number> {
  for (let port = usual; port < usual + 20; port++) if (!(await listening(port))) return port
  return usual
}

export async function portHere(port: number, askDocker: boolean): Promise<PortHere> {
  if (!(await listening(port))) return { kind: 'free' }
  let by: string | null = null
  let container: string | null = null
  let image: string | null = null
  let runs: Found | null = null
  if (askDocker) {
    // `publish=` matches a container's own port as well as the one it publishes here: each is inspected, and only one
    // that holds this port here is said. Only one made to publish it is named to link: a port Docker picked for it is
    // another once it starts again.
    const ran = await docker(['ps', '--filter', `publish=${port}`, '--format', '{{.Names}}'])
    const names = ran.code === 0 ? ran.out.split(/\r?\n/).map(n => n.trim()).filter(Boolean) : []
    for (const name of names) {
      const made = await docker(['container', 'inspect', name])
      if (made.code !== 0) continue
      let inspected: unknown
      try {
        inspected = JSON.parse(made.out) as unknown
      } catch {
        continue
      }
      const it = (Array.isArray(inspected) ? inspected[0] : inspected) as { Name?: unknown; Config?: { Image?: unknown } } | undefined
      const published = publishedPorts(inspected).includes(port)
      if (!it || it.Name !== `/${name}` || !(published || boundPorts(inspected).includes(port))) continue
      by = `the container ${name}`
      container = published ? name : null
      // The image it was made from, by name: `docker ps` gives an id once the name has moved to a newer image.
      image = typeof it.Config?.Image === 'string' && it.Config.Image.trim() ? it.Config.Image.trim() : null
      if (image) runs = kindOfImage(image)
      break
    }
  }
  return { kind: 'taken', by, container, image, runs: runs ?? (await greeted(port)) }
}

/** The kind of database an image is of, by the names Docker Hub gives them. */
export function kindOfImage(image: string): DatabaseType | null {
  const name = image.toLowerCase()
  if (/neo4j/.test(name)) return 'NEO4J'
  if (/memgraph/.test(name)) return 'MEMGRAPH'
  if (/falkordb/.test(name)) return 'FALKORDB'
  if (/postgres|pgvector|postgis|timescale/.test(name)) return 'POSTGRES'
  if (/oracle/.test(name)) return 'ORACLE'
  return null
}

/**
 * What answers on a port, by the opening each protocol starts with, sent to it in turn: Bolt's handshake (Neo4j and
 * Memgraph), Postgres's request for TLS, and Redis's PING (FalkorDB). None needs a password, and each is answered, or
 * not, before anything is asked of the database. Oracle's is not tried: its listener's greeting is long to write.
 */
export async function greeted(port: number): Promise<Found | null> {
  const bolt = Buffer.from([0x60, 0x60, 0xb0, 0x17, 0, 0, 4, 5, 0, 0, 0, 5, 0, 0, 0, 4, 0, 0, 0, 3])
  if ((await reply(port, bolt))?.length === 4) return 'BOLT'
  const tls = Buffer.from([0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f])
  const postgres = await reply(port, tls)
  if (postgres?.length === 1 && (postgres[0] === 0x53 || postgres[0] === 0x4e)) return 'POSTGRES'
  const redis = await reply(port, Buffer.from('PING\r\n'))
  if (redis && (redis[0] === 0x2b || redis[0] === 0x2d)) return 'FALKORDB'
  return null
}

/** The first bytes a port answers this with, or null when it answers nothing in a moment. */
const reply = (port: number, hello: Buffer): Promise<Buffer | null> =>
  new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port })
    const done = (answer: Buffer | null) => {
      socket.destroy()
      resolve(answer)
    }
    socket.setTimeout(800, () => done(null))
    socket.once('connect', () => socket.write(hello))
    socket.once('data', (data: Buffer) => done(data))
    socket.once('error', () => done(null))
    socket.once('end', () => done(null))
  })

const listening = (port: number): Promise<boolean> =>
  new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port })
    const done = (answer: boolean) => {
      socket.destroy()
      resolve(answer)
    }
    socket.setTimeout(500, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })

/** What a draft says of the type, checked: the browser's word for it is not taken on trust. */
export function draftOf(input: unknown): DockerDraft {
  const given = (input ?? {}) as Record<string, unknown>
  const text = (key: string) => (typeof given[key] === 'string' ? (given[key] as string) : '')
  const type = text('type') as DatabaseType
  if (!DATABASE_TYPES.includes(type)) throw new ConnectionError(`The studio runs no database of type ${type || 'none'} in Docker.`)
  return { type, host: text('host'), port: text('port'), user: text('user'), password: text('password'), database: text('database') }
}

/**
 * Starts the container, pulling its image first when it is not here, and waits until the database answers. Returns at
 * once; the job says how it is going. A container the studio made before is started again as it is, provided it was
 * made for the same port; one it did not make is left alone.
 */
export async function start(draft: DockerDraft): Promise<Job> {
  const { run, fill } = runOf(draft)
  const current = jobs.get(run.name)
  if (active(current)) return current!
  const here = await dockerHere()
  if (here.kind === 'absent') throw new ConnectionError(here.why)
  const there = await container(run)
  if (there.kind !== 'missing' && !there.ours) {
    throw new ConnectionError(`A container named ${run.name} is here that the studio did not make. Remove it, or start it yourself.`)
  }
  if (there.kind !== 'missing' && there.port !== null && there.port !== run.port) {
    throw new ConnectionError(`${run.name} was made for port ${there.port}. Set Port to ${there.port}, or remove it to make one for ${run.port}.`)
  }
  // Something else on the port would only make Docker's start fail, after a download: said before anything is done.
  if (!(there.kind === 'running' && there.port === run.port)) {
    const port = await portHere(run.port, true)
    if (port.kind === 'taken') {
      throw new ConnectionError(
        sameKind(port.runs, draft.type)
          ? `${foundName(port.runs!)} is already running on port ${run.port}${port.by ? `, in ${port.by}` : ''}. There's nothing to start: Test the connection to use it.`
          : portTakenBy(run.port, port.by),
      )
    }
  }
  const job: Job = { state: 'starting', detail: '', started: Date.now() }
  jobs.set(run.name, job)
  void startIn(job, run, { ...draft, ...fill }, there).catch((e: unknown) => {
    job.state = 'failed'
    job.error = e instanceof Error ? e.message : String(e)
  })
  return job
}

async function startIn(job: Job, run: DockerRun, settings: DockerDraft, there: Container) {
  const say = (text: string) => {
    job.detail = text
  }
  if (there.kind === 'missing') {
    if ((await docker(['image', 'inspect', run.image])).code !== 0) {
      job.state = 'pulling'
      say(`Downloading ${run.image}`)
      const pulled = await docker(['pull', run.image], say)
      if (pulled.code !== 0) throw new Error(`Docker could not download ${run.image}: ${lastLine(pulled.err) || 'no reason given'}`)
    }
    job.state = 'starting'
    say(`Starting ${run.name}`)
    const ran = await docker(dockerArgs(run))
    if (ran.code !== 0) throw new Error(portTaken(ran.err) ? portTakenBy(run.port, null) : lastLine(ran.err))
  } else if (there.kind === 'stopped') {
    job.state = 'starting'
    say(`Starting ${run.name} again`)
    const ran = await docker(['start', run.name])
    if (ran.code !== 0) throw new Error(portTaken(ran.err) ? portTakenBy(run.port, null) : lastLine(ran.err))
  }
  job.state = 'waiting'
  say('Waiting for the database to answer')
  const answered = await waitFor(settings, run, say)
  job.milliseconds = answered
  job.state = 'ready'
  say(`Answered in ${Math.round(answered / 1000)} s`)
}

/** What is said of a taken port, by the page and by a start alike. */
export const portTakenBy = (port: number, by: string | null) =>
  `Port ${port} is in use by ${by ?? 'something else on this machine'}. Choose another port, or Test the connection: a database may be there already.`

const portTaken = (err: string) => /port is already allocated|address already in use/i.test(err)
const lastLine = (text: string) => text.trim().split(/\r?\n/).pop() ?? ''

/**
 * Tries the database until it answers, or the wait runs out. It answers when the studio's own test goes through, or
 * when it is turned down for what is in it rather than for not being there: a new Postgres has no graph's tables yet.
 */
async function waitFor(settings: DockerDraft, run: DockerRun, say: (text: string) => void): Promise<number> {
  const started = Date.now()
  const limit = WAIT_MS[settings.type] ?? WAIT_DEFAULT_MS
  const connection: Connection = {
    id: `docker-${run.name}-${started}`,
    name: run.name,
    type: settings.type,
    host: 'localhost',
    port: run.port,
    ...(settings.user ? { user: settings.user } : {}),
    ...(settings.password ? { password: settings.password } : {}),
    ...(settings.database ? { database: settings.database } : {}),
    source: 'studio',
  }
  try {
    for (;;) {
      try {
        await check(connection)
        return Date.now() - started
      } catch (e) {
        if (e instanceof StatementError) return Date.now() - started
        if (Date.now() - started > limit) {
          throw new Error(`The database did not answer in ${Math.round(limit / 60_000)} minutes: ${e instanceof Error ? e.message : String(e)}`)
        }
        say(`Waiting for the database to answer (${Math.round((Date.now() - started) / 1000)} s)`)
        // A provider made before the database was up can hold a connection that never will be.
        await forget(connection.id)
        await new Promise(resolve => setTimeout(resolve, POLL_MS))
      }
    }
  } finally {
    await forget(connection.id)
  }
}

/** Stops the studio's container, keeping its data, or removes it, data and all. Never one the studio did not make. */
export async function stop(draft: DockerDraft, remove: boolean): Promise<Container> {
  const { run } = runOf(draft)
  const there = await container(run)
  if (there.kind === 'missing') return there
  if (!there.ours) throw new ConnectionError(`The studio did not make ${run.name}, so it leaves it alone.`)
  const ran = await docker(remove ? ['rm', '-f', run.name] : ['stop', run.name])
  if (ran.code !== 0) throw new Error(lastLine(ran.err))
  jobs.delete(run.name)
  return container(run)
}

type Bindings = Record<string, { HostIp?: string; HostPort?: string }[] | null> | null | undefined

/** The addresses a binding is reached on from localhost by: every address (`-p 5432:5432`), or a loopback one. */
const REACHED = new Set(['', '0.0.0.0', '::', '127.0.0.1', '::1'])

/**
 * The host ports a connection to localhost reaches through these bindings: TCP ones, on every address or a loopback one.
 * Not a UDP port, which no driver connects to, nor one bound to another address (`-p 192.168.1.10:5432:5432`), where
 * localhost's port is something else's.
 */
const hostPorts = (bindings: Bindings): number[] =>
  Object.entries(bindings ?? {})
    .filter(([inside]) => inside.endsWith('/tcp'))
    .flatMap(([, each]) => (each ?? []).filter(b => REACHED.has(b.HostIp ?? '')).map(b => Number(b.HostPort)))
    .filter(n => Number.isInteger(n) && n > 0)

/**
 * The ports on this machine a container publishes, as `docker inspect` gives them, running or stopped: those it was made
 * to publish, not one Docker picked for it (`-p 5432`, `-P`), which is another each time it starts.
 */
export function publishedPorts(inspected: unknown): number[] {
  const it = (Array.isArray(inspected) ? inspected[0] : inspected) as { HostConfig?: { PortBindings?: Bindings } } | undefined
  return hostPorts(it?.HostConfig?.PortBindings)
}

/** The ports on this machine a running container holds now, the ones Docker picked for it as well. */
const boundPorts = (inspected: unknown): number[] => {
  const it = (Array.isArray(inspected) ? inspected[0] : inspected) as { NetworkSettings?: { Ports?: Bindings } } | undefined
  return hostPorts(it?.NetworkSettings?.Ports)
}

/**
 * A container named by a link: there or not, running or not, its port the connection's where it publishes it; and its
 * whole id, by which it is started, so a container put in its place under the same name since it was inspected is not.
 * Missing where Docker found another by the name: one whose id begins with it, once no container is named so.
 */
async function linkedContainer(name: string, port: number): Promise<Container & { id?: string }> {
  const ran = await docker(['container', 'inspect', name])
  if (ran.code !== 0) return { kind: 'missing' }
  try {
    const inspected = JSON.parse(ran.out) as unknown
    const it = (Array.isArray(inspected) ? inspected[0] : inspected) as { Id?: unknown; Name?: unknown; State?: { Running?: boolean } } | undefined
    if (!it || it.Name !== `/${name}`) return { kind: 'missing' }
    return {
      kind: it.State?.Running ? 'running' : 'stopped',
      ours: false,
      port: publishedPorts(inspected).includes(port) ? port : null,
      ...(typeof it.Id === 'string' && /^[0-9a-f]{64}$/.test(it.Id) ? { id: it.Id } : {}),
    }
  } catch {
    return { kind: 'missing' }
  }
}

/** A connection's settings as its container is worked out from them. */
const draftFor = (connection: Connection): DockerDraft => ({
  type: connection.type,
  host: connection.host,
  port: connection.port ? String(connection.port) : '',
  user: connection.user ?? '',
  password: connection.password ?? '',
  database: connection.database ?? '',
})

/**
 * The port a connection reaches its database on, here: its own, else its kind's usual one, as its container publishes it.
 * Null where Docker could run none of it on this machine: on another host, where a container here that publishes the
 * same port is not its database, or of a kind with no image (Neptune), or a file (SQLite).
 */
const portOf = (connection: Connection): number | null => {
  const made = dockerCommand(draftFor(connection))
  return made.kind === 'command' ? made.run.port : null
}

/**
 * How a connection's Docker container stands (#193): the studio's own, where New in Docker made it, or the one the person
 * linked it to; and, for one with neither, a container that publishes its port now and serves its kind, to offer to
 * link. Never the environment's connection, which has no container of the studio's (#181), nor a SQLite file.
 */
export async function dockerOf(connection: Connection): Promise<DockerOfConnection> {
  const none: DockerOfConnection = { docker: { kind: 'ready' }, made: false, linked: null, container: null, servedBy: null }
  if (connection.source === 'environment' || connection.type === 'SQLITE') return none
  const here = await dockerHere()
  const made = connection.madeInDocker === true
  const linked = made ? null : (connection.dockerContainer ?? null)
  const port = portOf(connection)
  if (here.kind !== 'ready' || port === null) return { ...none, docker: here, made, linked }
  if (made) return { docker: here, made, linked: null, container: await container(runOf(draftFor(connection)).run), servedBy: null }
  if (linked !== null) {
    const { id: _, ...container } = await linkedContainer(linked, port)
    return { docker: here, made, linked, container, servedBy: null }
  }
  // On the connection's port exactly, of its kind: named with its image, so it can't be mistaken for another.
  const taken = await portHere(port, true)
  const servedBy = taken.kind === 'taken' && taken.container && sameKind(taken.runs, connection.type) ? { name: taken.container, image: taken.image ?? null } : null
  return { ...none, docker: here, servedBy }
}

/**
 * Starts the container a connection is linked to, one the person made: only `docker start`, never a run or a removal,
 * and only where it is there and still publishes the connection's port, so a link can't start any other container.
 */
export async function startLinked(connection: Connection): Promise<void> {
  const name = connection.madeInDocker === true || connection.source === 'environment' ? undefined : connection.dockerContainer
  if (!name) throw new ConnectionError('This connection is linked to no Docker container of its own.')
  const here = await dockerHere()
  if (here.kind !== 'ready') throw new ConnectionError(here.why)
  const port = portOf(connection)
  if (port === null) throw new ConnectionError('The studio starts a container only for a database on this machine.')
  const there = await linkedContainer(name, port)
  if (there.kind === 'missing') throw new ConnectionError(`The container ${name} is no longer here.`)
  if (there.port === null) throw new ConnectionError(`The container ${name} no longer publishes port ${port}, so the studio leaves it alone.`)
  if (there.kind === 'running') return
  if (there.id === undefined) throw new ConnectionError(`Docker gave no id for the container ${name}, so the studio leaves it alone.`)
  const ran = await docker(['start', there.id])
  if (ran.code !== 0) throw new Error(lastLine(ran.err))
}

/** The container to link a connection to (#193): the one that publishes its port now and serves its kind, or none. */
export async function linkable(connection: Connection): Promise<string | null> {
  if (connection.madeInDocker === true || connection.source === 'environment') return null
  return (await dockerOf({ ...connection, dockerContainer: undefined })).servedBy?.name ?? null
}
