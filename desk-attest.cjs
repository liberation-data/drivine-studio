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
// The four checks are desk's own, from @liberation-data/desk/backend, the README's reference implementation:
// requestAllowed, answerChallenge, CHALLENGE_HEADER and ATTESTATION_HEADER. Desk's backend is ESM, so it is imported
// once, by layer, and answerChallenge here awaits that import. What is the studio's own is the rest: reading a
// request's headers as Node gives them (distinct), keeping the answer on the response whatever Next does (pin),
// refusing (refuse), and checking the launch (layer).
//
// This file runs from .next/standalone, whose node_modules holds only what Next traced from the app; desk's backend
// is put there by next.config.ts's outputFileTracingIncludes, and check-desk-server.mjs shows the import works from a
// built app.
//
// Plain CommonJS: it runs from .next/standalone as it is, uncompiled (package.json's build copies it there beside
// desk-server.cjs). Nothing here logs or answers with the secret.
'use strict'

/** The header the host sends on every request to the backend's origin; desk's backend names it the same. */
const CHALLENGE_HEADER = 'X-Desk-Challenge'
/** The header the backend answers with, on every response to a request whose challenge it verified. */
const ATTESTATION_HEADER = 'X-Desk-Attestation'

/** 32 bytes as unpadded base64url: checked when the layer is made, so a bad launch fails before it serves. */
const SECRET = /^[A-Za-z0-9_-]{43}$/

function checkSecret(secret) {
  if (typeof secret !== 'string' || !SECRET.test(secret)) {
    throw new TypeError('a Desk secret is 32 bytes as unpadded base64url (43 characters)')
  }
}

let imported
/** Desk's backend, imported once. */
const backend = () => (imported ??= import('@liberation-data/desk/backend'))

/**
 * Desk's answerChallenge: the attestation to send for `challenge`, the value of the request's X-Desk-Challenge
 * header (or every value of it, as an array), or undefined when there is none to send. Rejects with a TypeError when
 * `secret` is not 32 bytes of unpadded base64url and the challenge is well formed.
 */
const answerChallenge = async (secret, challenge) => (await backend()).answerChallenge(secret, challenge)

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
 * answer and Cache-Control: no-store already set on the response where the challenge was good. Async, as it
 * imports desk's backend, which is ESM.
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
  const desk = await backend()
  if (desk.CHALLENGE_HEADER !== CHALLENGE_HEADER || desk.ATTESTATION_HEADER !== ATTESTATION_HEADER) {
    throw new Error("desk's backend names its headers otherwise than the studio does")
  }
  const { requestAllowed } = desk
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

module.exports = { CHALLENGE_HEADER, ATTESTATION_HEADER, answerChallenge, layer }
