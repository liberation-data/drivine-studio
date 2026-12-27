import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAUNCH } from '../launch'
import type { DeskLaunch } from '../launch'

// The model's library, never the real one: `imported` counts the imports of it, `pipeline` the loads of the model.
const transformers = vi.hoisted(() => ({
  imported: 0,
  pipeline: vi.fn(async () => async () => ({ data: new Float32Array(384) })),
}))
vi.mock('@huggingface/transformers', () => {
  transformers.imported += 1
  return { env: {}, pipeline: transformers.pipeline }
})

const { explain, iconsOf } = await import('./labels')
const { POST } = await import('../../app/api/icons/warm/route')

// A launch as desk-server.cjs keeps it: the studio hosted, as a host starts it.
const launch: DeskLaunch = {
  schema: 1,
  deskSession: { secret: Buffer.alloc(32, 7).toString('base64url'), workspace: 'drivine-studio', origin: 'http://127.0.0.1:54210' },
  listen: { host: '127.0.0.1', port: 54210 },
}
const launched = globalThis as { [LAUNCH]?: DeskLaunch }
const shared = globalThis as { drivineStudioEmbed?: unknown }

const warm = () =>
  POST(new Request('http://127.0.0.1:54210/api/icons/warm', { method: 'POST', headers: { host: '127.0.0.1:54210', origin: 'http://127.0.0.1:54210' } }))

let home: string
const saved = { ...process.env }

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'studio-icons-hosted-'))
  process.env.DRIVINE_STUDIO_HOME = home
  for (const name of ['DESK_SESSION_SECRET', 'DESK_WORKSPACE_ID', 'DESK_ORIGIN']) delete process.env[name]
  shared.drivineStudioEmbed = undefined
  transformers.imported = 0
  transformers.pipeline.mockClear()
})

afterEach(async () => {
  delete launched[LAUNCH]
  shared.drivineStudioEmbed = undefined
  process.env = { ...saved }
  vi.restoreAllMocks()
  await rm(home, { recursive: true, force: true })
})

describe('hosted, the studio downloads nothing (#265)', () => {
  beforeEach(() => {
    launched[LAUNCH] = launch
  })

  it('answers /api/icons/warm without importing the model\'s library, loading the model or fetching', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch')
    expect(warm().status).toBe(204)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(transformers.imported).toBe(0)
    expect(transformers.pipeline).not.toHaveBeenCalled()
    expect(fetched).not.toHaveBeenCalled()
  })

  it("gives a label its chosen or common-word icon, never asking the model, and says nothing on stderr", async () => {
    const fetched = vi.spyOn(globalThis, 'fetch')
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    expect(await iconsOf(['Person', 'Probe'])).toEqual({
      Person: { icon: 'user', source: 'common' },
      Probe: { icon: null, source: 'none' },
    })
    expect((await explain(['Probe'])).Probe).toEqual({ icon: null, source: 'none', picks: [] })
    expect(transformers.imported).toBe(0)
    expect(transformers.pipeline).not.toHaveBeenCalled()
    expect(fetched).not.toHaveBeenCalled()
    expect(stderr).not.toHaveBeenCalled()
  })

  it('counts a host half set up as hosted, and loads nothing then either', async () => {
    delete launched[LAUNCH]
    process.env.DESK_ORIGIN = 'http://127.0.0.1:54210'
    expect(warm().status).toBe(204)
    await iconsOf(['Probe'])
    expect(transformers.imported).toBe(0)
    expect(transformers.pipeline).not.toHaveBeenCalled()
  })
})

describe('run on its own, the studio loads the model as before', () => {
  it('loads it as the Cypher window opens, and for a label no common word gives an icon', async () => {
    expect(warm().status).toBe(204)
    await iconsOf(['Probe'])
    expect(transformers.pipeline).toHaveBeenCalledOnce()
    expect(transformers.pipeline).toHaveBeenCalledWith('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { dtype: 'q8' })
  })
})
