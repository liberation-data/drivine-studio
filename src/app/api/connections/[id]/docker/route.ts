import { findConnection, linkContainer, toPublic } from '../../../../../server/connections'
import { dockerOf, linkable, startLinked } from '../../../../../server/docker'
import { NO_CONTAINERS, runsHosted } from '../../../../../server/hosted'
import { body, failure, foreign, refuse } from '../../../../../server/http'

export const dynamic = 'force-dynamic'

/**
 * How the connection's Docker container stands, for its editor to offer the fix that applies (#193): see dockerOf.
 * Never hosted (#267).
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const refused = foreign(request)
  if (refused) return refused
  if (runsHosted()) return refuse(404, NO_CONTAINERS)
  try {
    const { id } = await params
    return Response.json(await dockerOf(await findConnection(id)))
  } catch (e) {
    return failure(e)
  }
}

/**
 * `{ action }`: `start` starts the container the connection is linked to (startLinked); `link` links it to the container
 * that publishes its port now (linkable), found by the server, never named by the page, and only where it is the one
 * the page was shown (`shown`, its whole id); `unlink` forgets the link. Only
 * the studio's own pages, as for any Docker action: a call naming no origin is turned away. Never the environment's.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const refused = foreign(request)
  if (refused) return refused
  if (runsHosted()) return refuse(404, NO_CONTAINERS)
  if (request.headers.get('origin') === null) return refuse(403, 'The studio starts containers only for its own pages.')
  try {
    const { id } = await params
    if (id === 'environment') return refuse(400, 'The environment\'s connection has no container of the studio\'s.')
    const given = (await body(request)) as { action?: unknown; shown?: unknown } | undefined
    const action = given?.action
    const connection = await findConnection(id)
    if (action === 'start') {
      await startLinked(connection)
      return Response.json(await dockerOf(await findConnection(id)))
    }
    if (action === 'link') {
      const found = typeof given?.shown === 'string' ? await linkable(connection, given.shown) : null
      if (found === null) return refuse(400, 'The Docker container shown no longer serves this connection\'s port: look again, then link it.')
      return Response.json(toPublic(await linkContainer(id, found.link, connection, found.tool)))
    }
    if (action === 'unlink') return Response.json(toPublic(await linkContainer(id, null)))
    return refuse(400, 'Say whether to start, link or unlink the container.')
  } catch (e) {
    return failure(e)
  }
}
