import { DATABASE_NAMES } from './database'
import type { DatabaseType } from './database'

/*
 * A database to try the studio on, run in Docker on this machine: the command for one of each kind Drivine reads, from
 * the images and settings Drivine's own tests start (DrivineTestContainers), so one started this way is known to work.
 */

/** What Drivine's test containers are made with, used where the form leaves a field empty. */
export const TEST_USER = 'drivine'
export const TEST_PASSWORD = 'drivine-test'

/** What the command is built from: the connection's fields, as they stand in the form. */
export interface DockerDraft {
  type: DatabaseType
  host: string
  port: string
  user: string
  password: string
  database: string
}

/** The connection's fields a container answers to. */
type Fill = Partial<Pick<DockerDraft, 'port' | 'user' | 'password' | 'database'>>

/** A container to run, as data: the command to copy is written from it, and the studio's server runs it as it is. */
export interface DockerRun {
  /** One per kind of database: drivine-postgres, drivine-neo4j. */
  readonly name: string
  readonly image: string
  /** The port on this machine, and the one inside the container it is passed to. */
  readonly port: number
  readonly inside: number
  readonly env: Readonly<Record<string, string>>
}

/** Every container the studio's commands make carries it, so the studio stops and removes only its own. */
export const STUDIO_LABEL = 'org.drivine.studio'

export type DockerCommand =
  | {
      kind: 'command'
      run: DockerRun
      command: string
      /** What to know before running it, or after. */
      note?: string
      /** The connection's fields the container answers to, for the ones the form leaves empty. */
      fill: Fill
    }
  | { kind: 'none'; why: string }

const LOCAL = new Set(['', 'localhost', '127.0.0.1', '::1', '[::1]'])

// SQLite is a file, and has no port.
export const DEFAULT_PORTS: Record<DatabaseType, string> = {
  NEO4J: '7687', MEMGRAPH: '7687', NEPTUNE: '8182', FALKORDB: '6379', POSTGRES: '5432', ORACLE: '1521', SQLITE: '',
}

/** As the shell reads it: plain words as they are, anything else between single quotes. */
export const shellWord = (value: string) => (/^[\w.@:/=+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`)

/** The arguments to `docker`, as the server passes them: an argument list, never a line for a shell to read. */
export const dockerArgs = (run: DockerRun): string[] => [
  'run', '-d', '--name', run.name, '--label', `${STUDIO_LABEL}=1`, '-p', `${run.port}:${run.inside}`,
  ...Object.entries(run.env).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
  run.image,
]

/**
 * An image's name as a container tool pulls it: as written for Docker, which reads a short name as Docker Hub's; for
 * Podman, whole, as Podman asks which registry a short name is from unless it is set up to know (`postgres:16` is
 * `docker.io/library/postgres:16`, `pgvector/pgvector:pg16` is `docker.io/pgvector/pgvector:pg16`). A name that already
 * names its registry (a first part with a dot or a port, or `localhost`) is left as it is.
 */
export function qualifiedImage(tool: 'docker' | 'podman', image: string): string {
  if (tool === 'docker') return image
  const [first, ...rest] = image.split('/')
  if (rest.length > 0 && (first?.includes('.') || first?.includes(':') || first === 'localhost')) return image
  return rest.length === 0 ? `docker.io/library/${image}` : `docker.io/${image}`
}

/** The same, as a person pastes it into a terminal, for the container tool the studio runs it with (#193). */
export const written = (run: DockerRun, tool: 'docker' | 'podman' = 'docker') =>
  [
    // A short first line: the code block's Copy button sits at its end.
    `${tool} run -d --name ${run.name}`,
    `--label ${STUDIO_LABEL}=1`,
    `-p ${run.port}:${run.inside}`,
    ...Object.entries(run.env).map(([key, value]) => `-e ${shellWord(`${key}=${value}`)}`),
    qualifiedImage(tool, run.image),
  ].join(' \\\n  ')

const command = (run: DockerRun, rest: { note?: string; fill: Fill }): DockerCommand => ({ kind: 'command', run, command: written(run), ...rest })

export function dockerCommand(draft: DockerDraft): DockerCommand {
  if (draft.type === 'NEPTUNE') return { kind: 'none', why: 'Neptune runs on AWS only: there is no image of it to run here.' }
  if (draft.type === 'SQLITE') return { kind: 'none', why: 'SQLite is a file, not a server: there is nothing to run in Docker.' }
  if (!LOCAL.has(draft.host.trim())) {
    return { kind: 'none', why: 'Docker runs a database on this machine. Set Host to localhost to run one here.' }
  }
  const port = draft.port.trim() || DEFAULT_PORTS[draft.type]
  const number = Number(port)
  if (!Number.isInteger(number) || number < 1 || number > 65535) return { kind: 'none', why: `${port} is not a port: give one from 1 to 65535.` }
  const at = (name: string, inside: number, env: Record<string, string>, image: string): DockerRun => ({ name, image, port: number, inside, env })
  const password = draft.password || TEST_PASSWORD
  const user = draft.user.trim() || TEST_USER
  switch (draft.type) {
    case 'NEO4J':
      return command(at('drivine-neo4j', 7687, { NEO4J_AUTH: `neo4j/${password}` }, 'neo4j:latest'), {
        // Neo4j's first user is always neo4j, and it refuses a password shorter than eight characters.
        note: `Its user is neo4j${password.length < 8 ? ', and Neo4j refuses a password shorter than 8 characters' : ''}.`,
        fill: { port, user: 'neo4j', password },
      })
    case 'MEMGRAPH':
      return command(at('drivine-memgraph', 7687, {}, 'memgraph/memgraph:latest'), {
        note: 'Memgraph starts with no users: leave User and Password empty.',
        fill: { port },
      })
    case 'FALKORDB':
      // The release Drivine's tests pass on; Docker Hub's latest can be an older line's backport.
      return command(at('drivine-falkordb', 6379, draft.password ? { REDIS_ARGS: `--requirepass ${draft.password}` } : {}, 'falkordb/falkordb:6.0.3'), {
        fill: { port },
      })
    case 'POSTGRES': {
      const database = draft.database.trim() || 'drivine'
      // pgvector's image: Postgres with the extension a vector search uses.
      return command(at('drivine-postgres', 5432, { POSTGRES_USER: user, POSTGRES_PASSWORD: password, POSTGRES_DB: database }, 'pgvector/pgvector:pg16'), {
        fill: { port, user, password, database },
      })
    }
    case 'ORACLE':
      // An ordinary user of the pluggable database: the administrators' tablespace can't hold a graph's JSON column.
      return command(at('drivine-oracle', 1521, { ORACLE_PASSWORD: password, APP_USER: user, APP_USER_PASSWORD: password }, 'gvenzl/oracle-free:23-faststart'), {
        note: 'The image is a few GB, and the database takes a minute or two to open the first time.',
        fill: { port, user, password, database: 'FREEPDB1' },
      })
  }
}

/**
 * What filling the form from the command would set: the container's settings for the fields still empty, and nothing
 * the form has. A password the studio already keeps (shown as Unchanged) is not empty, so the test password never
 * replaces it.
 */
export function fillFor(fill: Fill, draft: DockerDraft, passwordKept: boolean): Fill {
  return Object.fromEntries(
    Object.entries(fill).filter(([key, value]) => value && !draft[key as keyof Fill] && !(key === 'password' && passwordKept)),
  ) as Fill
}

/** The fields named as a person reads a list: "Port", "Port and User", "Port, User and Password". */
export const listed = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

/**
 * Whether Docker can be used here, and if not, what to do about it: `installed` where Docker is here but its engine isn't
 * running, which starting Docker fixes, and not where it isn't here at all.
 */
export type DockerHere = { kind: 'ready' } | { kind: 'absent'; why: string; installed: boolean }

/** The container a kind of database is run in: not made yet, or there, running or not, and whether the studio made it. */
export type Container =
  | { kind: 'missing' }
  | { kind: 'running' | 'stopped'; ours: boolean; port: number | null }

/** A start under way, or how the last one ended. */
export interface Job {
  state: 'pulling' | 'starting' | 'waiting' | 'ready' | 'failed'
  /** What Docker or the database said last: a layer downloading, the database not answering yet. */
  detail: string
  /** When it began, and on ready how long until the database answered. */
  started: number
  milliseconds?: number
  error?: string
  /** The container tool the start runs with, which New in Docker's connection then keeps (#193). */
  tool?: 'docker' | 'podman'
  /** The port on this machine the container is started for (#198). */
  port?: number
}

/** Whether something on this machine already listens on the port, and what, when Docker can say. */
/**
 * What a database on a port was found to be: a kind of database, or one that speaks Bolt, as Neo4j and Memgraph both do,
 * when nothing tells the two apart.
 */
export type Found = DatabaseType | 'BOLT'

export type PortHere =
  | { kind: 'free' }
  | {
      kind: 'taken'
      /** The container that publishes it, when Docker's does: "the container drivine-studio-pg". */
      by: string | null
      /** What answers there, when its greeting or its image says. */
      runs: Found | null
    }

/** Whether what was found on a port is the kind of database a connection is for. */
export const sameKind = (found: Found | null, type: DatabaseType): boolean =>
  found === type || (found === 'BOLT' && (type === 'NEO4J' || type === 'MEMGRAPH'))

/** What was found, as a person names it. */
export const foundName = (found: Found): string => (found === 'BOLT' ? 'a Bolt database (Neo4j or Memgraph)' : DATABASE_NAMES[found])

export interface DockerStatus {
  /** The container tool asked, Docker or Podman, which a start runs with and the command shown names. */
  tool: 'docker' | 'podman'
  docker: DockerHere
  container: Container
  /** The port, when the container is not the one on it. */
  port: PortHere
  job: Job | null
}

/**
 * A connection's Docker container, as its editor asks after it (#193): the studio's own, where New in Docker made it, or
 * one the person linked it to, or none; and whether a container serves its port now that it isn't linked to.
 */
export interface DockerOfConnection {
  /** The container tool its container is asked after with, Docker or Podman: see the server's containerTool. */
  readonly tool: 'docker' | 'podman'
  readonly docker: DockerHere
  /** Made by New in Docker: the studio's own container, worked out from the connection's settings. */
  readonly made: boolean
  /** The name of a container the person linked the connection to, one the studio didn't make. */
  readonly linked: string | null
  /**
   * Its container's state: the studio's own, or the linked one's, whose `port` is the connection's where it publishes it,
   * and null where it doesn't. Null with no container, or where Docker can't be asked.
   */
  readonly container: Container | null
  /**
   * A container that publishes the connection's port now, and serves its kind, that it isn't linked to: one to link, by
   * its name and the image it was made from, so it is not mistaken for another, and its whole id, which a link names so
   * that only the very container shown is linked.
   */
  readonly servedBy: { readonly name: string; readonly id: string; readonly image: string | null } | null
}

/**
 * The one thing to offer where a connection's database didn't answer (#193), from how its Docker container stands:
 * say how to start Docker, or to install it (never done here); start the container where it is stopped; make the studio's own where it is gone;
 * or nothing, where it is running, or the connection has no container. A linked container gone, or no longer publishing
 * the connection's port, is said, as the studio makes and starts only its own.
 */
export type DockerFix =
  | { kind: 'none' }
  | { kind: 'start-docker'; why: string }
  | { kind: 'install-docker'; why: string }
  | { kind: 'start-container'; name: string | null }
  | { kind: 'make-container' }
  | { kind: 'linked-gone'; name: string; why: string }

export function dockerFix(of: DockerOfConnection): DockerFix {
  if (!of.made && of.linked === null) return { kind: 'none' }
  if (of.docker.kind === 'absent') return of.docker.installed ? { kind: 'start-docker', why: of.docker.why } : { kind: 'install-docker', why: of.docker.why }
  const container = of.container
  if (container === null) return { kind: 'none' }
  if (of.made) {
    if (container.kind === 'missing') return { kind: 'make-container' }
    return container.kind === 'stopped' && container.ours ? { kind: 'start-container', name: null } : { kind: 'none' }
  }
  const name = of.linked as string
  if (container.kind === 'missing') return { kind: 'linked-gone', name, why: `The container ${name} this connection is linked to is no longer here.` }
  if (container.port === null) return { kind: 'linked-gone', name, why: `The container ${name} no longer publishes this connection's port.` }
  return container.kind === 'stopped' ? { kind: 'start-container', name } : { kind: 'none' }
}
