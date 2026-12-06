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

const BASE64URL = /^[A-Za-z0-9_-]+$/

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
  if (typeof secret !== 'string' || !BASE64URL.test(secret) || Buffer.from(secret, 'base64url').length < 32) {
    throw new LaunchRefused("The launch's session secret must be at least 32 bytes, base64url without padding.")
  }
  if (typeof workspace !== 'string' || workspace === '') throw new LaunchRefused("The launch's session names no workspace.")
  if (origin !== `http://127.0.0.1:${listen.port}`) {
    throw new LaunchRefused(`The launch's session origin must be http://127.0.0.1:${listen.port}, where the studio listens.`)
  }
  if (dataDir !== undefined && (typeof dataDir !== 'string' || dataDir === '')) throw new LaunchRefused("The launch's dataDir is not a path.")
  if (database !== undefined && database !== null) {
    if (!isObject(database) || typeof database.type !== 'string' || typeof database.host !== 'string') {
      throw new LaunchRefused("The launch's database must give at least its type and host.")
    }
    if (database.port !== undefined && !isPort(database.port)) throw new LaunchRefused("The launch's database port is not a port.")
    for (const key of ['user', 'password', 'name', 'graph', 'label']) {
      if (database[key] !== undefined && typeof database[key] !== 'string') throw new LaunchRefused(`The launch's database ${key} is not text.`)
    }
  }
  return {
    schema: 1,
    deskSession: { secret, workspace, origin },
    listen: { host: listen.host, port: listen.port },
    ...(dataDir !== undefined ? { dataDir } : {}),
    ...(database ? { database: { ...database } } : {}),
  }
}

module.exports = { LAUNCH_MAX, LaunchRefused, checkLaunch, readLaunch }
