import { findConnection } from '../../../../../server/connections'
import { makeGraph } from '../../../../../server/datasources'
import { failure, foreign } from '../../../../../server/http'

/** Makes the connection's graph in its database, as the person asked to: see makeGraph. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const refused = foreign(request)
  if (refused) return refused
  try {
    const { id } = await params
    return Response.json(await makeGraph(await findConnection(id)))
  } catch (e) {
    return failure(e)
  }
}
