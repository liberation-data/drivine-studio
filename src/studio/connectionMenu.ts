import type { LedColor } from '@liberation-data/desk/react'
import { DATABASE_NAMES } from './database'
import type { DatabaseType, StudioConnection } from './database'

/**
 * The connection in use: the one chosen while it is still there; otherwise the first, so a single connection needs no
 * choosing. The server lists the environment's first, so a studio started with one (as a Desk host starts it, on its
 * world's database) opens on it until the person chooses another.
 */
export const connectionInUse = (connections: readonly StudioConnection[] | null, chosen: string | null): StudioConnection | null =>
  connections?.find(c => c.id === chosen) ?? connections?.[0] ?? null

/** A connection as the menu bar's connection menu lists it. */
export interface ConnectionChoice {
  readonly connection: StudioConnection
  /** The database, and why it can't be chosen when it can't. */
  readonly detail: string
  readonly disabled: boolean
  readonly checked: boolean
}

/** A type's name, or the type as given where it is none the studio knows, as an environment may set. */
export const nameOf = (type: DatabaseType): string => DATABASE_NAMES[type] ?? type

/**
 * What a connection that doesn't answer is. A SQLite file is not a server, so it isn't "not running": its test fails
 * where there is no file at the path, no graph in it, or it is not SQLite's, which the lamp, knowing only up or down,
 * says at once. The environment's, with a problem, is set wrong, not down: its test fails for that whether it runs or not.
 */
export const down = (type: DatabaseType, problem?: string): string =>
  problem ? 'can’t be used as set' : type === 'SQLITE' ? 'can’t be read' : 'not running'

/**
 * A connection's lamp, as Connections and the menu bar's connection draw it: off while it is first tried, then green
 * or red. One with a problem is red at once: it can't be used as set, whether it answers or not.
 */
export const lampOf = (up: boolean | undefined, problem?: string): LedColor =>
  problem ? 'red' : up === undefined ? 'off' : up ? 'green' : 'red'

/** Why a connection can't be chosen now, as the connection menu says it, or undefined when it can. */
export const notNow = (up: boolean | undefined, type: DatabaseType, problem?: string): string | undefined =>
  problem ? down(type, problem) : up === undefined ? 'checking…' : up ? undefined : down(type)

/**
 * The connections the menu lists: those that are up, or still being tried, first, then those that are down, greyed
 * out with why, each group in the order kept. The one in use stays checked when it's down, and says so.
 */
export function connectionChoices(
  connections: readonly StudioConnection[],
  up: Readonly<Record<string, boolean>>,
  inUse: string | undefined,
): ConnectionChoice[] {
  const rank = (c: StudioConnection) => (up[c.id] === false || c.problem ? 1 : 0)
  return [...connections]
    .sort((a, b) => rank(a) - rank(b))
    .map(connection => {
      const why = notNow(up[connection.id], connection.type, connection.problem)
      return {
        connection,
        detail: why ? `${nameOf(connection.type)} · ${why}` : nameOf(connection.type),
        disabled: why !== undefined,
        checked: connection.id === inUse,
      }
    })
}
