import { hostedMode, newSession, Nonces, sessionCookie, SIGN_IN_REFUSED, tokenRefused } from '../../../server/hosted'
import { body, refuse } from '../../../server/http'

/*
 * POST /desk/session { token }: the host's one-time token, which the page had from `deskHost.token()`, for the studio's
 * session cookie. Hosted only: run on its own, the studio has no such route. Outside /api, so it needs no cookie, but
 * the proxy has checked its Host and Origin all the same.
 */

// On globalThis, as Next may give each route its own copy of a module.
const shared = globalThis as typeof globalThis & { drivineStudioNonces?: Nonces }
const nonces = (shared.drivineStudioNonces ??= new Nonces())

export async function POST(request: Request): Promise<Response> {
  const hosted = hostedMode()
  if (hosted === undefined) return refuse(404, 'The studio is not hosted.')
  const given = await body(request)
  const token = typeof given === 'object' && given !== null ? (given as { token?: unknown }).token : undefined
  const refused = await tokenRefused(token, hosted, { origin: request.headers.get('origin'), host: request.headers.get('host') }, nonces)
  if (refused !== undefined) return refuse(403, SIGN_IN_REFUSED)
  return new Response(null, { status: 204, headers: { 'set-cookie': sessionCookie(newSession(hosted)), 'cache-control': 'no-store' } })
}
