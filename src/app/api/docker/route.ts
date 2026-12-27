import { findConnection } from '../../../server/connections'
import { forget } from '../../../server/datasources'
import { containerTool, draftOf, freePort, start, status, stop, toolOf } from '../../../server/docker'
import type { ContainerTool } from '../../../server/containerTool'
import { NO_CONTAINERS, runsHosted } from '../../../server/hosted'
import { body, failure, foreign, refuse } from '../../../server/http'

export const dynamic = 'force-dynamic'

/**
 * The container tool to act with (#193): a saved connection's, the one its container was made with, else the one the
 * studio chooses now, which a new connection New in Docker makes then keeps.
 */
const toolFor = async (id: unknown): Promise<ContainerTool> =>
  typeof id === 'string' && id !== '' ? toolOf(await findConnection(id)) : containerTool()

/**
 * How the container tool and the container for a connection's type stand: `?type=POSTGRES&port=55432`, and `&id=` for a
 * saved one. Never hosted, as no route here is: a hosted studio runs no containers (#267), as a host may give it a home
 * of its own, where they would be the hosted session's and not the person's.
 */
export async function GET(request: Request) {
  const refused = foreign(request)
  if (refused) return refused
  if (runsHosted()) return refuse(404, NO_CONTAINERS)
  try {
    const query = new URL(request.url).searchParams
    // ?type=NEO4J&free: a port to start a new one on.
    if (query.has('free')) return Response.json({ port: await freePort(draftOf(Object.fromEntries(query)).type) })
    return Response.json(await status(draftOf(Object.fromEntries(query)), await toolFor(query.get('id'))))
  } catch (e) {
    return failure(e)
  }
}

/**
 * Starts, stops or removes the container for a connection's settings: `{ action, draft, id? }`. A saved connection's
 * id lets a start use the password the studio keeps, which the browser never has, but never the environment's
 * connection's, which is refused. Only the studio's own pages may ask:
 * a call that names no origin, as every page's does, is turned away here, though other routes take it.
 */
export async function POST(request: Request) {
  const refused = foreign(request)
  if (refused) return refused
  if (runsHosted()) return refuse(404, NO_CONTAINERS)
  if (request.headers.get('origin') === null) return refuse(403, 'The studio starts containers only for its own pages.')
  try {
    const given = (await body(request)) as { action?: unknown; draft?: unknown; id?: unknown } | undefined
    // The environment's connection is fixed, and its password stays on the server: no container is its, so none is
    // started, stopped or removed in its name, nor given its password (#181). Known by its id, which no stored
    // connection can have (see listConnections), so also where it is set so it can't be used and findConnection throws.
    if (given?.id === 'environment') {
      return refuse(400, 'The environment\'s connection has no container of the studio\'s: the studio starts, stops and removes none for it.')
    }
    const draft = draftOf(given?.draft)
    // A saved connection's provider was made against the container as it was: one removed and started again is a new,
    // empty database, whose graph New in Docker's connection needs made again (see ensureMadeInDocker).
    if (typeof given?.id === 'string' && ['start', 'stop', 'remove'].includes(given.action as string)) await forget(given.id)
    if (given?.action === 'start') {
      if (!draft.password && typeof given.id === 'string') {
        const kept = await findConnection(given.id)
        if (kept.password) draft.password = kept.password
      }
      return Response.json(await start(draft, await toolFor(given.id)))
    }
    if (given?.action === 'stop' || given?.action === 'remove') return Response.json(await stop(draft, given.action === 'remove', await toolFor(given?.id)))
    return refuse(400, 'Say whether to start, stop or remove the container.')
  } catch (e) {
    return failure(e)
  }
}
