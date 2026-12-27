import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { checkToken, MAX_TOKEN_LENGTH, sessionCookie as deskSessionCookie, SpentNonces, TOKEN_LIFETIME_MS } from '@liberation-data/desk/backend'
import type { TokenRefusal } from '@liberation-data/desk/backend'
import { settings } from './launch'

/*
 * Hosted mode: the studio as one workspace of a Desk host, which starts it and signs the person in.
 * Off unless the host starts the studio with all three of DESK_SESSION_SECRET, DESK_WORKSPACE_ID and DESK_ORIGIN; the
 * studio run on its own never sets them, and is then exactly as it was.
 *
 * Once hosted, every /api route, and /_next/image, needs the session cookie, and every request's Host must be the
 * registered origin's, port included (see proxy.ts). The cookie is had for a one-time token the host gives the page
 * (see the /desk/session route), checked here against the secret the host started the studio with: nothing is asked of the host. The token's
 * checks are desk's own (@liberation-data/desk/backend's checkToken, the README's reference implementation).
 */

type Env = Record<string, string | undefined>

/** The host's settings, as it started the studio. */
export interface Hosted {
  /** The key both the host's tokens and the studio's cookies are signed with. Never logged, nor in an answer. */
  readonly secret: Buffer
  /** The workspace's id, which each token names. */
  readonly workspace: string
  /** The registered origin, as `http://127.0.0.1:54210`: each token names it, and so must each request. */
  readonly origin: string
  /** Its `host:port`, which each request's Host header must be. */
  readonly host: string
  /** Its port, which the studio must listen on. */
  readonly port: string
}

/** Why the host's settings can't be served on: hosted mode half set up is refused, never run as standalone. */
export class HostedMisconfigured extends Error {}

export const SECRET = 'DESK_SESSION_SECRET'
export const WORKSPACE = 'DESK_WORKSPACE_ID'
export const ORIGIN = 'DESK_ORIGIN'

/**
 * The host's settings, or undefined where the studio runs on its own. Throws HostedMisconfigured where only some are
 * set, or one is malformed, without saying what the secret is.
 */
export function hostedMode(env: Env = settings()): Hosted | undefined {
  const set = [SECRET, WORKSPACE, ORIGIN].filter(name => (env[name] ?? '') !== '')
  if (set.length === 0) return undefined
  if (set.length < 3) {
    throw new HostedMisconfigured(`Hosted mode needs ${SECRET}, ${WORKSPACE} and ${ORIGIN}; only ${set.join(', ')} ${set.length === 1 ? 'is' : 'are'} set.`)
  }
  const encoded = env[SECRET] as string
  const secret = BASE64URL.test(encoded) ? Buffer.from(encoded, 'base64url') : Buffer.alloc(0)
  // Exactly 32 (43 characters), as desk's backend and the launch (desk-launch.cjs) take no other, and no fewer.
  if (secret.length !== 32) {
    throw new HostedMisconfigured(`${SECRET} must be 32 bytes, base64url without padding.`)
  }
  let url: URL
  try {
    url = new URL(env[ORIGIN] as string)
  } catch {
    throw new HostedMisconfigured(`${ORIGIN} is not an origin.`)
  }
  // Loopback only, over http, and an origin alone: the host registers nothing else (Desk refuses any other).
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.port === '' || url.origin !== env[ORIGIN]) {
    throw new HostedMisconfigured(`${ORIGIN} must be http://127.0.0.1:<port>, not ${env[ORIGIN]}.`)
  }
  return { secret, workspace: env[WORKSPACE] as string, origin: url.origin, host: url.host, port: url.port }
}

/**
 * Whether a host runs the studio (hostedMode, from the launch or the environment). Half set up counts as hosted: the
 * gate refuses every request then anyway, and the studio must not reach out while it does. For what a hosted studio
 * never does, whoever asks: download (#265), or run a container (#267).
 */
export function runsHosted(env: Env = settings()): boolean {
  try {
    return hostedMode(env) !== undefined
  } catch {
    return true
  }
}

/** Why a container route turns a hosted studio's page away (#267), as open-file turns it away from a file. */
export const NO_CONTAINERS = 'A hosted studio runs no containers.'

/** base64url without padding, as the secret and both parts of a session are. */
const BASE64URL = /^[A-Za-z0-9_-]+$/

/** The longest token taken: anything longer is refused before any of it is read. Desk's. */
export const TOKEN_MAX = MAX_TOKEN_LENGTH

/** How far ahead a token's expiry may be: the host makes each valid for 60 seconds. Desk's. */
export const TOKEN_LIFE_MS = TOKEN_LIFETIME_MS

const mac = (secret: Buffer, text: string): Buffer => createHmac('sha256', secret).update(text).digest()

/** Whether a base64url MAC is the one expected, compared in constant time. */
const macMatches = (expected: Buffer, given: string): boolean => {
  if (!BASE64URL.test(given)) return false
  const bytes = Buffer.from(given, 'base64url')
  return bytes.length === expected.length && timingSafeEqual(bytes, expected)
}

/** What a request that brings a token says of itself: its Origin and Host headers. */
export interface Presented {
  readonly origin: string | null
  readonly host: string | null
}

/**
 * The nonces of tokens taken, each kept until its token expires, so that none is taken twice: desk's SpentNonces. In
 * memory: that is enough only because the host starts the studio with a new secret each time, so a token from before
 * a restart can't be taken after it either.
 */
export { SpentNonces as Nonces }

/** What the studio's log says for each of desk's refusals. */
const WHY: Record<Exclude<TokenRefusal, null>, string> = {
  'malformed': 'The token is not one the host gives.',
  'bad mac': 'The token is not signed by the host.',
  'wrong workspace': 'The token is for another workspace.',
  'wrong origin': 'The token is for another origin.',
  'expired': 'The token has expired.',
  'too far ahead': 'The token has expired.',
  'replayed': 'The token was used already.',
}

/**
 * Checks a one-time token from the host (`v1.<payload>.<mac>`) by desk's checkToken: undefined where it is good, or
 * why not. The request must also have come to the studio's own `host:port`, checked first, as desk spends the nonce
 * once its own checks hold. Why not never repeats the token, nor the secret.
 */
export async function tokenRefused(
  token: unknown, hosted: Hosted, presented: Presented, nonces: SpentNonces, now: number = Date.now(),
): Promise<string | undefined> {
  if (typeof token !== 'string') return WHY.malformed
  if (presented.host !== hosted.host) return 'The request came to another host.'
  const refusal = await checkToken(token, {
    secret: hosted.secret.toString('base64url'), workspace: hosted.workspace, origin: hosted.origin,
    requestOrigin: presented.origin ?? undefined, seen: nonces, now,
  })
  return refusal === null ? undefined : WHY[refusal]
}

/**
 * What every sign-in that fails is told, whatever the reason, by the /desk/session route and by the gate before it:
 * a page probing for tokens learns nothing of which part of one it got wrong. The reason (tokenRefused) stays on the
 * server.
 */
export const SIGN_IN_REFUSED = 'Sign-in refused.'

/** The studio's session cookie: its own name, as cookies on 127.0.0.1 reach every port's backend. */
export const SESSION_COOKIE = 'drivine-studio-session'

/**
 * A new session's cookie value: a random id and its MAC, so any route can check it without a store. A new secret,
 * at each start, ends every session from before.
 */
export function newSession(hosted: Hosted): string {
  const id = randomBytes(16).toString('base64url')
  return `${id}.${mac(hosted.secret, `session.${id}`).toString('base64url')}`
}

/** Whether a cookie value is a session of this studio's, as started. */
export function isSession(value: string | undefined, hosted: Hosted): boolean {
  if (value === undefined || value.length > 128) return false
  const [id, given, ...rest] = value.split('.')
  if (id === undefined || given === undefined || rest.length > 0 || !BASE64URL.test(id)) return false
  return macMatches(mac(hosted.secret, `session.${id}`), given)
}

/**
 * The Set-Cookie header for a session: HttpOnly, SameSite=Strict, the whole origin's. Gone when the browser closes.
 * Desk's own, as its README ("Signing in") has it: a host may remove a copy of the marker's cookie in any other shape.
 */
export const sessionCookie = (value: string): string => deskSessionCookie(SESSION_COOKIE, value)

/**
 * Every copy of the session cookie a Cookie header carries, in its order. Desk's README ("Signing in") has a request
 * taken if any copy is good, and a parser that keeps one value per name (Next's keeps the last) would refuse a good
 * session for a stale copy beside it.
 */
export const sessionCookies = (header: string | null): string[] =>
  (header ?? '').split(/;\s*/).flatMap(pair => {
    const at = pair.indexOf('=')
    return at > 0 && pair.slice(0, at).trim() === SESSION_COOKIE ? [pair.slice(at + 1).trim()] : []
  })

/**
 * Why the server can't be started hosted, or undefined where it can: the host must have it listen on 127.0.0.1 and
 * the registered origin's port. Next's standalone server binds $HOSTNAME (all interfaces where unset) and $PORT.
 */
export function listeningRefused(hosted: Hosted, env: Env = settings()): string | undefined {
  if (env.HOSTNAME !== '127.0.0.1') return `Hosted, the studio listens on 127.0.0.1 only: HOSTNAME is ${env.HOSTNAME ?? 'not set'}.`
  if (env.PORT !== hosted.port) return `Hosted, the studio listens on ${ORIGIN}'s port ${hosted.port}: PORT is ${env.PORT ?? 'not set'}.`
  return undefined
}

/** What the gate needs of a request. */
export interface Arriving {
  readonly path: string
  readonly host: string | null
  readonly origin: string | null
  /** The session cookie's value, or every copy of it the request carries (sessionCookies). */
  readonly cookie: string | readonly string[] | undefined
}

/** A request the gate refuses: its status and why. */
export interface Refusal {
  readonly status: number
  readonly error: string
}

/**
 * What the studio does with each request before any route sees it (proxy.ts): nothing, run on its own. Hosted, the
 * Host must be the registered origin's `host:port`, against DNS rebinding and other ports; an Origin, where one is
 * sent, must be the registered origin; and every /api route, and /_next/image, needs the session cookie, any copy of
 * it good. The page, and /desk/session, which gives the cookie, need none. Hosted mode half set up refuses everything.
 */
export function gate(request: Arriving, env: Env = settings()): Refusal | undefined {
  let hosted: Hosted | undefined
  try {
    hosted = hostedMode(env)
  } catch (e) {
    return { status: 500, error: e instanceof Error ? e.message : String(e) }
  }
  if (hosted === undefined) return undefined
  // A sign-in refused here is told what the route tells every other, so that its Host or Origin is no tell either.
  const signIn = request.path === '/desk/session'
  if (request.host !== hosted.host) return { status: 403, error: signIn ? SIGN_IN_REFUSED : `The studio answers to ${hosted.host} only.` }
  if (request.origin !== null && request.origin !== hosted.origin) return { status: 403, error: signIn ? SIGN_IN_REFUSED : 'The studio answers only its own pages.' }
  const api = underApi(request.path)
  const copies = typeof request.cookie === 'string' ? [request.cookie] : (request.cookie ?? [])
  if (api && !copies.some(copy => isSession(copy, hosted))) return { status: 401, error: 'Sign in through the host: this session is not one the studio gave.' }
  return undefined
}

/**
 * Whether a path may reach an /api route, however it is spelt, as /_next/image may, through what it fetches. Next
 * routes on the path it is given, and today never sends `/%61pi/…`, `/API/…` or `/x/../api/…` to an /api route without
 * first resolving it to `/api/…`, which the gate sees; but the gate doesn't rely on that. It decodes the path once, collapses repeated slashes, resolves `.` and `..`
 * and ignores case before it matches, and takes a path it can't read plainly, or that hides a slash or backslash in
 * an escape, as one: such paths name no page of the studio's, so they lose nothing by needing the cookie.
 */
export function underApi(path: string): boolean {
  if (/%(2f|5c)/i.test(path)) return true
  let decoded: string
  try {
    decoded = decodeURIComponent(path)
  } catch {
    return true
  }
  if (decoded.includes('%') || decoded.includes('\\')) return true
  const segments: string[] = []
  for (const segment of decoded.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') segments.pop()
    else segments.push(segment)
  }
  const [first, second] = segments.map(segment => segment.toLowerCase())
  // Next's image optimizer, which fetches the path it is given from the studio itself: the studio draws no next/image,
  // so nothing of its own needs it, and gated as /api it can never be a way round the cookie.
  return first === 'api' || (first === '_next' && second === 'image')
}
