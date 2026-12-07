// desk-launch.cjs: the launch a Desk host hands the studio on fd 0, read and checked. Apart from desk-server.cjs, so a
// test can drive it. The contract: one JSON object, UTF-8, ended by '\n', written right after the host starts the
// process; stdin then stays open as the lease (see desk-server.cjs).
'use strict'

/** The longest launch line taken: anything longer is refused before it is read whole. */
const LAUNCH_MAX = 64 * 1024

/** Why the launch can't be served on, and the exit code to say it with: 2, as the contract has for one not understood. */
class LaunchRefused extends Error {
  constructor(message) {
    super(message)
    this.exitCode = 2
  }
}

/** 32 bytes as unpadded base64url. */
const SECRET = /^[A-Za-z0-9_-]{43}$/

/**
 * Reads the launch's one line from `stream`, then leaves the stream flowing, so its end (the lease) is still heard.
 * Rejects with LaunchRefused where the stream ends first, the line is longer than LAUNCH_MAX, or it is not a launch.
 */
function readLaunch(stream, max = LAUNCH_MAX) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let length = 0
    const settle = () => {
      stream.off('data', onData)
      stream.off('end', onEnd)
      stream.off('error', onError)
      // What follows the line is not the studio's to read: let it drain, so the lease's end still arrives.
      stream.resume()
    }
    const onData = chunk => {
      const text = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      const newline = text.indexOf(0x0a)
      const taken = newline < 0 ? text : text.subarray(0, newline)
      length += taken.length
      if (length > max) {
        settle()
        return reject(new LaunchRefused(`The launch is longer than ${max} bytes.`))
      }
      chunks.push(taken)
      if (newline < 0) return
      settle()
      try {
        resolve(checkLaunch(JSON.parse(Buffer.concat(chunks).toString('utf8'))))
      } catch (e) {
        reject(e instanceof LaunchRefused ? e : new LaunchRefused('The launch is not JSON.'))
      }
    }
    const onEnd = () => {
      settle()
      reject(new LaunchRefused('The host closed stdin before it sent the launch.'))
    }
    const onError = e => {
      settle()
      reject(new LaunchRefused(`The launch could not be read: ${e.message}`))
    }
    stream.on('data', onData)
    stream.on('end', onEnd)
    stream.on('error', onError)
  })
}

const isObject = it => typeof it === 'object' && it !== null && !Array.isArray(it)
const isPort = it => Number.isInteger(it) && it > 0 && it < 65536

/**
 * The launch, checked: schema 1, a session for this workspace whose origin is where the studio is to listen, which is
 * 127.0.0.1 alone, and, where given, the studio's data directory and the world's database. Throws LaunchRefused, never
 * saying the secret or the database's password.
 */
function checkLaunch(launch) {
  if (!isObject(launch)) throw new LaunchRefused('The launch is not an object.')
  if (launch.schema !== 1) throw new LaunchRefused(`The launch's schema is ${JSON.stringify(launch.schema)}; this studio reads schema 1.`)
  const { deskSession, listen, dataDir, database } = launch
  if (!isObject(listen) || listen.host !== '127.0.0.1' || !isPort(listen.port)) {
    throw new LaunchRefused('The launch must say to listen on 127.0.0.1 and a port.')
  }
  if (!isObject(deskSession)) throw new LaunchRefused('The launch has no deskSession.')
  const { secret, workspace, origin } = deskSession
  // Exactly 32 bytes, as the host makes it (43 base64url characters): what the attestation layer takes, so a launch it
  // would refuse is refused here, exit 2, before anything starts.
  if (typeof secret !== 'string' || !SECRET.test(secret)) {
    throw new LaunchRefused("The launch's session secret must be 32 bytes, base64url without padding (43 characters).")
  }
  if (typeof workspace !== 'string' || workspace === '') throw new LaunchRefused("The launch's session names no workspace.")
  if (origin !== `http://127.0.0.1:${listen.port}`) {
    throw new LaunchRefused(`The launch's session origin must be http://127.0.0.1:${listen.port}, where the studio listens.`)
  }
  if (dataDir !== undefined && (typeof dataDir !== 'string' || dataDir === '')) throw new LaunchRefused("The launch's dataDir is not a path.")
  if (database !== undefined && database !== null) {
    // No host is a launch understood: SQLite has none, and a server's missing is said as the connection's problem.
    if (!isObject(database) || typeof database.type !== 'string') throw new LaunchRefused("The launch's database must give at least its type.")
    if (database.port !== undefined && !isPort(database.port)) throw new LaunchRefused("The launch's database port is not a port.")
    for (const key of ['uri', 'host', 'user', 'password', 'name', 'database', 'graph', 'label']) {
      if (database[key] !== undefined && typeof database[key] !== 'string') throw new LaunchRefused(`The launch's database ${key} is not text.`)
    }
    if (database.readOnly !== undefined && typeof database.readOnly !== 'boolean') throw new LaunchRefused("The launch's database readOnly is not true or false.")
  }
  return {
    schema: 1,
    deskSession: { secret, workspace, origin },
    listen: { host: listen.host, port: listen.port },
    ...(dataDir !== undefined ? { dataDir } : {}),
    ...(database ? { database: { ...database } } : {}),
  }
}

/**
 * Calls gone() when `stream`, the lease, ends or fails: also where it ended before this was called, as it can between
 * readLaunch resolving and its caller's next turn, when the host closes stdin right after the line.
 */
function onLeaseEnd(stream, gone) {
  if (stream.readableEnded || stream.destroyed) return gone()
  stream.on('end', gone)
  stream.on('error', gone)
}

module.exports = { LAUNCH_MAX, LaunchRefused, checkLaunch, onLeaseEnd, readLaunch }
