// desk-attest.cjs: what desk-server.cjs asks of each request before Next sees it, to prove to the Desk host that the
// response came from the backend it started (attestation v1, desk's README, "A hosted app's backend").
//
// layer(launch) gives (or resolves to, once whatever it needs is loaded) a function of (req, res) that answers (or
// resolves to) false where it refused the request and answered it, and true where Next is to serve it, having set what
// every response must carry before anything else writes it. desk-server.cjs takes either, sync or async: desk's own
// backend is async (ESM, Web Crypto's MACs), node:crypto's are not.
//
// Not built yet: this passes every request through. It is replaced by the attestation layer (Host, Origin, the
// challenge and its answer), which is what lets a host take the studio's responses as its own.
'use strict'

async function layer(_launch) {
  return async (_req, _res) => true
}

module.exports = { layer }
