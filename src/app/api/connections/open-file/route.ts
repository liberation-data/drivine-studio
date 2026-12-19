import { toPublic } from '../../../../server/connections'
import { hostedMode } from '../../../../server/hosted'
import { body, failure, foreign, refuse } from '../../../../server/http'
import { openFile } from '../../../../server/openFile'

export const dynamic = 'force-dynamic'

/**
 * POST /api/connections/open-file { path }: opens a SQLite file handed to the desktop app (#236), answering with the
 * connection it opened on and the file's graphs. Never hosted: a host's page has no file of the person's to hand over,
 * and no reason to look at the host's.
 */
export async function POST(request: Request) {
  const refused = foreign(request)
  if (refused) return refused
  if (hostedMode() !== undefined) return refuse(404, 'A hosted studio opens no file.')
  try {
    const { path } = ((await body(request)) ?? {}) as { path?: unknown }
    const { connection, ...opened } = await openFile(path)
    return Response.json({ connection: toPublic(connection), ...opened })
  } catch (e) {
    return failure(e)
  }
}
