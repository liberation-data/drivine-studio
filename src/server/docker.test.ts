import { EventEmitter } from 'node:events'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { check } from './datasources'
import { containerOf, dockerHere, dockerOf, draftOf, firstFreeFrom, greeted, kindOfImage, linkable, portHere, publishedPorts, runsInOwnContainer, start, startLinked, stop } from './docker'

// What `docker` answers, by its arguments: the test sets it, and every call is recorded.
type Answer = { code: number; out?: string; err?: string; enoent?: boolean }
let answer: (args: string[]) => Answer
const calls: string[][] = []

vi.mock('node:child_process', () => ({
  spawn: (_command: string, args: string[]) => {
    calls.push(args)
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() })
    const given = answer(args)
    setTimeout(() => {
      if (given.enoent) {
        child.emit('error', Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' }))
        return
      }
      if (given.out) child.stdout.emit('data', Buffer.from(given.out))
      if (given.err) child.stderr.emit('data', Buffer.from(given.err))
      child.emit('close', given.code)
    }, 0)
    return child
  },
}))

// The database is not there to answer: what the start asks of `check` is what is tested.
vi.mock('./datasources', async original => ({
  ...(await original<typeof import('./datasources')>()),
  check: vi.fn(async () => ({ milliseconds: 1 })),
  forget: vi.fn(async () => undefined),
}))

/** A running container as `docker container inspect` gives it: its name, its image, and the ports it publishes here. */
const publishing = (name: string, image: string, ports: Record<string, string>) =>
  JSON.stringify([{ Name: `/${name}`, State: { Running: true }, Config: { Image: image, Labels: null }, HostConfig: { PortBindings: Object.fromEntries(Object.entries(ports).map(([inside, host]) => [inside, [{ HostPort: host }]])) } }])

const inspected = (running: boolean, labels: Record<string, string> | null, port: string) =>
  JSON.stringify([{ State: { Running: running }, Config: { Labels: labels }, HostConfig: { PortBindings: { '5432/tcp': [{ HostPort: port }] } } }])

// On a port nothing here listens on: the start looks before it runs anything.
const postgres = { type: 'POSTGRES' as const, host: 'localhost', port: '', user: 'studio', password: 'secret', database: 'studio' }

beforeAll(async () => {
  const server = createServer().listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  postgres.port = String((server.address() as AddressInfo).port)
  await new Promise(resolve => server.close(resolve))
})

/** Docker up, with these containers and images; anything else it is asked succeeds. */
const dockerWith = ({ container, image = true, run }: { container?: string; image?: boolean; run?: Answer }) => (args: string[]): Answer => {
  if (args[0] === 'version') return { code: 0, out: '27.0.0' }
  if (args[0] === 'container' && args[1] === 'inspect') return container ? { code: 0, out: container } : { code: 1, err: 'No such container' }
  if (args[0] === 'image' && args[1] === 'inspect') return { code: image ? 0 : 1 }
  if (args[0] === 'run' && run) return run
  return { code: 0 }
}

beforeEach(() => {
  calls.length = 0
  vi.mocked(check).mockClear()
  answer = dockerWith({})
})

describe('whether Docker is here', () => {
  it('says how to install it, or start it', async () => {
    answer = () => ({ code: -1, enoent: true })
    expect(await dockerHere()).toMatchObject({ kind: 'absent', installed: false, why: expect.stringMatching(/not installed/) })
    answer = () => ({ code: 1, err: 'Cannot connect to the Docker daemon' })
    expect(await dockerHere()).toMatchObject({ kind: 'absent', installed: true, why: expect.stringMatching(/not running/) })
  })
})

describe('a connection New in Docker made', () => {
  const made = { id: 'made', name: 'Postgres in Docker', type: 'POSTGRES' as const, host: 'localhost', port: 55432, user: 'postgres', password: 'p', database: 'postgres', madeInDocker: true, source: 'studio' as const }

  it('is to a database the studio runs only while its own container runs on its port', async () => {
    answer = dockerWith({ container: inspected(true, { 'org.drivine.studio': '1' }, '55432') })
    expect(await runsInOwnContainer(made)).toBe(true)
    // Its container never started, as on a port the person's own database holds: that database is theirs.
    for (const container of [undefined, inspected(false, { 'org.drivine.studio': '1' }, '55432'), inspected(true, null, '55432'), inspected(true, { 'org.drivine.studio': '1' }, '5432')]) {
      answer = dockerWith({ container })
      expect(await runsInOwnContainer(made)).toBe(false)
    }
    answer = () => ({ code: -1, enoent: true })
    expect(await runsInOwnContainer(made)).toBe(false)
    expect(await runsInOwnContainer({ ...made, host: 'db.example' })).toBe(false)
  })
})

describe('a container, as docker inspect gives it', () => {
  it('is running or stopped, the studio’s or not, on the port it was made for', () => {
    expect(containerOf(JSON.parse(inspected(true, { 'org.drivine.studio': '1' }, '55432')), { inside: 5432 })).toEqual({ kind: 'running', ours: true, port: 55432 })
    expect(containerOf(JSON.parse(inspected(false, null, '5432')), { inside: 5432 })).toEqual({ kind: 'stopped', ours: false, port: 5432 })
    expect(containerOf([], { inside: 5432 })).toEqual({ kind: 'missing' })
  })
})

describe('starting one', () => {
  it('downloads the image when it is not here, runs the container, and waits until the database answers', async () => {
    answer = dockerWith({ image: false })
    const job = await start(postgres)
    await vi.waitFor(() => expect(job.state).toBe('ready'))
    expect(calls).toContainEqual(['pull', 'pgvector/pgvector:pg16'])
    const run = calls.find(args => args[0] === 'run')
    expect(run).toEqual(expect.arrayContaining(['--name', 'drivine-postgres', '--label', 'org.drivine.studio=1', '-p', `${postgres.port}:5432`, 'POSTGRES_PASSWORD=secret']))
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ type: 'POSTGRES', host: 'localhost', port: Number(postgres.port), user: 'studio', password: 'secret', database: 'studio' }))
  })

  it('starts the studio’s stopped container again, as it is', async () => {
    answer = dockerWith({ container: inspected(false, { 'org.drivine.studio': '1' }, postgres.port) })
    const job = await start({ ...postgres, user: 'ada' })
    await vi.waitFor(() => expect(job.state).toBe('ready'))
    expect(calls).toContainEqual(['start', 'drivine-postgres'])
    expect(calls.some(args => args[0] === 'run')).toBe(false)
  })

  it('leaves alone a container it did not make, and one made for another port', async () => {
    answer = dockerWith({ container: inspected(true, null, postgres.port) })
    await expect(start(postgres)).rejects.toThrow(/did not make/)
    answer = dockerWith({ container: inspected(false, { 'org.drivine.studio': '1' }, '5432') })
    await expect(start(postgres)).rejects.toThrow(/made for port 5432/)
  })

  it('says when the port is taken', async () => {
    answer = dockerWith({ run: { code: 125, err: 'Bind for 0.0.0.0:55432 failed: port is already allocated' } })
    // Taken between the look and the start: Docker's own refusal says the same.
    const job = await start(postgres)
    await vi.waitFor(() => expect(job.state).toBe('failed'))
    expect(job.error).toMatch(`Port ${postgres.port} is in use by something else on this machine`)
  })

  it('takes no type it does not know', () => {
    expect(() => draftOf({ type: 'MYSQL' })).toThrow(/no database of type MYSQL/)
  })
})

describe('stopping and removing', () => {
  it('stops or removes only the studio’s own', async () => {
    answer = dockerWith({ container: inspected(true, { 'org.drivine.studio': '1' }, '55432') })
    await stop(postgres, false)
    expect(calls).toContainEqual(['stop', 'drivine-postgres'])
    await stop(postgres, true)
    expect(calls).toContainEqual(['rm', '-f', 'drivine-postgres'])
    calls.length = 0
    answer = dockerWith({ container: inspected(true, null, '55432') })
    await expect(stop(postgres, true)).rejects.toThrow(/did not make/)
    expect(calls.some(args => args[0] === 'rm')).toBe(false)
  })
})

describe('a port something else holds', () => {
  const held = async () => {
    const server = createServer().listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    return { server, port: (server.address() as AddressInfo).port }
  }

  it('is said to be taken, by the container that publishes it when there is one', async () => {
    const { server, port } = await held()
    try {
      // Its image says what it is: by name, as `docker ps` may give only an id.
      answer = args =>
        args[0] === 'ps' ? { code: 0, out: 'drivine-studio-pg\n' }
          : args[0] === 'container' ? { code: 0, out: publishing('drivine-studio-pg', 'pgvector/pgvector:pg16', { '5432/tcp': String(port) }) }
          : { code: 0 }
      expect(await portHere(port, true)).toEqual({ kind: 'taken', by: 'the container drivine-studio-pg', container: 'drivine-studio-pg', image: 'pgvector/pgvector:pg16', runs: 'POSTGRES' })
      // No container, and a port that answers no greeting: taken, by something unknown.
      answer = args => (args[0] === 'ps' ? { code: 0, out: '' } : { code: 0 })
      expect(await portHere(port, true)).toEqual({ kind: 'taken', by: null, container: null, image: null, runs: null })
    } finally {
      server.close()
    }
    expect(await portHere(port, true)).toEqual({ kind: 'free' })
  })

  it('is said to be held by a container that Docker gave the port to, as with `-p 5432` or `-P`, but offers none to link', async () => {
    const { server, port } = await held()
    try {
      // Asked for no port here, Docker picked one: only the running container's NetworkSettings say which, and it is
      // another once the container starts again, so the container is named as the holder but is not one to link.
      const ephemeral = JSON.stringify([{
        Name: '/their-pg', State: { Running: true }, Config: { Image: 'postgres:16', Labels: null },
        HostConfig: { PortBindings: { '5432/tcp': [{ HostIp: '', HostPort: '' }] } },
        NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: String(port) }, { HostIp: '::', HostPort: String(port) }] } },
      }])
      answer = args =>
        args[0] === 'ps' ? { code: 0, out: 'their-pg\n' }
          : args[0] === 'container' ? { code: 0, out: ephemeral }
          : { code: 0 }
      expect(await portHere(port, true)).toEqual({ kind: 'taken', by: 'the container their-pg', container: null, image: 'postgres:16', runs: 'POSTGRES' })
      expect(publishedPorts(JSON.parse(ephemeral))).toEqual([])
    } finally {
      server.close()
    }
  })

  it('stops a start before anything is downloaded', async () => {
    const { server, port } = await held()
    try {
      answer = dockerWith({ image: false })
      await expect(start({ ...postgres, port: String(port) })).rejects.toThrow(`Port ${port} is in use by something else on this machine`)
      expect(calls.some(args => args[0] === 'pull' || args[0] === 'run')).toBe(false)
    } finally {
      server.close()
    }
  })
})

describe('what a database on a port is', () => {
  it('is known by the image it was made from', () => {
    expect(kindOfImage('neo4j:5.26')).toBe('NEO4J')
    expect(kindOfImage('memgraph/memgraph:latest')).toBe('MEMGRAPH')
    expect(kindOfImage('falkordb/falkordb:6.0.3')).toBe('FALKORDB')
    expect(kindOfImage('pgvector/pgvector:pg16')).toBe('POSTGRES')
    expect(kindOfImage('gvenzl/oracle-free:23-faststart')).toBe('ORACLE')
    expect(kindOfImage('nginx')).toBeNull()
  })

  // A port that answers each greeting as one database would: the first bytes back are all that is read.
  const answering = async (respond: (hello: Buffer) => Buffer | null) => {
    const server = createServer(socket => socket.on('data', hello => {
      const back = respond(hello)
      if (back) socket.write(back)
      else socket.end()
    })).listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    return { server, port: (server.address() as AddressInfo).port }
  }

  it('is known by how it answers a greeting, with no password asked', async () => {
    const bolt = await answering(hello => (hello[0] === 0x60 ? Buffer.from([0, 0, 4, 5]) : null))
    const postgres = await answering(hello => (hello.length === 8 && hello[4] === 0x04 ? Buffer.from('N') : null))
    const redis = await answering(hello => (hello.toString() === 'PING\r\n' ? Buffer.from('-NOAUTH Authentication required.\r\n') : null))
    try {
      expect(await greeted(bolt.port)).toBe('BOLT')
      expect(await greeted(postgres.port)).toBe('POSTGRES')
      expect(await greeted(redis.port)).toBe('FALKORDB')
    } finally {
      for (const { server } of [bolt, postgres, redis]) server.close()
    }
  })
})

describe('a port for a new database', () => {
  it('is the usual one when it is free, else the next that nothing answers on', async () => {
    const server = createServer().listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    const held = (server.address() as AddressInfo).port
    try {
      expect(await firstFreeFrom(held)).toBeGreaterThan(held)
    } finally {
      server.close()
    }
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(await firstFreeFrom(held)).toBe(held)
  })
})

describe('a connection\'s container, the studio\'s own or one linked (#193)', () => {
  const made = { id: 'made', name: 'Postgres in Docker', type: 'POSTGRES' as const, host: 'localhost', port: 55432, user: 'postgres', password: 'p', database: 'postgres', madeInDocker: true, source: 'studio' as const }
  const linked = { id: 'linked', name: 'My Postgres', type: 'POSTGRES' as const, host: 'localhost', port: 55433, user: 'postgres', password: 'p', database: 'postgres', dockerContainer: 'my-pg', source: 'studio' as const }
  const ID = 'a'.repeat(64)
  const theirs = (running: boolean, port: string, it: { Id?: string; Name?: string } = {}) =>
    JSON.stringify([{ Id: ID, Name: '/my-pg', ...it, State: { Running: running }, Config: { Labels: null }, HostConfig: { PortBindings: { '5432/tcp': [{ HostPort: port }] } } }])

  it('reads the ports a container publishes, running or stopped', () => {
    expect(publishedPorts(JSON.parse(theirs(false, '55433')))).toEqual([55433])
    expect(publishedPorts([{ HostConfig: { PortBindings: { '5432/tcp': [{ HostPort: '1' }], '9/tcp': null } } }])).toEqual([1])
    expect(publishedPorts([])).toEqual([])
  })

  it('reads as published only a TCP port on this machine\'s loopback, or on every address, never a UDP one or one on another address', async () => {
    const bound = (key: string, HostIp: string) => [{ HostConfig: { PortBindings: { [key]: [{ HostIp, HostPort: '55433' }] } } }]
    for (const ip of ['', '0.0.0.0', '::', '127.0.0.1', '::1']) expect(publishedPorts(bound('5432/tcp', ip))).toEqual([55433])
    // A UDP port isn't the one a driver connects to, and one bound to the LAN's address isn't reached on localhost.
    expect(publishedPorts(bound('5432/udp', ''))).toEqual([])
    expect(publishedPorts(bound('5432/tcp', '192.168.1.10'))).toEqual([])
    answer = dockerWith({ container: JSON.stringify([{ Id: ID, Name: '/my-pg', State: { Running: false }, Config: { Labels: null }, HostConfig: { PortBindings: { '5432/udp': [{ HostIp: '', HostPort: '55433' }] } } }]) })
    await expect(startLinked(linked)).rejects.toThrow('The container my-pg no longer publishes port 55433, so the studio leaves it alone.')
    expect(calls.some(args => args[0] === 'start')).toBe(false)
  })

  it('offers none to link that publishes the port only on another address, where localhost reaches something else', async () => {
    const server = createServer().listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    const port = (server.address() as AddressInfo).port
    try {
      const lan = JSON.stringify([{
        Id: ID, Name: '/lan-pg', State: { Running: true }, Config: { Image: 'postgres:16', Labels: null },
        HostConfig: { PortBindings: { '5432/tcp': [{ HostIp: '192.168.1.10', HostPort: String(port) }] } },
        NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '192.168.1.10', HostPort: String(port) }] } },
      }])
      answer = args =>
        args[0] === 'version' ? { code: 0, out: '27.0.0' }
          : args[0] === 'ps' ? { code: 0, out: 'lan-pg\n' }
          : args[0] === 'container' ? { code: 0, out: lan }
          : { code: 0 }
      expect(await portHere(port, true)).toMatchObject({ kind: 'taken', by: null, container: null })
      expect(await linkable({ ...linked, dockerContainer: undefined, port })).toBeNull()
    } finally {
      server.close()
    }
  })

  it('says how the studio\'s own container stands, from the connection\'s settings', async () => {
    answer = dockerWith({ container: inspected(false, { 'org.drivine.studio': '1' }, '55432') })
    expect(await dockerOf(made)).toMatchObject({ made: true, linked: null, container: { kind: 'stopped', ours: true, port: 55432 } })
    answer = dockerWith({})
    expect(await dockerOf(made)).toMatchObject({ made: true, container: { kind: 'missing' } })
  })

  it('says how a linked one stands, and whether it still publishes the connection\'s port', async () => {
    answer = dockerWith({ container: theirs(false, '55433') })
    expect(await dockerOf(linked)).toMatchObject({ made: false, linked: 'my-pg', container: { kind: 'stopped', ours: false, port: 55433 } })
    expect(calls).toContainEqual(['container', 'inspect', 'my-pg'])
    answer = dockerWith({ container: theirs(true, '6000') })
    expect(await dockerOf(linked)).toMatchObject({ container: { kind: 'running', port: null } })
  })

  it('says Docker is down, and whether it is installed, before anything else', async () => {
    answer = () => ({ code: 1, err: 'Cannot connect to the Docker daemon' })
    expect(await dockerOf(linked)).toMatchObject({ docker: { kind: 'absent', installed: true }, linked: 'my-pg', container: null })
  })

  it('offers to link the container that publishes the connection\'s port and serves its kind, named with its image', async () => {
    const server = createServer().listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    const port = (server.address() as AddressInfo).port
    const plain = { ...linked, dockerContainer: undefined, port }
    try {
      answer = args =>
        args[0] === 'version' ? { code: 0, out: '27.0.0' }
          : args[0] === 'ps' ? { code: 0, out: 'my-pg\n' }
          : args[0] === 'container' ? { code: 0, out: publishing('my-pg', 'postgres:16', { '5432/tcp': String(port) }) }
          : { code: 0 }
      expect(await dockerOf(plain)).toMatchObject({ made: false, linked: null, servedBy: { name: 'my-pg', image: 'postgres:16' } })
      expect(await linkable(plain)).toBe('my-pg')
      // A container of another kind on the port is not offered.
      answer = args =>
        args[0] === 'version' ? { code: 0, out: '27.0.0' }
          : args[0] === 'ps' ? { code: 0, out: 'my-neo\n' }
          : args[0] === 'container' ? { code: 0, out: publishing('my-neo', 'neo4j:5', { '7687/tcp': String(port) }) }
          : { code: 0 }
      expect(await dockerOf(plain)).toMatchObject({ servedBy: null })
      expect(await linkable(plain)).toBeNull()
      // `docker ps --filter publish=` matches a container's own port too: one that publishes the port inside it on
      // another port here does not serve the connection, and is neither offered nor said to hold the port.
      answer = args =>
        args[0] === 'version' ? { code: 0, out: '27.0.0' }
          : args[0] === 'ps' ? { code: 0, out: 'other-pg\n' }
          : args[0] === 'container' ? { code: 0, out: publishing('other-pg', 'postgres:16', { [`${port}/tcp`]: '1' }) }
          : { code: 0 }
      expect(await dockerOf(plain)).toMatchObject({ servedBy: null })
      expect(await linkable(plain)).toBeNull()
      expect(await portHere(port, true)).toMatchObject({ kind: 'taken', by: null, container: null })
    } finally {
      server.close()
    }
  }, 30_000)

  it('asks nothing of the environment\'s connection, nor of a SQLite file', async () => {
    expect(await dockerOf({ ...linked, source: 'environment' })).toMatchObject({ made: false, linked: null, servedBy: null })
    expect(await dockerOf({ ...linked, type: 'SQLITE' })).toMatchObject({ made: false, linked: null })
    expect(calls).toEqual([])
  })

  it('starts a stopped linked container with docker start alone, and only one that publishes the connection\'s port', async () => {
    answer = dockerWith({ container: theirs(false, '55433') })
    await startLinked(linked)
    expect(calls).toContainEqual(['start', ID])
    expect(calls.some(args => args[0] === 'run' || args[0] === 'rm' || args[0] === 'stop')).toBe(false)
    calls.length = 0
    answer = dockerWith({ container: theirs(false, '6000') })
    await expect(startLinked(linked)).rejects.toThrow('The container my-pg no longer publishes port 55433, so the studio leaves it alone.')
    answer = dockerWith({})
    await expect(startLinked(linked)).rejects.toThrow('The container my-pg is no longer here.')
    expect(calls.some(args => args[0] === 'start')).toBe(false)
  })

  it('starts the very container it inspected, by its id, so one put in its place under the same name is not started', async () => {
    const other = 'b'.repeat(64)
    answer = dockerWith({ container: theirs(false, '55433', { Id: other }) })
    await startLinked(linked)
    expect(calls).toContainEqual(['start', other])
    expect(calls).not.toContainEqual(['start', 'my-pg'])
  })

  it('starts nothing that Docker found by the link\'s name but is not named so, as a container whose id begins with it', async () => {
    // `docker container inspect my-pg` falls back to a container whose id begins with the name once none is named so.
    answer = dockerWith({ container: theirs(false, '55433', { Name: '/someone-elses' }) })
    await expect(startLinked(linked)).rejects.toThrow('The container my-pg is no longer here.')
    expect(await dockerOf(linked)).toMatchObject({ linked: 'my-pg', container: { kind: 'missing' } })
    expect(calls.some(args => args[0] === 'start')).toBe(false)
  })

  it('starts nothing by a name, or by an id that is not a whole one, where the inspection gives no whole id', async () => {
    for (const Id of [undefined, 'abc123', `${'a'.repeat(64)}\n`, `--${'a'.repeat(62)}`]) {
      answer = dockerWith({ container: theirs(false, '55433', { Id }) })
      await expect(startLinked(linked)).rejects.toThrow()
    }
    expect(calls.some(args => args[0] === 'start')).toBe(false)
  })

  it('links, and starts, no container here for a connection to another machine, nor for Neptune', async () => {
    const server = createServer().listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    const port = (server.address() as AddressInfo).port
    try {
      answer = args =>
        args[0] === 'version' ? { code: 0, out: '27.0.0' }
          : args[0] === 'ps' ? { code: 0, out: 'my-pg\n' }
          : args[0] === 'container' ? { code: 0, out: theirs(false, String(port)) }
          : { code: 0 }
      const remote = { ...linked, dockerContainer: undefined, host: 'db.example.com', port }
      expect(await dockerOf(remote)).toMatchObject({ servedBy: null, container: null })
      expect(await linkable(remote)).toBeNull()
      await expect(startLinked({ ...remote, dockerContainer: 'my-pg' })).rejects.toThrow()
      const neptune = { ...linked, dockerContainer: undefined, type: 'NEPTUNE' as const, port }
      expect(await linkable(neptune)).toBeNull()
      expect(calls.some(args => args[0] === 'start')).toBe(false)
    } finally {
      server.close()
    }
  })

  it('starts no container for a connection with no link of its own, the environment\'s or New in Docker\'s', async () => {
    for (const connection of [{ ...linked, dockerContainer: undefined }, { ...linked, source: 'environment' as const }, { ...made, dockerContainer: 'my-pg' }]) {
      await expect(startLinked(connection)).rejects.toThrow('This connection is linked to no Docker container of its own.')
    }
    expect(calls).toEqual([])
  })
})
