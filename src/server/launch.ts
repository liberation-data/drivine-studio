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

/** The world's database, in Drivine's own terms, as the host describes it. */
export interface LaunchDatabase {
  readonly type: string
  /** None for SQLite. */
  readonly host?: string
  readonly port?: number
  readonly user?: string
  readonly password?: string
  /** Neo4j's database, Postgres's and Oracle's service, SQLite's file. */
  readonly name?: string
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
  return {
    DESK_SESSION_SECRET: deskSession.secret,
    DESK_WORKSPACE_ID: deskSession.workspace,
    DESK_ORIGIN: deskSession.origin,
    HOSTNAME: listen.host,
    PORT: String(listen.port),
    ...(database
      ? {
          DATABASE_TYPE: database.type,
          ...(database.host !== undefined ? { DATABASE_HOST: database.host } : {}),
          ...(database.port !== undefined ? { DATABASE_PORT: String(database.port) } : {}),
          ...(database.user !== undefined ? { DATABASE_USER: database.user } : {}),
          ...(database.password !== undefined ? { DATABASE_PASSWORD: database.password } : {}),
          ...(database.name !== undefined ? { DATABASE_NAME: database.name } : {}),
          ...(database.graph !== undefined ? { DATABASE_DEFAULT_GRAPH_PATH: database.graph } : {}),
          ...(database.label !== undefined ? { DRIVINE_STUDIO_CONNECTION_NAME: database.label } : {}),
          ...(database.readOnly !== undefined ? { DATABASE_READ_ONLY: String(database.readOnly) } : {}),
        }
      : {}),
  }
}
