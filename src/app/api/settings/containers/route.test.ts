import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET, PUT } from './route'

// The tool chosen is the test's: nothing is asked of a real docker or podman.
vi.mock('../../../../server/docker', async original => ({
  ...(await original<typeof import('../../../../server/docker')>()),
  containerTool: vi.fn(async (given?: string) => (given === 'podman' ? 'podman' : 'docker')),
}))

let home: string
const saved = { ...process.env }
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'studio-settings-'))
  process.env.DRIVINE_STUDIO_HOME = home
  delete process.env.DRIVINE_STUDIO_CONTAINERS
})
afterEach(async () => {
  process.env = { ...saved }
  await rm(home, { recursive: true, force: true })
})

const request = (method: string, body?: unknown, headers: Record<string, string> = { origin: 'http://localhost:5187' }) =>
  new Request('http://localhost:5187/api/settings/containers', {
    method,
    headers: { host: 'localhost:5187', 'content-type': 'application/json', ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })

describe('the Containers setting (#193)', () => {
  it('is the studio\'s choice until one is chosen, and keeps the one chosen', async () => {
    expect(await (await GET(request('GET'))).json()).toMatchObject({ setting: 'auto', fixed: false })
    expect(await (await PUT(request('PUT', { setting: 'podman' }))).json()).toMatchObject({ setting: 'podman', fixed: false })
    expect(await (await GET(request('GET'))).json()).toMatchObject({ setting: 'podman' })
  })

  it('takes only auto, docker or podman, from the studio\'s own pages', async () => {
    expect((await PUT(request('PUT', { setting: 'lxc' }))).status).toBe(400)
    expect((await PUT(request('PUT', { setting: 'docker' }, {}))).status).toBe(403)
    expect((await PUT(request('PUT', { setting: 'docker' }, { origin: 'https://example.com' }))).status).toBe(403)
  })

  it('is the environment\'s where DRIVINE_STUDIO_CONTAINERS sets it, and is not changed then', async () => {
    process.env.DRIVINE_STUDIO_CONTAINERS = 'podman'
    expect(await (await GET(request('GET'))).json()).toMatchObject({ setting: 'podman', fixed: true })
    expect((await PUT(request('PUT', { setting: 'docker' }))).status).toBe(400)
  })
})

describe('a settings file the studio can\'t read (#193)', () => {
  it('is the studio\'s choice, and is written over by the next one chosen', async () => {
    await writeFile(join(home, 'settings.json'), '{ "containers": "podman",')
    expect(await (await GET(request('GET'))).json()).toMatchObject({ setting: 'auto', fixed: false })
    expect(await (await PUT(request('PUT', { setting: 'docker' }))).json()).toMatchObject({ setting: 'docker' })
    expect(JSON.parse(await readFile(join(home, 'settings.json'), 'utf8'))).toEqual({ containers: 'docker' })
  })

  it('is the studio\'s choice where it holds no object', async () => {
    await writeFile(join(home, 'settings.json'), '"podman"')
    expect(await (await GET(request('GET'))).json()).toMatchObject({ setting: 'auto' })
    expect(await (await PUT(request('PUT', { setting: 'podman' }))).json()).toMatchObject({ setting: 'podman' })
    expect(JSON.parse(await readFile(join(home, 'settings.json'), 'utf8'))).toEqual({ containers: 'podman' })
  })
})
