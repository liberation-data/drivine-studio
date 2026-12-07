/*
 * The launch: what a Desk host hands the studio when it starts it as a workspace, on the pipe desk-server.cjs reads
 * (see that file, and the README's "Hosted in a Desk app"). desk-server.cjs keeps it on the global below before Next
 * loads, so it is in this process's memory alone: never in the environment, which the studio's children would inherit.
 *
 * Hosted mode and the world's connection read their settings through `settings()`, in the names they have always read
 * from the environment, so started by desk-server.cjs or by hand with DESK_* and DATABASE_* set, they work alike.
 */

/** Where desk-server.cjs keeps the launch. A registered symbol, as Next's bundles each have their own module scope. */
export const LAUNCH = Symbol.for('drivine-studio.desk-launch')

/**
 * The world's database, in Drivine's own terms, as the host describes it. Read once, from the launch on stdin, and never
 * logged: the password, or a short-lived token in its place, is never in the environment or argv. Fields the studio
 * doesn't know are left alone, so a host may send more than this release reads.
 */
export interface LaunchDatabase {
  /** Drivine's database type, in any case: `neo4j` and `NEO4J` alike. */
  readonly type: string
  /**
   * Where it is, as one address in place of `host` and `port`: `bolt://world:7687`, `neo4j+s://…`, or
   * `postgres://world:5432/name`. Its scheme is the protocol Drivine connects with; `host` and `port`, where given too,
   * are taken over it. Its user and password, if any, are not read: give them as `user` and `password`.
   */
  readonly uri?: string
  /** None for SQLite. */
  readonly host?: string
  readonly port?: number
  readonly user?: string
  /** Or a token, as the store takes one in a password's place. */
  readonly password?: string
  /** Neo4j's database, Postgres's and Oracle's service, SQLite's file. */
  readonly name?: string
  /** The same as `name`, under the name a host may give it: `name` is taken where both are. */
  readonly database?: string
  /** The graph on Postgres, Oracle and SQLite. */
  readonly graph?: string
  /** What the connection is called in the studio: the world's name, say. */
  readonly label?: string
  /**
   * Whether the studio only reads it: true unless the host says false. Read-only, the connection is named so, the
   * studio never lets it write, and a statement that writes is refused before it is sent.
   */
  readonly readOnly?: boolean
}

/** What a Desk host hands the studio at launch (schema 1). */
export interface DeskLaunch {
  readonly schema: 1
  readonly deskSession: { readonly secret: string; readonly workspace: string; readonly origin: string }
  readonly listen: { readonly host: string; readonly port: number }
  readonly dataDir?: string
  readonly database?: LaunchDatabase
}

/** The launch, where desk-server.cjs started the studio. */
export const deskLaunch = (): DeskLaunch | undefined => (globalThis as { [LAUNCH]?: DeskLaunch })[LAUNCH]

type Env = Record<string, string | undefined>

/**
 * The settings hosted mode and the world's connection read: the launch's, in the environment's names, where
 * desk-server.cjs started the studio, and then nothing of the environment's DESK_* or DATABASE_*; else the environment.
 */
export function settings(env: Env = process.env, launch: DeskLaunch | undefined = deskLaunch()): Env {
  if (!launch) return env
  const { deskSession, listen, database } = launch
  const at = database ? where(database) : {}
  const name = database?.name ?? database?.database ?? at.name
  return {
    DESK_SESSION_SECRET: deskSession.secret,
    DESK_WORKSPACE_ID: deskSession.workspace,
    DESK_ORIGIN: deskSession.origin,
    HOSTNAME: listen.host,
    PORT: String(listen.port),
    ...(database
      ? {
          DATABASE_TYPE: database.type.toUpperCase(),
          ...(at.protocol !== undefined ? { DATABASE_PROTOCOL: at.protocol } : {}),
          ...((database.host ?? at.host) !== undefined ? { DATABASE_HOST: database.host ?? at.host } : {}),
          ...((database.port ?? at.port) !== undefined ? { DATABASE_PORT: String(database.port ?? at.port) } : {}),
          ...(database.user !== undefined ? { DATABASE_USER: database.user } : {}),
          ...(database.password !== undefined ? { DATABASE_PASSWORD: database.password } : {}),
          ...(name !== undefined ? { DATABASE_NAME: name } : {}),
          ...(database.graph !== undefined ? { DATABASE_DEFAULT_GRAPH_PATH: database.graph } : {}),
          ...(database.label !== undefined ? { DRIVINE_STUDIO_CONNECTION_NAME: database.label } : {}),
          ...(database.readOnly !== undefined ? { DATABASE_READ_ONLY: String(database.readOnly) } : {}),
        }
      : {}),
  }
}

/**
 * What a database's `uri` says of where it is: its scheme as Drivine's protocol, its host and port, and, for a SQL store,
 * the name in its path. Nothing where there is no `uri`, or it is not one: the connection then says what it lacks.
 */
function where(database: LaunchDatabase): { protocol?: string; host?: string; port?: number; name?: string } {
  if (database.uri === undefined) return {}
  let url: URL
  try {
    url = new URL(database.uri)
  } catch {
    return {}
  }
  // Percent-encoded as a uri may be, and taken as it is where that is not well formed.
  const decoded = (text: string) => {
    try {
      return decodeURIComponent(text)
    } catch {
      return text
    }
  }
  const type = database.type.toUpperCase()
  // SQLite's file is the whole path, from the root; a server's name is the path after its slash.
  const path = decoded(type === 'SQLITE' ? url.pathname : url.pathname.replace(/^\//, ''))
  // An IPv6 address is given in brackets to the drivers that write it into an address of their own (Bolt's,
  // Oracle's), and bare to Postgres's and FalkorDB's, which connect to the host as it is.
  const host = decoded(['POSTGRES', 'FALKORDB'].includes(type) ? url.hostname.replace(/^\[|\]$/g, '') : url.hostname)
  return {
    protocol: url.protocol.replace(/:$/, ''),
    ...(host ? { host } : {}),
    ...(url.port ? { port: Number(url.port) } : {}),
    ...(path ? { name: path } : {}),
  }
}
