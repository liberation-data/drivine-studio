import { createHmac, randomBytes } from 'node:crypto'
import { afterEach, beforeEach } from 'vitest'

/*
 * The Desk host, as the studio's tests play it: the settings it starts a hosted studio with and the one-time tokens
 * it signs. One copy for every hosted test, server and route alike, so that a change to what the host sends (a new
 * setting, a challenge it signs) is made here once.
 */

/** The origin the host registered for the studio. */
export const HOST_ORIGIN = 'http://127.0.0.1:54210'

/** Its `host:port`, the Host header each of the page's requests carries. */
export const HOST_HOST = '127.0.0.1:54210'

/** The workspace's id, which each token names. */
export const WORKSPACE = 'drivine-studio'

/** A new random secret, base64url, as the host makes one each time it starts the studio. */
export const newSecret = (): string => randomBytes(32).toString('base64url')

/** The settings the host starts a hosted studio with, under a new secret unless one is given. */
export function hostedEnv(secret: string = newSecret()): { DESK_SESSION_SECRET: string; DESK_WORKSPACE_ID: string; DESK_ORIGIN: string } {
  return { DESK_SESSION_SECRET: secret, DESK_WORKSPACE_ID: WORKSPACE, DESK_ORIGIN: HOST_ORIGIN }
}

/**
 * A one-time token as the host signs it, `v1.<payload>.<mac>`, expiring 30 s after `now` unless an `e` claim says
 * otherwise, with whatever claims or secret a test needs.
 */
export function hostToken(secret: string, claims: Record<string, unknown> = {}, now: number = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({
    w: WORKSPACE, o: HOST_ORIGIN, e: now + 30_000, n: randomBytes(16).toString('base64url'), ...claims,
  })).toString('base64url')
  const mac = createHmac('sha256', Buffer.from(secret, 'base64url')).update(`v1.${payload}`).digest('base64url')
  return `v1.${payload}.${mac}`
}

/**
 * Starts each test of the file hosted, under a new secret, and puts the environment back after it. Returns the
 * current test's settings.
 */
export function hostedEachTest(): () => ReturnType<typeof hostedEnv> {
  const saved = { ...process.env }
  let current = hostedEnv()
  beforeEach(() => {
    current = hostedEnv()
    Object.assign(process.env, current)
  })
  afterEach(() => {
    process.env = { ...saved }
  })
  return () => current
}
