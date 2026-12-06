// Starts desk-server.cjs as a Desk host does, and checks the launch contract's side the studio keeps:
//
//   node scripts/check-desk-server.mjs <a built .next/standalone, or the packaged app's>
//
// - run with this Node, from its directory, with nothing secret in argv or env and the launch on fd 0;
// - ready, with GET / answering, within 30 seconds, listening on 127.0.0.1 alone;
// - hosted: /api needs the session the host's token gives;
// - attested (desk's README, "A hosted app's backend"): a challenged request's response carries exactly the answer,
//   and Cache-Control: no-store, whether it is the page, a 404, a static asset or /api's 401, and an unchallenged
//   one carries none; under the spec's test vector's secret, its challenge gets exactly its answer, and its challenge
//   with a wrong mac, the answer offered as a challenge, two challenge headers, the Host localhost:<port>,
//   127.0.0.1:<another port> or another site's, two Host lines or none, a foreign Origin on POST, PUT, PATCH or
//   DELETE (another site's, another port's, localhost:<port> or null), and two Origin lines on POST each go
//   unanswered, all but the first three refused with 403, while the studio's own Host, its own Origin on those four,
//   and a foreign one on GET, HEAD or OPTIONS are answered;
// - an unknown schema exits 2, before anything listens;
// - stdin's end, and SIGTERM, each stop it within the host's 4 seconds, and stdin's end before it is ready too;
// - the secret and the world's password are in none of its output.
import { spawn } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { request } from 'node:http'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { resolve } from 'node:path'

const { waitForServer } = createRequire(import.meta.url)('../server-start.cjs')

const dir = process.argv[2]
if (!dir) {
  console.error('usage: check-desk-server.mjs <standalone directory>')
  process.exit(2)
}
const standalone = resolve(dir)
let failed = false
const fail = message => {
  console.log(`::error::${message}`)
  failed = true
}

const freePort = () =>
  new Promise((done, refused) => {
    const probe = createServer().once('error', refused)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => done(port))
    })
  })

const SECRET = randomBytes(32).toString('base64url')
const PASSWORD = `world-${randomBytes(8).toString('hex')}`

function start(launch) {
  const child = spawn(process.execPath, ['desk-server.cjs'], {
    cwd: standalone,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
  })
  let output = ''
  child.stdout.on('data', d => (output += d))
  child.stderr.on('data', d => (output += d))
  const exited = new Promise(done => child.on('exit', (code, signal) => done({ code, signal })))
  child.stdin.write(`${typeof launch === 'string' ? launch : JSON.stringify(launch)}\n`)
  return { child, exited, output: () => output }
}

const launchFor = (port, secret = SECRET) => ({
  schema: 1,
  deskSession: { secret, workspace: 'drivine-studio', origin: `http://127.0.0.1:${port}` },
  listen: { host: '127.0.0.1', port },
  database: { type: 'NEO4J', host: 'bolt://127.0.0.1', port: 7687, user: 'neo4j', password: PASSWORD, label: 'Check' },
})

/** Up within 30 s, waited for as the desktop app waits for its own server, and then answering GET / with 200. */
async function ready(port, exited) {
  let gone = null
  exited.then(it => (gone = it))
  try {
    await waitForServer(`http://127.0.0.1:${port}/`, { stopped: () => gone && `exited ${gone.code ?? gone.signal}` })
  } catch {
    return false
  }
  return (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) })).ok
}

/** A challenge as the host sends one, under `secret` with a fresh nonce, and the answer it takes. */
function challenge(secret = SECRET) {
  const key = Buffer.from(secret, 'base64url')
  const nonce = randomBytes(16).toString('base64url')
  return {
    header: `${nonce}.${createHmac('sha256', key).update(`desk-challenge.v1.${nonce}`).digest('base64url')}`,
    answer: createHmac('sha256', key).update(`desk-attest.v1.${nonce}`).digest('base64url'),
  }
}

/**
 * Checks the attestation on a request to `path` challenged with `{ header, answer }` (a fresh challenge under SECRET
 * unless given), which must answer `status`; resolves to its body.
 */
async function attested(port, path, status, { header, answer } = challenge()) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { 'X-Desk-Challenge': header }, redirect: 'manual', signal: AbortSignal.timeout(10_000) })
  const body = await response.text()
  if (response.status !== status) fail(`${path} answered ${response.status} to a challenged request, not ${status}`)
  // fetch joins repeats with ', ': exactly one attestation is a value with no comma.
  const given = response.headers.get('x-desk-attestation')
  if (given !== answer) fail(`${path} (${response.status}) was attested ${given === null ? 'not at all' : `with ${given.includes(',') ? 'more than one answer' : 'the wrong answer'}`}`)
  const cache = response.headers.get('cache-control')
  if (cache !== 'no-store') fail(`${path} (${response.status}) was sent with Cache-Control ${cache}, not no-store`)
  return body
}

async function attestation(port) {
  const page = await attested(port, '/', 200)
  await attested(port, `/no-such-page-${randomBytes(4).toString('hex')}`, 404)
  const asset = page.match(/["'](\/_next\/static\/[^"'?#]+)/)?.[1]
  if (asset) await attested(port, asset, 200)
  else fail("GET / names no /_next/static asset to check the attestation on")
  await attested(port, '/api/connections', 401)
  const unchallenged = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(10_000) })
  if (unchallenged.headers.has('x-desk-attestation')) fail('an unchallenged request was attested')
  // A wrong challenge, and a request to another Host, are checked in vectorAttestation, each beside its control: a
  // wrong mac does not depend on which secret the studio holds, and a refusal of another Host doesn't either.
  if (!failed) console.log('every challenged response is attested')
}

/**
 * One request with its headers exactly as given, in order (a name given twice is sent twice), Host included: what
 * fetch can't send, Host included or left out. Resolves to its status, 'attested' where the response carries an X-Desk-Attestation, or 'no
 * answer'.
 */
const raw = (port, { method = 'GET', path = '/', host = `127.0.0.1:${port}`, headers = [], body } = {}) =>
  new Promise(done => {
    // A host of null sends none.
    const sent = [...(host === null ? [] : ['Host', host]), ...headers.flat(), ...(body === undefined ? [] : ['Content-Length', String(Buffer.byteLength(body))])]
    const req = request({ host: '127.0.0.1', port, method, path, headers: sent, setHost: false, agent: false, timeout: 10_000 }, res => {
      res.resume()
      done(res.headers['x-desk-attestation'] === undefined ? res.statusCode : 'attested')
    })
    req.on('error', () => done('no answer')).on('timeout', () => req.destroy())
    req.end(body)
  })

/** The spec's test vector (desk's README, "A hosted app's backend"): its secret, a challenge under it, and the answer. */
const VECTOR = {
  secret: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
  nonce: 'AAECAwQFBgcICQoLDA0ODw',
  challenge: 'AAECAwQFBgcICQoLDA0ODw.zQw3csr8rrxwtjPoKo_8-sc6u8YnQhMmfNBtE2saLyQ',
  answer: 'i9qQf_yXB0RtVttuXfjE1AiDBdYA39vQ2ZnLazHi2pM',
}

/**
 * The vector's challenge answered, and what goes unanswered, on a studio launched with the vector's secret. Each
 * refusal is checked beside its control, the same request the rules let through, answered: a 403 alone could be a
 * refusal of every Host, or of every POST, or a challenge the check got wrong.
 */
async function vectorAttestation(port) {
  await attested(port, '/', 200, { header: VECTOR.challenge, answer: VECTOR.answer })
  // Unanswered, and refused with a 403 where `refused`, else served.
  const unanswered = async (what, request, refused) => {
    const status = await raw(port, request)
    if (status === 'attested') fail(`${what} was attested; it must go unanswered`)
    else if (status !== (refused ? 403 : 200)) fail(`${what} was answered ${status}, not ${refused ? 'refused with 403' : 'served'}`)
  }
  // Answered, whatever its status: a refusal carries no answer.
  const answered = async (what, request) => {
    const status = await raw(port, request)
    if (status !== 'attested') fail(`${what} was ${status === 403 ? 'refused' : `answered ${status}`}, not attested`)
  }
  const challenged = (...more) => [['X-Desk-Challenge', challenge(VECTOR.secret).header], ...more]
  const wrongMac = `${VECTOR.challenge.slice(0, -1)}${VECTOR.challenge.endsWith('A') ? 'B' : 'A'}`
  await unanswered("the vector's challenge with a wrong mac", { headers: [['X-Desk-Challenge', wrongMac]] }, false)
  await unanswered('the answer offered as a challenge', { headers: [['X-Desk-Challenge', `${VECTOR.nonce}.${VECTOR.answer}`]] }, false)
  await unanswered('a request with two challenge headers', { headers: [['X-Desk-Challenge', VECTOR.challenge], ['X-Desk-Challenge', VECTOR.challenge]] }, false)
  await answered(`a request to Host 127.0.0.1:${port}`, { headers: challenged() })
  const otherPort = port === 65535 ? 1 : port + 1
  // Another site's Host is what a rebound page sends.
  for (const host of [`localhost:${port}`, `127.0.0.1:${otherPort}`, `attacker.example:${port}`]) {
    await unanswered(`a request to Host ${host}`, { host, headers: challenged() }, true)
  }
  // Node passes both of these to the layer as they are (desk-server.cjs sets requireHostHeader: false, and Node
  // keeps both Host lines, in headersDistinct), so the 403 is the layer's: were Node to refuse them itself it would
  // answer 400. Their control is the request to Host 127.0.0.1:<port> above.
  await unanswered("a request with two Host lines (both the studio's)", { headers: [['Host', `127.0.0.1:${port}`], ...challenged()] }, true)
  await unanswered('a request with no Host', { host: null, headers: challenged() }, true)
  const api = (method, origin) => ({ method, path: '/api/connections', headers: challenged(['Origin', origin], ['Content-Type', 'application/json']), body: '{}' })
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    // Another port of the studio's own address is foreign too: an origin is its scheme, host and port. localhost names
    // the studio's own socket but is no authority of its backend's, which serves 127.0.0.1:<port> alone; null is a
    // sandboxed frame's, or a file's.
    for (const origin of ['https://attacker.example', `http://127.0.0.1:${otherPort}`, `http://localhost:${port}`, 'null']) {
      await unanswered(`a ${method} from the foreign Origin ${origin}`, api(method, origin), true)
    }
    await answered(`a ${method} from the studio's own Origin`, api(method, `http://127.0.0.1:${port}`))
  }
  // Two Origin lines, both the studio's own, are no origin of its own; the control is the POST from its own above.
  const own = api('POST', `http://127.0.0.1:${port}`)
  await unanswered("a POST with two Origin lines (both the studio's own)", { ...own, headers: [...own.headers, ['Origin', `http://127.0.0.1:${port}`]] }, true)
  for (const method of ['GET', 'HEAD', 'OPTIONS']) {
    await answered(`${method === 'OPTIONS' ? 'an' : 'a'} ${method} from a foreign Origin`, { ...api(method, 'https://attacker.example'), body: undefined })
  }
  if (!failed) console.log("the spec's test vector is answered, and what must go unanswered is")
}

const within = (promise, ms) => Promise.race([promise, new Promise(done => setTimeout(() => done(null), ms))])

for (const stopBy of ['eof', 'SIGTERM']) {
  const port = await freePort()
  const run = start(launchFor(port))
  const began = Date.now()
  if (!(await ready(port, run.exited))) {
    fail(`not ready on 127.0.0.1:${port} within 30 s:\n${run.output()}`)
    run.child.kill('SIGKILL')
    continue
  }
  console.log(`ready in ${Date.now() - began} ms`)
  const api = await fetch(`http://127.0.0.1:${port}/api/connections`)
  if (api.status !== 401) fail(`/api answered ${api.status} without the host's session, not 401`)
  // A request that fails or hangs is a failure of the check, and the server is still stopped below.
  if (stopBy === 'eof') await attestation(port).catch(e => fail(`the attestation checks stopped: ${e.message}`))
  // Listening on 127.0.0.1 alone: nothing answers on another address of the machine's. On Linux all of 127/8 is
  // loopback, so 127.0.0.2 answers a server bound to every interface; ::1 one bound to every IPv6 one.
  for (const address of ['127.0.0.2', '[::1]']) {
    const other = await fetch(`http://${address}:${port}/`, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false)
    if (other) fail(`something answers on ${address}:${port}: the studio must listen on 127.0.0.1 alone`)
  }
  const stopped = Date.now()
  if (stopBy === 'eof') run.child.stdin.end()
  else run.child.kill('SIGTERM')
  const exit = await within(run.exited, 4000)
  if (!exit) {
    fail(`still running 4 s after ${stopBy}`)
    run.child.kill('SIGKILL')
  } else {
    console.log(`stopped on ${stopBy} in ${Date.now() - stopped} ms, exit ${exit.code ?? exit.signal}`)
    if (exit.code !== 0) fail(`exited ${exit.code ?? exit.signal} on ${stopBy}, not 0`)
  }
  for (const secret of [SECRET, PASSWORD]) if (run.output().includes(secret)) fail('a secret is in the output')
}

{
  const port = await freePort()
  const run = start(launchFor(port, VECTOR.secret))
  if (!(await ready(port, run.exited))) fail(`not ready on 127.0.0.1:${port} within 30 s, under the vector's secret:\n${run.output()}`)
  else await vectorAttestation(port).catch(e => fail(`the test vector's checks stopped: ${e.message}`))
  run.child.stdin.end()
  if (!(await within(run.exited, 4000))) run.child.kill('SIGKILL')
}

{
  const port = await freePort()
  const run = start({ ...launchFor(port), schema: 2 })
  const exit = await within(run.exited, 10_000)
  if (exit?.code !== 2) fail(`an unknown schema exited ${exit ? exit.code ?? exit.signal : 'not at all'}, not 2`)
  else console.log('an unknown schema exits 2')
  if (!exit) run.child.kill('SIGKILL')
  if (run.output().includes(SECRET)) fail('a secret is in the output')
}

{
  // A host gone right after the line: the lease has ended before the studio is ready, and it stops all the same.
  const port = await freePort()
  const run = start(launchFor(port))
  run.child.stdin.end()
  const exit = await within(run.exited, 10_000)
  if (exit?.code !== 0) fail(`stdin closed right after the launch exited ${exit ? exit.code ?? exit.signal : 'not at all'}, not 0`)
  else console.log('stdin closed right after the launch stops it')
  if (!exit) run.child.kill('SIGKILL')
}

if (failed) process.exit(1)
console.log('desk-server.cjs keeps the launch contract.')
