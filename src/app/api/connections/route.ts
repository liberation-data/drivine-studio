import { addConnection, listConnections, toPublic, validate } from '../../../server/connections'
import { containerTool, startedWith } from '../../../server/docker'
import { NO_CONTAINERS, runsHosted } from '../../../server/hosted'
import { body, failure, foreign, refuse } from '../../../server/http'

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
    // Hosted, the studio runs no containers (#267), so makes no connection to one: New in Docker is the desktop app's.
    if (input.madeInDocker === true && runsHosted()) return refuse(404, NO_CONTAINERS)
    // One New in Docker made keeps the container tool that made its container: the one its start ran with, which the
    // tool chosen now need not be (the setting changed since, or what is found here), else the one chosen now.
    const tool = input.madeInDocker === true ? (startedWith(input) ?? (await containerTool())) : undefined
    return Response.json(toPublic(await addConnection(input, tool)), { status: 201 })
  } catch (e) {
    return failure(e)
  }
}
