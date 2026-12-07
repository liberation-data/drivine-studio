import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { gate, sessionCookies } from './server/hosted'

/**
 * Every request, before its route: hosted, the studio checks where it came from and, on /api and /_next/image, the
 * session cookie (see gate). Run on its own, the studio lets everything through unchanged.
 */
export function proxy(request: NextRequest): NextResponse {
  const refused = gate({
    path: request.nextUrl.pathname,
    host: request.headers.get('host'),
    origin: request.headers.get('origin'),
    cookie: sessionCookies(request.headers.get('cookie')),
  })
  return refused === undefined ? NextResponse.next() : NextResponse.json({ error: refused.error }, { status: refused.status })
}
