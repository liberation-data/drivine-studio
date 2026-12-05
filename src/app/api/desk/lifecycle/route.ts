import { suspend } from '../../../../server/datasources'
import { hostedMode } from '../../../../server/hosted'
import { body, foreign, refuse } from '../../../../server/http'

const STATES = ['visible', 'hidden', 'suspended', 'discarded']

/**
 * POST /api/desk/lifecycle { to, untilWritten? }: the host's lifecycle, as the page hears it from the shell, and what
 * the page answers it with (`desk.lifecycle.done`). Suspended, the studio lets go of its databases (see suspend) and
 * says whether the host may stop it; where it may not, as a write is under way, the page asks again `untilWritten`,
 * which answers once the write has ended. The other states need nothing of the server. Hosted only.
 */
export async function POST(request: Request) {
  const refused = foreign(request)
  if (refused) return refused
  if (hostedMode() === undefined) return refuse(404, 'The studio is not hosted.')
  const asked = (await body(request)) as Record<string, unknown> | undefined
  const to = asked?.to
  if (typeof to !== 'string' || !STATES.includes(to)) return refuse(400, `Say which state: ${STATES.join(', ')}.`)
  if (to !== 'suspended') return Response.json({ to })
  return Response.json({ to, ...(await suspend({ untilWritten: asked?.untilWritten === true })) })
}
