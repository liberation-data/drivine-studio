import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAUNCH } from '../launch'
import type { DeskLaunch } from '../launch'

// The Fornax4j client, never the real one: `made` counts the clients made, `embed` the calls to the server.
const fornax = vi.hoisted(() => ({
  made: 0,
  embed: vi.fn(async (_model: string, texts: string[]) => texts.map(() => new Array<number>(384).fill(0))),
}))
vi.mock('../fornax/client', () => ({
  FornaxClient: class {
    constructor() {
      fornax.made += 1
    }
    embed = fornax.embed
  },
}))

const { embedder, explain, iconsOf, RETRY } = await import('./labels')
const { POST } = await import('../../app/api/icons/warm/route')

// A launch as desk-server.cjs keeps it: the studio hosted, as a host starts it.
const launch: DeskLaunch = {
  schema: 1,
  deskSession: { secret: Buffer.alloc(32, 7).toString('base64url'), workspace: 'drivine-studio', origin: 'http://127.0.0.1:54210' },
  listen: { host: '127.0.0.1', port: 54210 },
}
const launched = globalThis as { [LAUNCH]?: DeskLaunch }
const shared = globalThis as { drivineStudioEmbed?: unknown; drivineStudioFornax?: unknown }

const warm = () =>
  POST(new Request('http://127.0.0.1:54210/api/icons/warm', { method: 'POST', headers: { host: '127.0.0.1:54210', origin: 'http://127.0.0.1:54210' } }))

let home: string
const saved = { ...process.env }

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'studio-icons-hosted-'))
  process.env.DRIVINE_STUDIO_HOME = home
  for (const name of ['DESK_SESSION_SECRET', 'DESK_WORKSPACE_ID', 'DESK_ORIGIN']) delete process.env[name]
  shared.drivineStudioEmbed = undefined
  shared.drivineStudioFornax = undefined
  fornax.made = 0
  fornax.embed.mockClear()
})

afterEach(async () => {
  delete launched[LAUNCH]
  shared.drivineStudioEmbed = undefined
  shared.drivineStudioFornax = undefined
  process.env = { ...saved }
  vi.restoreAllMocks()
  await rm(home, { recursive: true, force: true })
})

describe('hosted, the studio asks nothing of the machine (#265)', () => {
  beforeEach(() => {
    launched[LAUNCH] = launch
  })

  it('answers /api/icons/warm without looking for a Fornax4j server or fetching', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch')
    expect(warm().status).toBe(204)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(fornax.made).toBe(0)
    expect(fornax.embed).not.toHaveBeenCalled()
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
    expect(fornax.made).toBe(0)
    expect(fornax.embed).not.toHaveBeenCalled()
    expect(fetched).not.toHaveBeenCalled()
    expect(stderr).not.toHaveBeenCalled()
  })

  it('counts a host half set up as hosted, and loads nothing then either', async () => {
    delete launched[LAUNCH]
    process.env.DESK_ORIGIN = 'http://127.0.0.1:54210'
    expect(warm().status).toBe(204)
    await iconsOf(['Probe'])
    expect(fornax.made).toBe(0)
    expect(fornax.embed).not.toHaveBeenCalled()
  })
})

describe('run on its own, the studio embeds through Fornax4j', () => {
  it('joins it as the Cypher window opens, and asks it about the labels no common word gives an icon, in one call', async () => {
    expect(warm().status).toBe(204)
    await iconsOf(['Probe', 'Gizmo', 'Person'])
    expect(fornax.made).toBe(1)
    // The check that it runs the model, then one call for both labels the common words don't give an icon.
    expect(fornax.embed.mock.calls).toEqual([
      ['all-minilm-l6-v2', ['icon']],
      ['all-minilm-l6-v2', ['probe', 'gizmo']],
    ])
  })

  it('takes no model from a server whose all-minilm-l6-v2 gives vectors of other dimensions, and looks again after RETRY', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    fornax.embed.mockImplementationOnce(async (_model, texts) => texts.map(() => new Array<number>(768).fill(0)))
    expect(await embedder(undefined, 0)).toBeNull()
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('768 dimensions, not the icons\' 384'))
    expect(await embedder(undefined, RETRY - 1)).toBeNull()
    expect(await embedder(undefined, RETRY)).not.toBeNull()
    expect(fornax.made).toBe(1)
  })

  it('takes no model when the server is not there or cannot run it', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    fornax.embed.mockRejectedValueOnce(new Error('no Fornax4j server'))
    expect(await embedder(undefined, 0)).toBeNull()
    fornax.embed.mockResolvedValueOnce([])
    expect(await embedder(undefined, RETRY)).toBeNull()
  })

  it('gives the labels of a call that fails no icon, keeps the model, and asks it again for the next', async () => {
    const model = await embedder()
    expect(model).not.toBeNull()
    fornax.embed.mockRejectedValueOnce(new Error('connection lost'))
    expect(await iconsOf(['Probe', 'Gizmo', 'Person'])).toEqual({
      Probe: { icon: null, source: 'none' },
      Gizmo: { icon: null, source: 'none' },
      Person: { icon: 'user', source: 'common' },
    })
    expect((await iconsOf(['Probe'])).Probe).toMatchObject({ source: 'none', score: 0 })
    expect(await embedder()).toBe(model)
  })
})
