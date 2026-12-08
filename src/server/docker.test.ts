import { EventEmitter } from 'node:events'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { check } from './datasources'
import { containerOf, containerTool, dockerHere, dockerOf, draftOf, firstFreeFrom, forgetChosenTool, greeted, kindOfImage, linkable, portHere, runsInOwnContainer, start, startedWith, startLinked, status, stop, toolEnvironment, toolHere } from './docker'

// What `docker` answers, by its arguments: the test sets it, and every call is recorded.
type Answer = { code: number; out?: string; err?: string; enoent?: boolean }
let answer: (args: string[]) => Answer
const calls: string[][] = []
/** The command each call ran: docker, or podman. */
const commands: string[] = []
/** The PATH each call was given. */
let lastPath = ''

vi.mock('node:child_process', () => ({
  spawn: (command: string, args: string[], options?: { env?: Record<string, string | undefined> }) => {
    calls.push(args)
    commands.push(command)
    lastPath = options?.env?.PATH ?? ''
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
  commands.length = 0
  // Docker, unless a test asks the studio to choose: see the container tool's own tests below.
  process.env.DRIVINE_STUDIO_CONTAINERS = 'docker'
  forgetChosenTool()
  vi.mocked(check).mockClear()
  answer = dockerWith({})
})

describe('whether Docker is here', () => {
  /** Why Docker isn't ready, as said: none where it is. */
  const whyOf = async (...args: Parameters<typeof dockerHere>) => {
    const here = await dockerHere(...args)
    return here.kind === 'absent' ? here.why : ''
  }

  it('says how to install it, or start it', async () => {
    answer = () => ({ code: -1, enoent: true })
    expect(await dockerHere()).toMatchObject({ kind: 'absent', installed: false, why: expect.stringMatching(/not installed/) })
    answer = () => ({ code: 1, err: 'Cannot connect to the Docker daemon' })
    expect(await dockerHere()).toMatchObject({ kind: 'absent', installed: true, why: expect.stringMatching(/not running/) })
  })

  it('says how to start its engine on each system, and never starts it (#193)', async () => {
    answer = () => ({ code: 1, err: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?' })
    expect((await whyOf('docker', 'darwin'))).toMatch(/not running\. Open Docker Desktop \(or run open -a Docker\)/)
    expect(await whyOf('docker', 'darwin')).toMatch(/Colima or OrbStack/)
    expect((await whyOf('docker', 'win32'))).toMatch(/not running\. Start Docker Desktop from the Start menu/)
    const linux = (await whyOf('docker', 'linux'))
    expect(linux).toMatch(/sudo systemctl start docker/)
    expect(linux).toMatch(/systemctl --user start docker-desktop/)
    // Only `docker version` was asked each time: nothing was started.
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every(args => args[0] === 'version')).toBe(true)
  })

  it('on Linux, says a user outside the docker group may not use it, rather than that it is down', async () => {
    answer = () => ({ code: 1, err: 'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock' })
    expect(await dockerHere('docker', 'linux')).toMatchObject({ kind: 'absent', installed: true, why: expect.stringMatching(/docker group/) })
    // Socket activation answers a user outside the group so whether or not the daemon is up: neither is claimed.
    expect(await whyOf('docker', 'linux')).not.toMatch(/not running|is running/)
  })

  it('on Linux, says to install Docker Engine or Docker Desktop', async () => {
    answer = () => ({ code: -1, enoent: true })
    expect((await whyOf('docker', 'linux'))).toMatch(/Docker Engine .*or Docker Desktop/)
    expect((await whyOf('docker', 'darwin'))).toMatch(/Install Docker Desktop/)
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

  it('refuses a start for another port while one of that kind is under way, and gives a start for the same port that one (#198)', async () => {
    // The database never answers here: the first start stays under way.
    vi.mocked(check).mockImplementation(() => new Promise(() => {}))
    try {
      answer = dockerWith({ image: true })
      const first = await start(postgres)
      await vi.waitFor(() => expect(first.state).toBe('waiting'))
      expect(first.port).toBe(Number(postgres.port))
      // Free while the first container isn't on it yet, as here: nothing is said of the port, only of the start.
      const other = String(Number(postgres.port) + 1)
      const runs = calls.filter(args => args[0] === 'run').length
      await expect(start({ ...postgres, port: other })).rejects.toThrow(`drivine-postgres is being started for port ${postgres.port}. Wait for it, then Set Port to ${postgres.port}, or remove it to make one for ${other}.`)
      expect(calls.filter(args => args[0] === 'run')).toHaveLength(runs)
      expect(await start(postgres)).toBe(first)
      // The tool a connection then keeps is the start's for its own port, and none for another.
      expect(startedWith({ type: 'POSTGRES', host: 'localhost', port: Number(postgres.port) })).toBe('docker')
      expect(startedWith({ type: 'POSTGRES', host: 'localhost', port: Number(other) })).toBeNull()
      // Nor does a draft for another port show that start as its own.
      expect((await status(postgres)).job).toBe(first)
      expect((await status({ ...postgres, port: other })).job).toBeNull()
    } finally {
      vi.mocked(check).mockImplementation(async () => ({ milliseconds: 1 }))
      // Removed, so its start is forgotten for the tests after this one.
      answer = dockerWith({ container: inspected(true, { 'org.drivine.studio': '1' }, postgres.port) })
      await stop(postgres, true)
    }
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
      // Every running container, by its whole id; its image says what it is, by name.
      answer = args =>
        args[0] === 'ps' ? { code: 0, out: `${'1'.repeat(64)}\n${'2'.repeat(64)}\n` }
          : args[0] === 'container' ? { code: 0, out: JSON.stringify([
            ...JSON.parse(publishing('other', 'neo4j:5', { '7687/tcp': '17687' })),
            ...JSON.parse(publishing('drivine-studio-pg', 'pgvector/pgvector:pg16', { '5432/tcp': String(port) })),
          ]) }
          : { code: 0 }
      expect(await portHere(port, 'docker')).toEqual({ kind: 'taken', by: 'the container drivine-studio-pg', runs: 'POSTGRES' })
      // Podman gives a name without Docker's slash.
      answer = args =>
        args[0] === 'ps' ? { code: 0, out: `${'1'.repeat(64)}\n` }
          : args[0] === 'container' ? { code: 0, out: JSON.stringify(JSON.parse(publishing('their-pg', 'docker.io/library/postgres:16', { '5432/tcp': String(port) })).map((c: { Name: string }) => ({ ...c, Name: c.Name.slice(1) }))) }
          : { code: 0 }
      expect(await portHere(port, 'podman')).toEqual({ kind: 'taken', by: 'the container their-pg', runs: 'POSTGRES' })
      expect(commands.at(-1)).toBe('podman')
      // No container, and a port that answers no greeting: taken, by something unknown.
      answer = args => (args[0] === 'ps' ? { code: 0, out: '' } : { code: 0 })
      expect(await portHere(port, 'docker')).toEqual({ kind: 'taken', by: null, runs: null })
    } finally {
      server.close()
    }
    expect(await portHere(port, 'docker')).toEqual({ kind: 'free' })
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
        args[0] === 'ps' ? { code: 0, out: `${'3'.repeat(64)}\n` }
          : args[0] === 'container' ? { code: 0, out: ephemeral }
          : { code: 0 }
      expect(await portHere(port, 'docker')).toEqual({ kind: 'taken', by: 'the container their-pg', runs: 'POSTGRES' })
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
  const ID = 'c'.repeat(64)
  const OTHER = 'd'.repeat(64)
  const made = { id: 'made', name: 'Postgres in Docker', type: 'POSTGRES' as const, host: 'localhost', port: 55432, user: 'postgres', password: 'p', database: 'postgres', madeInDocker: true, source: 'studio' as const }
  const plain = { id: 'plain', name: 'My Postgres', type: 'POSTGRES' as const, host: 'localhost', port: 55433, user: 'postgres', password: 'p', database: 'postgres', source: 'studio' as const }
  const linked = { ...plain, id: 'linked', dockerContainer: { name: 'my-pg', id: ID } }
  /** A container as `container inspect` gives it. */
  const record = ({ id = ID, name = 'my-pg', running = true, image = 'postgres:16', ports = { '5432/tcp': [{ HostIp: '', HostPort: '55433' }] } as Record<string, unknown> } = {}) =>
    ({ Id: id, Name: `/${name}`, State: { Running: running }, Config: { Image: image, Labels: null }, HostConfig: { PortBindings: ports } })
  /** Docker up, running these containers, which `ps` lists by whole id and `container inspect` gives by id. */
  const running = (...containers: ReturnType<typeof record>[]) => (args: string[]): Answer => {
    if (args[0] === 'version') return { code: 0, out: '27.0.0' }
    if (args[0] === 'ps') return { code: 0, out: containers.filter(c => c.State.Running).map(c => c.Id).join('\n') }
    if (args[0] === 'container' && args[1] === 'inspect') {
      const found = args.slice(2).map(ref => containers.find(c => c.Id === ref)).filter(Boolean)
      return { code: found.length === args.length - 2 ? 0 : 1, out: JSON.stringify(found) }
    }
    return { code: 0 }
  }

  it('says how the studio\'s own container stands, from the connection\'s settings', async () => {
    answer = dockerWith({ container: inspected(false, { 'org.drivine.studio': '1' }, '55432') })
    expect(await dockerOf(made)).toMatchObject({ made: true, linked: null, container: { kind: 'stopped', ours: true, port: 55432 } })
  })

  it('says how a linked one stands, read by its whole id, and whether it still serves the connection', async () => {
    answer = running(record({ running: false }))
    expect(await dockerOf(linked)).toMatchObject({ made: false, linked: 'my-pg', container: { kind: 'stopped', ours: false, port: 55433 } })
    expect(calls).toContainEqual(['container', 'inspect', ID])
    answer = running(record({ ports: { '5432/tcp': [{ HostIp: '', HostPort: '6000' }] } }))
    expect(await dockerOf(linked)).toMatchObject({ container: { kind: 'running', port: null } })
    // Another container in its place under its name: the link's id finds none.
    answer = running(record({ id: OTHER }))
    expect(await dockerOf(linked)).toMatchObject({ container: { kind: 'missing' } })
  })

  it('offers to link the one running container that publishes exactly the connection\'s port and is of its kind, with its image', async () => {
    answer = running(record({ name: 'their-pg' }), record({ id: OTHER, name: 'their-neo', image: 'neo4j:5' }))
    expect(await dockerOf(plain)).toMatchObject({ servedBy: { name: 'their-pg', id: ID, image: 'postgres:16' } })
    expect(await linkable(plain, ID)).toEqual({ link: { name: 'their-pg', id: ID }, tool: 'docker' })
  })

  it('links only the very container the person was shown, never another found in its place since', async () => {
    // Shown their-pg; since then it was stopped, or removed and made again under its name, and another serves the port.
    answer = running(record({ id: OTHER, name: 'their-pg' }))
    expect(await linkable(plain, ID)).toBeNull()
    answer = running(record({ id: OTHER, name: 'someone-elses-pg' }))
    expect(await linkable(plain, ID)).toBeNull()
  })

  it('offers none that only shares the port inside, publishes it over UDP or on another address, had it picked, or is of another kind', async () => {
    for (const ports of [
      { '55433/tcp': [{ HostIp: '', HostPort: '1' }] },
      { '5432/udp': [{ HostIp: '', HostPort: '55433' }] },
      { '5432/tcp': [{ HostIp: '192.168.1.10', HostPort: '55433' }] },
      { '5432/tcp': [{ HostIp: '', HostPort: '' }] },
    ]) {
      answer = running(record({ ports }))
      expect(await dockerOf(plain)).toMatchObject({ servedBy: null })
      expect(await linkable(plain, ID)).toBeNull()
    }
    answer = running(record({ image: 'neo4j:5' }))
    expect(await linkable(plain, ID)).toBeNull()
  })

  it('offers none where two would do, as which is meant can\'t be told', async () => {
    answer = running(record({ name: 'a' }), record({ id: OTHER, name: 'b', ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '55433' }] } }))
    expect(await linkable(plain, ID)).toBeNull()
  })

  it('says Docker is down, and whether it is installed, before anything else', async () => {
    answer = () => ({ code: 1, err: 'Cannot connect to the Docker daemon' })
    expect(await dockerOf(linked)).toMatchObject({ docker: { kind: 'absent', installed: true }, linked: 'my-pg', container: null })
    expect(await linkable(plain, ID)).toBeNull()
  })

  it('asks nothing of the environment\'s connection, a SQLite file, one to another machine, or Neptune', async () => {
    for (const connection of [{ ...linked, source: 'environment' as const }, { ...linked, type: 'SQLITE' as const }]) {
      expect(await dockerOf(connection)).toMatchObject({ made: false, linked: null, servedBy: null })
    }
    expect(calls).toEqual([])
    for (const connection of [{ ...plain, host: 'db.example' }, { ...plain, type: 'NEPTUNE' as const }]) {
      answer = running(record({ name: 'their-pg' }))
      expect(await linkable(connection, ID)).toBeNull()
      expect((await dockerOf(connection)).servedBy).toBeNull()
    }
  })

  it('starts a stopped linked container by its whole id, with docker start alone, only while it serves the connection', async () => {
    answer = running(record({ running: false }))
    await startLinked(linked)
    expect(calls).toContainEqual(['start', ID])
    expect(calls.some(args => ['run', 'rm', 'stop'].includes(args[0] as string))).toBe(false)
    calls.length = 0
    answer = running(record({ running: true }))
    await startLinked(linked)
    expect(calls.some(args => args[0] === 'start')).toBe(false)
  })

  it('starts nothing that is not the very container linked, or no longer publishes the port', async () => {
    for (const [there, why] of [
      [record({ id: OTHER, running: false }), 'The container my-pg is no longer here.'],
      [record({ name: 'renamed', running: false }), 'The container my-pg no longer publishes port 55433, so the studio leaves it alone.'],
      [record({ running: false, ports: { '5432/tcp': [{ HostIp: '', HostPort: '6000' }] } }), 'The container my-pg no longer publishes port 55433, so the studio leaves it alone.'],
      [record({ running: false, ports: { '5432/udp': [{ HostIp: '', HostPort: '55433' }] } }), 'The container my-pg no longer publishes port 55433, so the studio leaves it alone.'],
    ] as const) {
      calls.length = 0
      answer = running(there)
      await expect(startLinked(linked)).rejects.toThrow(why)
      expect(calls.some(args => args[0] === 'start')).toBe(false)
    }
  })

  it('starts no container for a connection with no link of its own, the environment\'s, New in Docker\'s, or one to another machine', async () => {
    for (const connection of [plain, { ...linked, source: 'environment' as const }, { ...made, dockerContainer: { name: 'my-pg', id: ID } }]) {
      await expect(startLinked(connection)).rejects.toThrow('This connection is linked to no container of its own.')
    }
    answer = running(record({ running: false }))
    await expect(startLinked({ ...linked, host: 'db.example' })).rejects.toThrow('The studio starts a container only for a database on this machine.')
    expect(calls.some(args => args[0] === 'start')).toBe(false)
  })
})

describe('the container tool, Docker or Podman (#193)', () => {
  /** What each tool answers, by its command: whether it is here, its engine answers, and the studio's containers it keeps. */
  const tools = (spec: Record<string, { here?: boolean; engine?: boolean; version?: string; studio?: number }>) => {
    const by: string[] = []
    answer = args => {
      const tool = commands.at(-1) as string
      const it = spec[tool] ?? {}
      by.push(tool)
      if (it.here === false) return { code: -1, enoent: true }
      if (args[0] === '--version') return { code: 0, out: it.version ?? `${tool} version 5` }
      if (args[0] === 'version' || args[0] === 'info') return it.engine === false ? { code: 1, err: 'cannot connect' } : { code: 0, out: 'x' }
      if (args[0] === 'ps') return { code: 0, out: Array.from({ length: it.studio ?? 0 }, (_, n) => `id${n}`).join('\n') }
      return { code: 0 }
    }
    return by
  }
  beforeEach(() => {
    delete process.env.DRIVINE_STUDIO_CONTAINERS
    forgetChosenTool()
  })

  it('reads what each tool says of itself, Podman\'s engine by its own info', async () => {
    tools({ docker: { engine: false }, podman: { studio: 2 } })
    expect(await toolHere('docker')).toEqual({ installed: true, engine: false, podman: false, studio: 0 })
    expect(await toolHere('podman')).toEqual({ installed: true, engine: true, podman: false, studio: 2 })
    expect(calls).toContainEqual(['info', '--format', '{{.Host.Arch}}'])
    tools({ docker: { version: 'podman version 5.2.0' } })
    expect((await toolHere('docker')).podman).toBe(true)
    tools({ podman: { here: false } })
    expect(await toolHere('podman')).toEqual({ installed: false, engine: false, podman: false, studio: 0 })
  })

  it('chooses Podman where Docker is installed with its daemon stopped and Podman works, and remembers it a while', async () => {
    tools({ docker: { engine: false }, podman: {} })
    expect(await containerTool('auto', 'darwin')).toBe('podman')
    tools({ docker: {}, podman: { here: false } })
    expect(await containerTool('auto', 'darwin')).toBe('podman')
    forgetChosenTool()
    expect(await containerTool('auto', 'darwin')).toBe('docker')
  })

  it('forgets the tool chosen for every copy of this module, as Next may give each route its own, once the setting changes', async () => {
    tools({ docker: { engine: false }, podman: {} })
    expect(await containerTool('auto', 'darwin')).toBe('podman')
    vi.resetModules()
    const other = await import('./docker')
    other.forgetChosenTool()
    tools({ docker: {}, podman: { here: false } })
    expect(await containerTool('auto', 'darwin')).toBe('docker')
  })

  it('takes the setting over what it finds', async () => {
    const asked = tools({ docker: { engine: false }, podman: {} })
    process.env.DRIVINE_STUDIO_CONTAINERS = 'docker'
    expect(await containerTool()).toBe('docker')
    expect(asked).toEqual([])
  })

  it('says how to start Podman\'s machine, or install it', async () => {
    tools({ podman: { engine: false } })
    expect(await dockerHere('podman', 'darwin')).toMatchObject({ kind: 'absent', installed: true, why: expect.stringMatching(/podman machine start/) })
    // On Linux there is no machine to start: what Podman said is given instead.
    const linux = await dockerHere('podman', 'linux')
    expect(linux).toMatchObject({ kind: 'absent', installed: true, why: expect.stringMatching(/cannot connect/) })
    expect(JSON.stringify(linux)).not.toMatch(/machine/)
    tools({ podman: { here: false } })
    expect(await dockerHere('podman')).toMatchObject({ kind: 'absent', installed: false, why: expect.stringMatching(/Podman is not installed/) })
  })

  it('makes a container with Podman by its image\'s whole name, and starts, stops and removes it with Podman', async () => {
    answer = args => (args[0] === 'container' ? { code: 1 } : args[0] === 'image' ? { code: 1 } : { code: 0 })
    await start(postgres, 'podman')
    await vi.waitFor(() => expect(calls.some(args => args[0] === 'run')).toBe(true))
    const ran = calls.find(args => args[0] === 'run') as string[]
    expect(ran.at(-1)).toBe('docker.io/pgvector/pgvector:pg16')
    expect(calls).toContainEqual(['pull', 'docker.io/pgvector/pgvector:pg16'])
    expect(new Set(commands)).toEqual(new Set(['podman']))
  })

  it('finds Podman where its installer for the Mac puts it, which the desktop app opened from the Finder isn\'t told', async () => {
    tools({ podman: {} })
    await toolHere('podman')
    expect(lastPath.split(':')).toContain('/opt/podman/bin')
  })

  it('keeps each tool\'s start apart, as each has a container of the same name: its state, a stop, and which ran last', async () => {
    const memgraph = { ...postgres, type: 'MEMGRAPH' as const, user: '', password: '', database: '' }
    const settings = { type: 'MEMGRAPH' as const, host: 'localhost', port: Number(postgres.port) }
    answer = args => (args[0] === 'container' ? { code: 1 } : { code: 0 })
    const job = await start(memgraph, 'podman')
    await vi.waitFor(() => expect(job.state).toBe('ready'))
    expect((await status(memgraph, 'docker')).job).toBeNull()
    expect((await status(memgraph, 'podman')).job).toEqual(job)
    // Docker's container of that name stopped: Podman's start is still said.
    answer = dockerWith({ container: inspected(true, { 'org.drivine.studio': '1' }, postgres.port) })
    await stop(memgraph, false, 'docker')
    expect((await status(memgraph, 'podman')).job).toEqual(job)
    expect(startedWith(settings)).toBe('podman')
    answer = args => (args[0] === 'container' ? { code: 1 } : { code: 0 })
    const later = await start(memgraph, 'docker')
    await vi.waitFor(() => expect(later.state).toBe('ready'))
    expect(startedWith(settings)).toBe('docker')
  })

  it('says which tool a container\'s start ran with, for New in Docker\'s connection to keep, whatever is chosen since', async () => {
    const settings = { type: 'POSTGRES' as const, host: 'localhost', port: Number(postgres.port), user: 'studio', password: 'secret', database: 'studio' }
    answer = args => (args[0] === 'container' ? { code: 1 } : { code: 0 })
    await start(postgres, 'podman')
    process.env.DRIVINE_STUDIO_CONTAINERS = 'docker'
    expect(await containerTool()).toBe('docker')
    expect(startedWith(settings)).toBe('podman')
    expect(startedWith({ ...settings, type: 'NEO4J' })).toBeNull()
  })
})

describe('the environment a container tool is run with (#197)', () => {
  it('adds Docker\'s and Podman\'s places to PATH with `:` on macOS and Linux', () => {
    const env = toolEnvironment({ PATH: '/usr/bin:/bin', HOME: '/h' }, 'darwin')
    expect(env.PATH).toBe('/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:/opt/podman/bin')
    expect(env.HOME).toBe('/h')
  })

  it('on Windows, joins with `;` under the name the environment already has for its path, and adds no second one', () => {
    const env = toolEnvironment({ Path: 'C:\\Windows\\system32', ProgramFiles: 'D:\\Programs' }, 'win32')
    expect(env.Path).toBe('C:\\Windows\\system32;D:\\Programs\\Docker\\Docker\\resources\\bin;D:\\Programs\\RedHat\\Podman')
    expect(Object.keys(env).filter(k => k.toUpperCase() === 'PATH')).toEqual(['Path'])
  })

  it('on Windows, keeps an upper-case PATH where that is the name given, and Program Files where none is said', () => {
    const env = toolEnvironment({ PATH: 'C:\\bin' }, 'win32')
    expect(env.PATH).toBe('C:\\bin;C:\\Program Files\\Docker\\Docker\\resources\\bin;C:\\Program Files\\RedHat\\Podman')
    expect(Object.keys(env)).toEqual(['PATH'])
  })

  it('on Windows, extends the path spawn keeps where both `PATH` and `Path` are given, the first by name', () => {
    // Node keeps one of a key's spellings on Windows, the first in sorted order: `PATH`, as from MSYS's or Cygwin's shell.
    const env = toolEnvironment({ Path: 'C:\\a', PATH: 'C:\\b' }, 'win32')
    expect(env.PATH).toBe('C:\\b;C:\\Program Files\\Docker\\Docker\\resources\\bin;C:\\Program Files\\RedHat\\Podman')
  })

  it('on Windows, looks in the 64-bit Program Files where a 32-bit Node is given the 32-bit one', () => {
    const env = toolEnvironment({ Path: 'C:\\bin', ProgramFiles: 'C:\\Program Files (x86)', ProgramW6432: 'C:\\Program Files' }, 'win32')
    expect(env.Path).toBe('C:\\bin;C:\\Program Files\\Docker\\Docker\\resources\\bin;C:\\Program Files\\RedHat\\Podman')
  })

  it('with no path given, is the places alone', () => {
    expect(toolEnvironment({}, 'linux').PATH).toBe('/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:/opt/podman/bin')
    expect(toolEnvironment({}, 'win32').Path).toBe('C:\\Program Files\\Docker\\Docker\\resources\\bin;C:\\Program Files\\RedHat\\Podman')
  })
})
