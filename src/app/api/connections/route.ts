import { addConnection, listConnections, toPublic, validate } from '../../../server/connections'
import { containerTool } from '../../../server/docker'
import { body, failure, foreign } from '../../../server/http'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const refused = foreign(request)
  if (refused) return refused
  try {
    return Response.json((await listConnections()).map(toPublic))
  } catch (e) {
    return failure(e)
  }
}

export async function POST(request: Request) {
  const refused = foreign(request)
  if (refused) return refused
  try {
    const input = validate(await body(request))
    // One New in Docker made keeps the container tool that made its container, the one the studio chose for the start.
    return Response.json(toPublic(await addConnection(input, input.madeInDocker === true ? await containerTool() : undefined)), { status: 201 })
  } catch (e) {
    return failure(e)
  }
}
