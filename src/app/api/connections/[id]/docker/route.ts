import { findConnection, linkContainer, toPublic } from '../../../../../server/connections'
import { dockerOf, linkable, startLinked } from '../../../../../server/docker'
import { body, failure, foreign, refuse } from '../../../../../server/http'

export const dynamic = 'force-dynamic'

/** How the connection's Docker container stands, for its editor to offer the fix that applies (#193): see dockerOf. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const refused = foreign(request)
  if (refused) return refused
  try {
    const { id } = await params
    return Response.json(await dockerOf(await findConnection(id)))
  } catch (e) {
    return failure(e)
  }
}

/**
 * `{ action }`: `start` starts the container the connection is linked to (startLinked); `link` links it to the container
 * that publishes its port now (linkable), found by the server, never named by the page; `unlink` forgets the link. Only
 * the studio's own pages, as for any Docker action: a call naming no origin is turned away. Never the environment's.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const refused = foreign(request)
  if (refused) return refused
  if (request.headers.get('origin') === null) return refuse(403, 'The studio starts containers only for its own pages.')
  try {
    const { id } = await params
    if (id === 'environment') return refuse(400, 'The environment\'s connection has no container of the studio\'s.')
    const action = ((await body(request)) as { action?: unknown } | undefined)?.action
    const connection = await findConnection(id)
    if (action === 'start') {
      await startLinked(connection)
      return Response.json(await dockerOf(await findConnection(id)))
    }
    if (action === 'link') {
      const link = await linkable(connection)
      if (link === null) return refuse(400, 'No Docker container serves this connection\'s port now: start it, then link it.')
      return Response.json(toPublic(await linkContainer(id, link, connection)))
    }
    if (action === 'unlink') return Response.json(toPublic(await linkContainer(id, null)))
    return refuse(400, 'Say whether to start, link or unlink the container.')
  } catch (e) {
    return failure(e)
  }
}
