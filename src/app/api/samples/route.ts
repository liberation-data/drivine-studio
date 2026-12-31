import { toPublic } from '../../../server/connections'
import { hostedMode } from '../../../server/hosted'
import { body, failure, foreign, refuse } from '../../../server/http'
import { makeSample, samples } from '../../../server/samples'

export const dynamic = 'force-dynamic'

/** Hosted, none: a sample is a SQLite file made in the studio's home, which hosted is the host's session's, not the person's. */
const HOSTED = 'A hosted studio makes no sample graph.'

/** GET /api/samples: the sample graphs there are (#76), each with its source, licence, size and saved queries. */
export async function GET(request: Request) {
  const refused = foreign(request)
  if (refused) return refused
  if (hostedMode() !== undefined) return refuse(404, HOSTED)
  try {
    return Response.json(samples())
  } catch (e) {
    return failure(e)
  }
}

/**
 * POST /api/samples { id }: New sample graph: a new SQLite file in the studio's home with the sample loaded, and a
 * connection to it that only reads. Answers with the connection and the saved query to open in Cypher. Only the
 * studio's own pages may ask, as a call that names no origin is turned away.
 */
export async function POST(request: Request) {
  const refused = foreign(request)
  if (refused) return refused
  if (hostedMode() !== undefined) return refuse(404, HOSTED)
  if (request.headers.get('origin') === null) return refuse(403, 'The studio makes sample graphs only for its own pages.')
  try {
    const { id } = ((await body(request)) ?? {}) as { id?: unknown }
    if (typeof id !== 'string' || id === '') return refuse(400, 'Say which sample graph to make.')
    const made = await makeSample(id)
    return Response.json({ connection: toPublic(made.connection), query: made.query })
  } catch (e) {
    return failure(e)
  }
}
