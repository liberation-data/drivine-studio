import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addConnection } from '../../server/connections'
import { forgetChosenTool, runsInOwnContainer, runTool } from '../../server/docker'
import { HOST_HOST, HOST_ORIGIN, hostedEachTest } from '../../server/fixtures/hosted'
import { GET as DOCKER_OF, POST as DOCKER_ACT } from './connections/[id]/docker/route'
import { POST as ADD } from './connections/route'
import { GET as DOCKER_STATUS, POST as DOCKER } from './docker/route'
import { GET as CONTAINERS, PUT as CHOOSE_CONTAINERS } from './settings/containers/route'

/*
 * Hosted, the studio runs no container (#267): a host may give it a home of its own, where Docker's and Podman's
 * containers would be the hosted session's, not the person's. So every route that runs `docker` or `podman` refuses,
 * and nothing is spawned. On its own, the studio runs them as before. Every command is the test's: none is run.
 */

const spawned = vi.hoisted(() => ({ commands: [] as string[] }))
vi.mock('node:child_process', () => ({
  spawn: (command: string) => {
    spawned.commands.push(command)
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() })
    // As where neither tool is installed: answered at once, and nothing is pulled or started.
    setTimeout(() => child.emit('error', Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' })), 0)
    return child
  },
}))

let home: string
const saved = { ...process.env }

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'studio-containers-'))
  process.env.DRIVINE_STUDIO_HOME = home
  delete process.env.DRIVINE_STUDIO_CONTAINERS
  delete process.env.DATABASE_TYPE
  delete process.env.DRIVINE_STUDIO_ALLOWED_HOSTS
  forgetChosenTool()
  spawned.commands.length = 0
})
afterEach(async () => {
  process.env = { ...saved }
  await rm(home, { recursive: true, force: true })
})

const draft = { type: 'POSTGRES', host: 'localhost', port: '55432' }
const postgres = { name: 'Local', type: 'POSTGRES', host: 'localhost', port: 55432, user: 'studio', password: 'secret', database: 'studio' }

/** The routes that run a container tool, as the page calls them from `origin` on `host`. */
const calls = (origin: string, host: string) => {
  const request = (method: string, path: string, body?: unknown) =>
    new Request(`${origin}${path}`, {
      method,
      headers: { host, origin, 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
  const of = (id: string) => ({ params: Promise.resolve({ id }) })
  return async (id: string): Promise<Record<string, Response>> => ({
    'GET /api/docker': await DOCKER_STATUS(request('GET', `/api/docker?type=POSTGRES&port=55432`)),
    'GET /api/docker?free': await DOCKER_STATUS(request('GET', `/api/docker?type=POSTGRES&free`)),
    'POST /api/docker start': await DOCKER(request('POST', '/api/docker', { action: 'start', draft })),
    'POST /api/docker stop': await DOCKER(request('POST', '/api/docker', { action: 'stop', draft })),
    'POST /api/docker remove': await DOCKER(request('POST', '/api/docker', { action: 'remove', draft })),
    'GET /api/connections/[id]/docker': await DOCKER_OF(request('GET', `/api/connections/${id}/docker`), of(id)),
    'POST /api/connections/[id]/docker start': await DOCKER_ACT(request('POST', `/api/connections/${id}/docker`, { action: 'start' }), of(id)),
    'POST /api/connections/[id]/docker link': await DOCKER_ACT(request('POST', `/api/connections/${id}/docker`, { action: 'link', shown: 'x' }), of(id)),
    'GET /api/settings/containers': await CONTAINERS(request('GET', '/api/settings/containers')),
    'PUT /api/settings/containers': await CHOOSE_CONTAINERS(request('PUT', '/api/settings/containers', { setting: 'podman' })),
    'POST /api/connections madeInDocker': await ADD(request('POST', '/api/connections', { ...postgres, madeInDocker: true })),
  })
}

describe('hosted, the studio runs no container (#267)', () => {
  hostedEachTest()

  it('refuses every route that would run docker or podman, as open-file refuses, and spawns nothing', async () => {
    const { id } = await addConnection({ ...postgres, type: 'POSTGRES' } as Parameters<typeof addConnection>[0])
    const answers = await calls(HOST_ORIGIN, HOST_HOST)(id)
    for (const [route, answer] of Object.entries(answers)) {
      expect({ route, status: answer.status }).toEqual({ route, status: 404 })
      expect(await answer.json()).toEqual({ error: 'A hosted studio runs no containers.' })
    }
    expect(spawned.commands).toEqual([])
  })

  it('never spawns a container tool, whoever asks: a container New in Docker made is not looked for either', async () => {
    expect(await runTool('docker', ['ps'])).toEqual({ code: -1, out: '', err: 'A hosted studio runs no containers.' })
    expect(await runTool('podman', ['ps'])).toMatchObject({ code: -1 })
    expect(await runsInOwnContainer({ id: 'x', source: 'studio', madeInDocker: true, ...postgres, type: 'POSTGRES' })).toBe(false)
    expect(spawned.commands).toEqual([])
  })

  it('counts a host half set up as hosted, and spawns nothing then either', async () => {
    delete process.env.DESK_SESSION_SECRET
    expect(await runTool('docker', ['ps'])).toMatchObject({ code: -1 })
    expect(spawned.commands).toEqual([])
  })
})

describe('on its own, the studio runs its container tool as before', () => {
  it('answers each route, having asked docker or podman', async () => {
    const { id } = await addConnection({ ...postgres, type: 'POSTGRES' } as Parameters<typeof addConnection>[0])
    const answers = await calls('http://localhost:5187', 'localhost:5187')(id)
    for (const [route, answer] of Object.entries(answers)) {
      expect({ route, status: answer.status }).not.toEqual({ route, status: 404 })
    }
    expect(answers['GET /api/docker']!.status).toBe(200)
    expect(answers['GET /api/settings/containers']!.status).toBe(200)
    expect(answers['POST /api/connections madeInDocker']!.status).toBe(201)
    expect(spawned.commands).toContain('docker')
    expect(spawned.commands).toContain('podman')
  })
})
