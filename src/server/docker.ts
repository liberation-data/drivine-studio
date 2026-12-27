import { spawn } from 'node:child_process'
import { connect } from 'node:net'

import { DEFAULT_PORTS, dockerArgs, dockerCommand, foundName, sameKind, STUDIO_LABEL } from '../studio/docker'
import type { Container, DockerDraft, DockerHere, DockerOfConnection, DockerRun, DockerStatus, Found, Job, PortHere } from '../studio/docker'
import { DATABASE_TYPES } from '../studio/database'
import type { DatabaseType } from '../studio/database'
import { ConnectionError } from './connections'
import type { Connection } from './connections'
import { check, forget, StatementError } from './datasources'
import { readHomeFile, serially, writeHomeFile } from './home'
import { NO_CONTAINERS, runsHosted } from './hosted'
import { hostPorts, inspectedAll, linkEligible, serves, WHOLE_ID } from './containerLink'
import { chooseTool, CONTAINER_TOOLS, qualifiedImage, toolName } from './containerTool'
import type { ContainerSetting, ContainerTool, ToolHere } from './containerTool'
import type { ContainerLink, Inspected } from './containerLink'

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
 * Where Docker's and Podman's commands are, as well as the PATH given. The desktop app, opened from the Finder, is given
 * the system's PATH only, which has neither Docker Desktop's, Homebrew's nor Podman's installer's directory in it. On
 * Windows, Docker Desktop's and Podman's installers' directories, under Program Files.
 */
const placesOf = (platform: NodeJS.Platform, env: Record<string, string | undefined>): string[] => {
  if (platform === 'win32') {
    // ProgramW6432 is the 64-bit Program Files, where both installers put their commands, to a 32-bit Node as well.
    const programs = env.ProgramW6432 ?? env.ProgramFiles ?? env.PROGRAMFILES ?? 'C:\\Program Files'
    return [`${programs}\\Docker\\Docker\\resources\\bin`, `${programs}\\RedHat\\Podman`]
  }
  return ['/usr/local/bin', '/opt/homebrew/bin', '/Applications/Docker.app/Contents/Resources/bin', '/opt/podman/bin']
}

/**
 * The environment a container tool's command is run with: the one given, its path searched in Docker's and Podman's
 * places too (`placesOf`). Joined by the platform's own separator, `;` on Windows, and set under the name the
 * environment already has for its path: Windows' is `Path`, and a second `PATH` beside it would not be the one searched.
 * Where it has more than one spelling, the first by name, which is the one spawn keeps on Windows.
 */
export function toolEnvironment(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const windows = platform === 'win32'
  const key = (windows ? Object.keys(env).filter(k => k.toUpperCase() === 'PATH').sort()[0] : undefined) ?? (windows ? 'Path' : 'PATH')
  const joined = [env[key] ?? '', ...placesOf(platform, env)].filter(Boolean).join(windows ? ';' : ':')
  // As spawn takes it: what was given, which is the process's own but in a test.
  return { ...env, [key]: joined } as NodeJS.ProcessEnv
}

interface Ran {
  code: number
  out: string
  err: string
}

/** Runs Docker's command with these arguments: see run. */
export const docker = (args: readonly string[], line?: (text: string) => void): Promise<Ran> => runTool('docker', args, line)

/**
 * Runs a container tool's command, Docker's or Podman's, with these arguments, each line it prints given to `line` as it
 * comes. Never through a shell. Never hosted (#267): a host may give the studio a home of its own, where the tool's
 * images and containers would be the hosted session's, not the person's, so nothing is run, whoever asks. The routes
 * refuse first; this is what holds where one doesn't.
 */
export function runTool(tool: ContainerTool, args: readonly string[], line?: (text: string) => void): Promise<Ran> {
  if (runsHosted()) return Promise.resolve({ code: -1, out: '', err: NO_CONTAINERS })
  return new Promise(resolve => {
    let out = ''
    let err = ''
    let child
    try {
      child = spawn(tool, args, { env: toolEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] })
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

/** Whether a tool is installed, and its engine answering: Docker's daemon, or Podman's machine off Linux. */
export async function dockerHere(tool: ContainerTool = 'docker', platform: string = process.platform): Promise<DockerHere> {
  const ran = await runTool(tool, engineArgs(tool))
  if (ran.code === 0) return { kind: 'ready' }
  if (tool === 'podman') {
    if (ran.err === 'ENOENT') return { kind: 'absent', installed: false, why: 'Podman is not installed here. Install it (podman.io), and try again.' }
    // On Linux Podman runs with no machine: what it said is the reason.
    if (platform === 'linux') return { kind: 'absent', installed: true, why: `Podman is installed but did not answer: ${lastLine(ran.err) || 'no reason given'}` }
    return { kind: 'absent', installed: true, why: 'Podman is installed but its machine is not running. Start it (podman machine start), and try again.' }
  }
  if (ran.err === 'ENOENT') {
    const get = platform === 'linux' ? 'Install Docker Engine (docs.docker.com/engine/install) or Docker Desktop' : 'Install Docker Desktop (docker.com)'
    return { kind: 'absent', installed: false, why: `Docker is not installed here. ${get}, start it, and try again.` }
  }
  // This user may not use its socket: on Linux, not in the docker group. Up or not (socket activation answers either way), starting it would not help.
  if (platform === 'linux' && /permission denied/i.test(ran.err)) {
    return {
      kind: 'absent',
      installed: true,
      why: 'Docker is installed, but this user may not use it. Add yourself to the docker group (sudo usermod -aG docker $USER), log in again, and try again.',
    }
  }
  return { kind: 'absent', installed: true, why: `Docker is installed but its engine is not running. ${START_DOCKER[platform] ?? START_DOCKER.darwin}, and try again.` }
}

/**
 * How to start Docker's engine, said and never done (#193): the studio starts no system service, and asks no password.
 * Linux has Docker Engine as a system service more often than Docker Desktop, so both are said.
 */
const START_DOCKER: Record<string, string> = {
  // Colima and OrbStack serve Docker's command too: so the one used is said as well.
  darwin: 'Open Docker Desktop (or run open -a Docker), or start Colima or OrbStack if that is what you use',
  win32: 'Start Docker Desktop from the Start menu',
  linux: 'Start it: sudo systemctl start docker for Docker Engine, or systemctl --user start docker-desktop for Docker Desktop',
}

/** What asks a tool's engine to answer: Docker's server version, or Podman's host, which needs its machine off Linux. */
const engineArgs = (tool: ContainerTool): string[] =>
  tool === 'docker' ? ['version', '--format', '{{.Server.Version}}'] : ['info', '--format', '{{.Host.Arch}}']

/**
 * What a tool says of itself here (chooseTool): installed, its engine answering, Podman under Docker's name, and how many
 * of the studio's containers it keeps, by the studio's label.
 */
export async function toolHere(tool: ContainerTool): Promise<ToolHere> {
  const version = await runTool(tool, ['--version'])
  if (version.code !== 0 && version.err === 'ENOENT') return { installed: false, engine: false, podman: false, studio: 0 }
  const podman = tool === 'docker' && /podman/i.test(version.out)
  const engine = (await runTool(tool, engineArgs(tool))).code === 0
  const kept = engine ? await runTool(tool, ['ps', '-a', '-q', '--filter', `label=${STUDIO_LABEL}=1`]) : null
  const studio = kept?.code === 0 ? kept.out.split(/\r?\n/).filter(line => line.trim()).length : 0
  return { installed: true, engine, podman, studio }
}

/** The Containers setting the environment fixes, DRIVINE_STUDIO_CONTAINERS (docker or podman), or null. */
export const containerSettingOfEnvironment = (env: Record<string, string | undefined> = process.env): ContainerTool | null => {
  const given = env.DRIVINE_STUDIO_CONTAINERS?.trim().toLowerCase()
  return given === 'docker' || given === 'podman' ? given : null
}

/** The Containers setting as chosen in Settings, kept in the studio's home: see SETTINGS. */
const SETTINGS = 'settings.json'

/** The Containers setting: the environment's, else the one chosen in Settings, else the studio's choice. */
export async function containerSetting(): Promise<ContainerSetting> {
  const fixed = containerSettingOfEnvironment()
  if (fixed !== null) return fixed
  const kept = (await readSettings()).containers
  return kept === 'docker' || kept === 'podman' ? kept : 'auto'
}

/**
 * The settings file, or none where it is not there or can't be read as an object: a broken one is the studio's choice,
 * and the next setting chosen is written over it, so Settings can mend it and no Docker route fails for it.
 */
async function readSettings(): Promise<Record<string, unknown>> {
  try {
    const kept = await readHomeFile<unknown>(SETTINGS)
    return kept !== null && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, unknown>) : {}
  } catch (e) {
    if (e instanceof SyntaxError) return {}
    throw e
  }
}

/** Keeps the Containers setting chosen in Settings, and asks again which tool to use. */
export async function chooseContainerSetting(setting: ContainerSetting): Promise<void> {
  // One change to the studio's files at a time, as each is read, changed and written over.
  await serially(async () => writeHomeFile(SETTINGS, { ...(await readSettings()), containers: setting }))
  forgetChosenTool()
}

/**
 * The tool chosen a moment ago, asked again after a while, as a tool may be installed or started meanwhile. On
 * globalThis, as the jobs are: Next may give each route its own copy of this module, and the setting's route forgets it
 * for the Docker routes too.
 */
const chosenTool = globalThis as typeof globalThis & { __studioChosenTool?: { tool: ContainerTool; at: number } | null }
const CHOSEN_FOR_MS = 30_000

/** The tool the studio makes and finds containers with now (chooseTool), from the setting and what each says here. */
export async function containerTool(given?: ContainerSetting, platform: string = process.platform): Promise<ContainerTool> {
  const setting = given ?? (await containerSetting())
  if (setting !== 'auto') return setting
  const chosen = chosenTool.__studioChosenTool
  if (chosen && Date.now() - chosen.at < CHOSEN_FOR_MS) return chosen.tool
  const [docker, podman] = await Promise.all([toolHere('docker'), toolHere('podman')])
  const now = { tool: chooseTool({ docker, podman }, platform, setting), at: Date.now() }
  chosenTool.__studioChosenTool = now
  return now.tool
}

/** Forgets the tool chosen, so the next asks again: for tests, and once the setting changes. */
export const forgetChosenTool = (): void => {
  chosenTool.__studioChosenTool = null
}

/** The tool a connection's container was made or linked with: Docker for one made before the studio said which. */
export const toolOf = (connection: Pick<Connection, 'containerTool'>): ContainerTool => connection.containerTool ?? 'docker'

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

async function container(run: DockerRun, tool: ContainerTool = 'docker'): Promise<Container> {
  const ran = await runTool(tool, ['container', 'inspect', run.name])
  if (ran.code !== 0) return { kind: 'missing' }
  try {
    return containerOf(JSON.parse(ran.out), run)
  } catch {
    return { kind: 'missing' }
  }
}

// One start at a time for each container, kept across the dev server's reloads of this module.
const jobs: Map<string, Job> = ((globalThis as { __studioDockerJobs?: Map<string, Job> }).__studioDockerJobs ??= new Map())

/** A start's key among the jobs: by tool as well as name, as Docker and Podman each may have a container of one name. */
const jobOf = (tool: ContainerTool, name: string): string => `${tool} ${name}`

const active = (job: Job | undefined) => job !== undefined && job.state !== 'ready' && job.state !== 'failed'

/**
 * The start kept for a container, where it is for this port: one for another port is not this draft's, so the page
 * neither shows its progress as this one's nor fills the connection in when it answers (#198). One kept from before
 * starts said their port is taken as for any.
 */
const forPort = (job: Job | undefined, port: number): Job | null => (job !== undefined && (job.port === undefined || job.port === port) ? job : null)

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
  const there = await container(made.run, toolOf(connection))
  return there.kind === 'running' && there.ours && there.port === made.run.port
}

export async function status(draft: DockerDraft, tool: ContainerTool = 'docker'): Promise<DockerStatus> {
  const { run } = runOf(draft)
  const here = await dockerHere(tool)
  const there: Container = here.kind === 'ready' ? await container(run, tool) : { kind: 'missing' }
  // The container's own port is not taken from it: only something else on it is said.
  const own = there.kind === 'running' && there.port === run.port
  return { tool, docker: here, container: there, port: own ? { kind: 'free' } : await portHere(run.port, here.kind === 'ready' ? tool : null), job: forPort(jobs.get(jobOf(tool, run.name)), run.port) }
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

export async function portHere(port: number, tool: ContainerTool | null): Promise<PortHere> {
  if (!(await listening(port))) return { kind: 'free' }
  let by: string | null = null
  let runs: Found | null = null
  if (tool !== null) {
    // Said, not acted on: who holds the port, for a message. Every running container is read by its whole id, by Docker's
    // or Podman's inspect alike, and one is named where it holds this port here: one made to publish it, or one the tool
    // picked it for. Which container a connection may be linked to is linkEligible's, not this.
    const ran = await runTool(tool, ['ps', '--no-trunc', '--format', '{{.ID}}'])
    const ids = ran.code === 0 ? ran.out.split(/\r?\n/).map(id => id.trim()).filter(id => WHOLE_ID.test(id)) : []
    const all = ids.length === 0 ? null : await runTool(tool, ['container', 'inspect', ...ids])
    let records: unknown[] = []
    try {
      const parsed = all ? (JSON.parse(all.out) as unknown) : []
      records = Array.isArray(parsed) ? parsed : [parsed]
    } catch {
      records = []
    }
    for (const record of records) {
      const it = record as
        | { Name?: unknown; Config?: { Image?: unknown }; HostConfig?: { PortBindings?: Bindings }; NetworkSettings?: { Ports?: Bindings } }
        | null
      if (!it || typeof it.Name !== 'string' || it.Name.replace(/^\//, '') === '') continue
      if (!hostPorts(it.HostConfig?.PortBindings).includes(port) && !hostPorts(it.NetworkSettings?.Ports).includes(port)) continue
      by = `the container ${it.Name.replace(/^\//, '')}`
      // The image it was made from, by name: a tool may give an id once the name has moved to a newer image.
      const image = typeof it.Config?.Image === 'string' ? it.Config.Image.trim() : ''
      if (image) runs = kindOfImage(image)
      break
    }
  }
  return { kind: 'taken', by, runs: runs ?? (await greeted(port)) }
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
export async function start(draft: DockerDraft, tool: ContainerTool = 'docker'): Promise<Job> {
  const { run, fill } = runOf(draft)
  const current = jobs.get(jobOf(tool, run.name))
  if (active(current)) {
    // The studio's container of this kind, already being started for another port: one is made per kind, so this one
    // would get that one's database, on a port its connection doesn't reach (#198).
    if (current!.port !== undefined && current!.port !== run.port) {
      throw new ConnectionError(`${run.name} is being started for port ${current!.port}. Wait for it, then Set Port to ${current!.port}, or remove it to make one for ${run.port}.`)
    }
    return current!
  }
  const here = await dockerHere(tool)
  if (here.kind === 'absent') throw new ConnectionError(here.why)
  const there = await container(run, tool)
  if (there.kind !== 'missing' && !there.ours) {
    throw new ConnectionError(`A container named ${run.name} is here that the studio did not make. Remove it, or start it yourself.`)
  }
  if (there.kind !== 'missing' && there.port !== null && there.port !== run.port) {
    throw new ConnectionError(`${run.name} was made for port ${there.port}. Set Port to ${there.port}, or remove it to make one for ${run.port}.`)
  }
  // Something else on the port would only make Docker's start fail, after a download: said before anything is done.
  if (!(there.kind === 'running' && there.port === run.port)) {
    const port = await portHere(run.port, tool)
    if (port.kind === 'taken') {
      throw new ConnectionError(
        sameKind(port.runs, draft.type)
          ? `${foundName(port.runs!)} is already running on port ${run.port}${port.by ? `, in ${port.by}` : ''}. There's nothing to start: Test the connection to use it.`
          : portTakenBy(run.port, port.by),
      )
    }
  }
  const job: Job = { state: 'starting', detail: '', started: Date.now(), tool, port: run.port }
  jobs.set(jobOf(tool, run.name), job)
  void startIn(job, run, { ...draft, ...fill }, there, tool).catch((e: unknown) => {
    job.state = 'failed'
    job.error = e instanceof Error ? e.message : String(e)
  })
  return job
}

/**
 * The tool the start of a draft's container ran with, while its job is kept: the one New in Docker's connection keeps,
 * as the tool chosen now may be another than the one chosen for the start a moment ago (#193). Null where none is kept.
 */
export function startedWith(connection: ConnectionSettings): ContainerTool | null {
  const made = dockerCommand(draftFor(connection))
  if (made.kind !== 'command') return null
  // The latest start of either tool's container of that name, for the connection's port.
  const kept = CONTAINER_TOOLS.map(tool => forPort(jobs.get(jobOf(tool, made.run.name)), made.run.port)).filter((job): job is Job => job !== null)
  return kept.sort((a, b) => b.started - a.started)[0]?.tool ?? null
}

async function startIn(job: Job, given: DockerRun, settings: DockerDraft, there: Container, tool: ContainerTool) {
  const say = (text: string) => {
    job.detail = text
  }
  // Podman is given an image's whole name, as it asks which registry a short one is from.
  const run: DockerRun = { ...given, image: qualifiedImage(tool, given.image) }
  if (there.kind === 'missing') {
    if ((await runTool(tool, ['image', 'inspect', run.image])).code !== 0) {
      job.state = 'pulling'
      say(`Downloading ${run.image}`)
      const pulled = await runTool(tool, ['pull', run.image], say)
      if (pulled.code !== 0) throw new Error(`${toolName(tool)} could not download ${run.image}: ${lastLine(pulled.err) || 'no reason given'}`)
    }
    job.state = 'starting'
    say(`Starting ${run.name}`)
    const ran = await runTool(tool, dockerArgs(run))
    if (ran.code !== 0) throw new Error(portTaken(ran.err) ? portTakenBy(run.port, null) : lastLine(ran.err))
  } else if (there.kind === 'stopped') {
    job.state = 'starting'
    say(`Starting ${run.name} again`)
    const ran = await runTool(tool, ['start', run.name])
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
export async function stop(draft: DockerDraft, remove: boolean, tool: ContainerTool = 'docker'): Promise<Container> {
  const { run } = runOf(draft)
  const there = await container(run, tool)
  if (there.kind === 'missing') return there
  if (!there.ours) throw new ConnectionError(`The studio did not make ${run.name}, so it leaves it alone.`)
  const ran = await runTool(tool, remove ? ['rm', '-f', run.name] : ['stop', run.name])
  if (ran.code !== 0) throw new Error(lastLine(ran.err))
  jobs.delete(jobOf(tool, run.name))
  return container(run, tool)
}

type Bindings = Record<string, { HostIp?: string; HostPort?: string }[] | null> | null | undefined

/** The containers `container inspect` gives for these ids or names, as read (inspectedAll); none where it fails. */
async function inspectAll(refs: readonly string[], tool: ContainerTool): Promise<Inspected[]> {
  if (refs.length === 0) return []
  const ran = await runTool(tool, ['container', 'inspect', ...refs])
  // One that isn't there fails the whole call, with the others still given on its standard output.
  try {
    return inspectedAll(JSON.parse(ran.out) as unknown)
  } catch {
    return []
  }
}

/**
 * The container a connection is linked to, as one inspection of it by its whole id gives it, or null where it is gone. A
 * whole id is matched before any name, so no other container is found by it.
 */
async function linkedNow(link: ContainerLink, tool: ContainerTool): Promise<Inspected | null> {
  return (await inspectAll([link.id], tool)).find(it => it.id === link.id) ?? null
}

/**
 * The one running container to offer to link to a connection on `port` of kind `type` (linkEligible), from an inspection
 * of every running container by its whole id: none where none is, or where more than one is, as which is meant can't be told.
 */
async function eligible(port: number, type: DatabaseType, tool: ContainerTool): Promise<Inspected | null> {
  const ran = await runTool(tool, ['ps', '--no-trunc', '--format', '{{.ID}}'])
  const ids = ran.code === 0 ? ran.out.split(/\r?\n/).map(id => id.trim()).filter(id => WHOLE_ID.test(id)) : []
  const found = (await inspectAll(ids, tool)).filter(it => linkEligible(it, port, type, kindOfImage))
  return found.length === 1 ? (found[0] as Inspected) : null
}

/** A connection's settings, saved or about to be, as far as its container is worked out from them. */
type ConnectionSettings = Pick<Connection, 'type' | 'host' | 'port' | 'user' | 'password' | 'database'>

/** A connection's settings as its container is worked out from them. */
const draftFor = (connection: ConnectionSettings): DockerDraft => ({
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
 * linked it to, read by its whole id (serves); and, for one with neither, the container to offer to link (eligible). Never
 * the environment's connection, which has no container of the studio's (#181), nor a SQLite file.
 */
export async function dockerOf(connection: Connection): Promise<DockerOfConnection> {
  const none: DockerOfConnection = { tool: 'docker', docker: { kind: 'ready' }, made: false, linked: null, container: null, servedBy: null }
  if (connection.source === 'environment' || connection.type === 'SQLITE') return none
  const made = connection.madeInDocker === true
  const link = made ? null : (connection.dockerContainer ?? null)
  // A connection's own container is asked after with the tool it was made or linked with; one to link, with the one chosen.
  const tool = made || link !== null ? toolOf(connection) : await containerTool()
  const here = await dockerHere(tool)
  const port = portOf(connection)
  if (here.kind !== 'ready' || port === null) return { ...none, tool, docker: here, made, linked: link?.name ?? null }
  if (made) return { tool, docker: here, made, linked: null, container: await container(runOf(draftFor(connection)).run, tool), servedBy: null }
  if (link !== null) {
    const it = await linkedNow(link, tool)
    const state: Container = it === null
      ? { kind: 'missing' }
      : { kind: it.running ? 'running' : 'stopped', ours: false, port: serves(it, link, port) ? port : null }
    return { tool, docker: here, made, linked: link.name, container: state, servedBy: null }
  }
  // On the connection's port exactly, of its kind: named with its image, so it can't be mistaken for another.
  const offered = await eligible(port, connection.type, tool)
  return { ...none, tool, docker: here, servedBy: offered === null ? null : { name: offered.name, id: offered.id, image: offered.image } }
}

/**
 * Starts the container a connection is linked to, one the person made: only `start` by its whole id, with the tool it was
 * linked with, never a run or a removal, and only while it is the very container linked and publishes the connection's
 * port (serves).
 */
export async function startLinked(connection: Connection): Promise<void> {
  const link = connection.madeInDocker === true || connection.source === 'environment' ? undefined : connection.dockerContainer
  if (!link) throw new ConnectionError('This connection is linked to no container of its own.')
  const tool = toolOf(connection)
  const here = await dockerHere(tool)
  if (here.kind !== 'ready') throw new ConnectionError(here.why)
  const port = portOf(connection)
  if (port === null) throw new ConnectionError('The studio starts a container only for a database on this machine.')
  const it = await linkedNow(link, tool)
  if (it === null) throw new ConnectionError(`The container ${link.name} is no longer here.`)
  if (!serves(it, link, port)) throw new ConnectionError(`The container ${link.name} no longer publishes port ${port}, so the studio leaves it alone.`)
  if (it.running) return
  const ran = await runTool(tool, ['start', link.id])
  if (ran.code !== 0) throw new Error(lastLine(ran.err))
}

/**
 * The container to link a connection to (#193), by its name and whole id, and the tool that found it, which the link
 * keeps: the one eligible on its port, and only where it is the very one the person was shown (`shown`, its whole id),
 * not another found there since; else none.
 */
export async function linkable(connection: Connection, shown: string): Promise<{ link: ContainerLink; tool: ContainerTool } | null> {
  if (connection.madeInDocker === true || connection.source === 'environment' || connection.type === 'SQLITE') return null
  const port = portOf(connection)
  const tool = await containerTool()
  if (port === null || (await dockerHere(tool)).kind !== 'ready') return null
  const it = await eligible(port, connection.type, tool)
  return it === null || it.id !== shown ? null : { link: { name: it.name, id: it.id }, tool }
}
