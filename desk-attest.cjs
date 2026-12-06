// desk-attest.cjs: what desk-server.cjs asks of each request before Next sees it, to prove to the Desk host that the
// response came from the backend it started (attestation v1, desk's README, "A hosted app's backend").
//
//   const attest = await require('./desk-attest.cjs').layer(launch)
//   attest(req, res).then(serve => (serve ? handle(req, res) : undefined))   // false: refused, and already answered
//
// Both are async, as desk's backend is: it is ESM, and its MACs are Web Crypto's. Per request, in the README's order:
// the Host must be the studio's own authority (127.0.0.1:<port>), else it is refused; an Origin that is not the
// studio's own is refused unless the method is GET, HEAD or OPTIONS; then, where the request carries exactly one
// challenge the host made with this launch's secret, the response is answered with X-Desk-Attestation and
// Cache-Control: no-store, set before Next writes anything and kept whatever Next sets after. A request without a
// good challenge is served as if it carried none, unanswered: the host cancels it.
//
// requestAllowed, answerChallenge, CHALLENGE_HEADER and ATTESTATION_HEADER mirror @liberation-data/desk/backend, the
// README's reference implementation, by name, signature and meaning. Desk's has shipped in no release yet (the studio
// is on desk 0.49.0, without ./backend). Once it ships, delete the four here and take desk's in layer:
//
//   const { requestAllowed, answerChallenge, CHALLENGE_HEADER, ATTESTATION_HEADER } = await import('@liberation-data/desk/backend')
//
// and keep layer, pin and refuse, which are the studio's. Nothing in desk-server.cjs changes: it awaits both already.
// But this file runs from .next/standalone, whose node_modules holds only what Next traced from the app, and desk is
// not among it: add './node_modules/@liberation-data/desk/package.json' and './node_modules/@liberation-data/desk/dist/backend/**'
// to next.config.ts's outputFileTracingIncludes, or the import fails in the packaged app (check-desk-server.mjs shows it).
//
// Plain CommonJS, with Node's crypto alone: it runs from .next/standalone as it is, uncompiled (package.json's build
// copies it there beside desk-server.cjs). Nothing here logs or answers with the secret.
'use strict'

const crypto = require('node:crypto')

/** The header the host sends on every request to the backend's origin. */
const CHALLENGE_HEADER = 'X-Desk-Challenge'
/** The header the backend answers with, on every response to a request whose challenge it verified. */
const ATTESTATION_HEADER = 'X-Desk-Attestation'

const CHALLENGE_LABEL = 'desk-challenge.v1.'
const ANSWER_LABEL = 'desk-attest.v1.'
const NONCE = /^[A-Za-z0-9_-]{22}$/
const MAC = /^[A-Za-z0-9_-]{43}$/
/** 32 bytes as unpadded base64url. */
const SECRET = /^[A-Za-z0-9_-]{43}$/
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

function checkSecret(secret) {
  if (typeof secret !== 'string' || !SECRET.test(secret)) {
    throw new TypeError('a Desk secret is 32 bytes as unpadded base64url (43 characters)')
  }
}

/** base64url(HMAC-SHA256(secret, text)), unpadded; the secret is the 32 bytes it encodes. */
const mac = (secret, text) => crypto.createHmac('sha256', Buffer.from(secret, 'base64url')).update(text).digest('base64url')

/** Equal text, compared in constant time. MACs are compared as text, never decoded. */
function same(a, b) {
  const x = Buffer.from(a, 'utf8')
  const y = Buffer.from(b, 'utf8')
  // Called through the module, not destructured, so a test can see that it is.
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

/**
 * The attestation to send for `challenge`, the value of the request's X-Desk-Challenge header (or every value of it,
 * as an array), or undefined when there is none to send: no header, two of them (a list, or Node's `a, b` join), or
 * one the host did not make with `secret`. Call it only once the request has passed requestAllowed, and set the
 * answer before anything writes the response. Rejects with a TypeError when `secret` is not 32 bytes of unpadded
 * base64url and the challenge is well formed.
 */
async function answerChallenge(secret, challenge) {
  const values = typeof challenge === 'string' ? [challenge] : (challenge ?? [])
  if (values.length !== 1 || typeof values[0] !== 'string') return undefined
  const [nonce, given, ...rest] = values[0].split('.')
  if (rest.length || nonce === undefined || given === undefined || !NONCE.test(nonce) || !MAC.test(given)) return undefined
  checkSecret(secret)
  if (!same(mac(secret, CHALLENGE_LABEL + nonce), given)) return undefined
  return mac(secret, ANSWER_LABEL + nonce)
}

/**
 * Whether a request may be served, by the README's first two checks: its Host is one of the backend's own
 * authorities, and its Origin, when it has one, is the backend's own unless the method is safe. `origin` is the
 * backend's registered origin (`http://127.0.0.1:<port>`); `localhost` adds `localhost:<port>`, for a backend that
 * serves that name too. A refused request gets no attestation.
 */
function requestAllowed(request, origin, { localhost = false } = {}) {
  const own = new URL(origin)
  const origins = [own.origin, ...(localhost ? [`${own.protocol}//localhost:${own.port}`] : [])]
  const authorities = origins.map(o => new URL(o).host)
  if (request.host === undefined || !authorities.includes(request.host.toLowerCase())) return false
  return request.origin === undefined || origins.includes(request.origin) || SAFE_METHODS.has(request.method?.toUpperCase() ?? '')
}

/** A header's values as sent, one per line of the request: Node joins some repeats, and drops others but the first. */
function distinct(req, name) {
  const values = req.headersDistinct?.[name]
  if (values !== undefined) return values
  const value = req.headers[name]
  return value === undefined ? [] : Array.isArray(value) ? value : [value]
}

/** The headers an attested response must carry as the layer set them: Next's own Cache-Control, say, never replaces them. */
const PINNED = new Set([ATTESTATION_HEADER.toLowerCase(), 'cache-control'])
const pinned = name => typeof name === 'string' && PINNED.has(name.toLowerCase())

/**
 * Sets the answer and Cache-Control: no-store on `res`, and keeps them there. Once a header is set, Node's writeHead
 * applies the headers it is given through the response's own setHeader, removeHeader and appendHeader, so guarding
 * those three on this response guards writeHead too: whatever Next sets, removes or writes for these two names, an
 * error page, a redirect, a 304 or a stream, the response goes out with what was set here.
 */
function pin(res, answer) {
  res.setHeader(ATTESTATION_HEADER, answer)
  res.setHeader('Cache-Control', 'no-store')
  const { setHeader, removeHeader, appendHeader } = res
  res.setHeader = function (name, value) {
    return pinned(name) ? this : setHeader.call(this, name, value)
  }
  res.removeHeader = function (name) {
    if (!pinned(name)) removeHeader.call(this, name)
  }
  if (typeof appendHeader === 'function') {
    res.appendHeader = function (name, value) {
      return pinned(name) ? this : appendHeader.call(this, name, value)
    }
  }
}

/** A refusal: answered with its status, and no attestation. */
function refuse(res) {
  res.statusCode = 403
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end('Refused.\n')
}

/**
 * The attestation layer for a launch (`{ schema: 1, deskSession: { secret, workspace, origin }, listen: { host,
 * port }, ... }`, as desk-launch.cjs reads it). Resolves to a function of a request and its response that resolves
 * false where it refused the request and answered it (403, ended), and true where Next is to serve it, with the
 * answer and Cache-Control: no-store already set on the response where the challenge was good. Async, so that it can
 * import desk's backend, which is ESM, once desk ships it.
 *
 * The studio serves 127.0.0.1:<port> alone (the launch's origin; desk-server.cjs binds 127.0.0.1), so a Host of
 * localhost:<port> is refused unless `localhost` is passed. Rejects with a TypeError, without saying the secret,
 * where the secret is not 32 bytes of unpadded base64url or the origin is not http://127.0.0.1:<the launch's port>.
 */
async function layer(launch, { localhost = false } = {}) {
  const session = launch?.deskSession
  const secret = session?.secret
  checkSecret(secret)
  const port = launch?.listen?.port
  const origin = `http://127.0.0.1:${port}`
  if (!Number.isInteger(port) || port <= 0 || port > 65535 || session.origin !== origin) {
    throw new TypeError(`the launch's origin must be http://127.0.0.1:<its listen port>`)
  }
  return async function attest(req, res) {
    const hosts = distinct(req, 'host')
    const origins = distinct(req, 'origin')
    const request = {
      method: req.method,
      // Two Host lines are no authority of the studio's; two Origin lines are no origin of its own.
      host: hosts.length === 1 ? hosts[0] : undefined,
      origin: origins.length === 0 ? undefined : origins.length === 1 ? origins[0] : origins.join(', '),
    }
    if (!requestAllowed(request, origin, { localhost })) {
      refuse(res)
      return false
    }
    const answer = await answerChallenge(secret, distinct(req, CHALLENGE_HEADER.toLowerCase()))
    if (answer !== undefined) pin(res, answer)
    return true
  }
}

module.exports = { CHALLENGE_HEADER, ATTESTATION_HEADER, answerChallenge, requestAllowed, layer }
