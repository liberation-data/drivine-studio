/*
 * Whether a container serves a connection (#193), read from one inspection of it, by whichever container tool made it:
 * Docker's and Podman's `container inspect` agree on what is read here. The two questions are kept apart:
 *
 * - serves: may the studio start this container for this connection? Only the very container linked, by its whole id
 *   and its name, while it publishes the connection's port as a connection to localhost reaches it.
 * - linkEligible: may this container be offered to link? One running now, publishing exactly the connection's port so,
 *   of the connection's kind of database.
 *
 * Each is answered from the container's own record, never from a tool's looser views of it: a name that falls back to a
 * prefix of an id, a `publish=` filter that matches a container's own port, a port Docker picked for it that is another
 * once it starts again, a UDP port, or one bound to another address.
 */
import type { DatabaseType } from '../studio/database'

/** A container as one inspection gives it: enough to say whether it serves a connection, and nothing looser. */
export interface Inspected {
  /** Its whole id: 64 hex characters, never a prefix. */
  readonly id: string
  /** Its name, without the slash Docker puts before it. */
  readonly name: string
  readonly running: boolean
  /** The image it was made from, by name, as the tool gives it. */
  readonly image: string | null
  /** The ports on this machine it was made to publish, as a connection to localhost reaches them (publishedOf). */
  readonly published: readonly number[]
}

/** A connection's link to a container: by its name, as the person sees it, and by its whole id, as it is acted on. */
export interface ContainerLink {
  readonly name: string
  readonly id: string
}

/** A container's whole id, as Docker and Podman both give it. */
export const WHOLE_ID = /^[0-9a-f]{64}$/

type Bindings = Record<string, { HostIp?: string; HostPort?: string }[] | null> | null | undefined

/** The addresses a binding is reached on from localhost by: every address (`-p 5432:5432`), or a loopback one. */
const REACHED = new Set(['', '0.0.0.0', '::', '127.0.0.1', '::1'])

/**
 * The host ports a connection to localhost reaches through these bindings: TCP ones, on every address or a loopback one,
 * with a port given. Not a UDP port, which no driver connects to, nor one bound to another address, nor one with no port
 * given, which the tool picks when it starts.
 */
export const hostPorts = (bindings: Bindings): number[] =>
  Object.entries(bindings ?? {})
    .filter(([inside]) => inside.endsWith('/tcp'))
    .flatMap(([, each]) => (each ?? []).filter(b => REACHED.has(b.HostIp ?? '')).map(b => Number(b.HostPort)))
    .filter(n => Number.isInteger(n) && n > 0)

/**
 * One container as `container inspect` gives it, or null where it can't be read as one: no whole id, or no name. The
 * ports are those it was made to publish (HostConfig), the same running or stopped.
 */
export function inspectedOf(record: unknown): Inspected | null {
  const it = record as
    | { Id?: unknown; Name?: unknown; State?: { Running?: unknown }; Config?: { Image?: unknown }; HostConfig?: { PortBindings?: Bindings } }
    | null
    | undefined
  if (!it || typeof it !== 'object') return null
  if (typeof it.Id !== 'string' || !WHOLE_ID.test(it.Id)) return null
  if (typeof it.Name !== 'string' || it.Name.length < 2) return null
  const image = typeof it.Config?.Image === 'string' && it.Config.Image.trim() ? it.Config.Image.trim() : null
  return {
    id: it.Id,
    name: it.Name.startsWith('/') ? it.Name.slice(1) : it.Name,
    running: it.State?.Running === true,
    image,
    published: hostPorts(it.HostConfig?.PortBindings),
  }
}

/** Every container an inspection gives, as `container inspect` gives one or several: the ones that can be read. */
export const inspectedAll = (output: unknown): Inspected[] =>
  (Array.isArray(output) ? output : [output]).map(inspectedOf).filter((it): it is Inspected => it !== null)

/**
 * Whether the studio may start this container for a connection on `port`: the very one linked, by its whole id and its
 * name, publishing the port so that localhost reaches it. A container put in its place under the same name, one renamed,
 * or one that no longer publishes the port, is not.
 */
export const serves = (it: Inspected, link: ContainerLink, port: number): boolean =>
  it.id === link.id && it.name === link.name && it.published.includes(port)

/**
 * Whether a container may be offered to link to a connection on `port` of kind `type`: running now, publishing exactly
 * that port so that localhost reaches it, and made from an image of that kind of database (`kindOf`, by its name).
 */
export const linkEligible = (it: Inspected, port: number, type: DatabaseType, kindOf: (image: string) => DatabaseType | null): boolean =>
  it.running && it.published.includes(port) && it.image !== null && kindOf(it.image) === type
