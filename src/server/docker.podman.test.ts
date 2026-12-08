import { describe, expect, it } from 'vitest'
import { containerTool, dockerHere, forgetChosenTool, start, status, stop, toolHere } from './docker'

/*
 * Podman for real (#193): on Linux with Podman, as GitHub's Ubuntu runner has it beside Docker (CI's podman job). The
 * studio chooses Podman, as on Linux where both answer and neither keeps a container of the studio's, makes a database
 * with it by its image's whole name, finds it running, and removes it. Not in `npm test`: it needs Podman, and downloads
 * an image.
 *
 *   PODMAN_SMOKE=1 npx vitest run src/server/docker.podman.test.ts
 */
const smoke = process.env.PODMAN_SMOKE === '1'

describe.skipIf(!smoke)('Podman, for real', () => {
  const draft = { type: 'POSTGRES' as const, host: 'localhost', port: '55444', user: 'studio', password: 'studio-test-pass', database: 'studio' }

  it('is chosen on Linux where it answers and keeps the studio\'s containers or Docker doesn\'t, and runs, finds and removes a database', async () => {
    delete process.env.DRIVINE_STUDIO_CONTAINERS
    forgetChosenTool()
    expect(await toolHere('podman')).toMatchObject({ installed: true, engine: true })
    expect(await containerTool()).toBe('podman')
    expect(await dockerHere('podman')).toEqual({ kind: 'ready' })
    try {
      await start(draft, 'podman')
      for (let waited = 0; ; waited += 2) {
        const now = await status(draft, 'podman')
        if (now.job?.state === 'ready') break
        if (now.job?.state === 'failed') throw new Error(now.job.error)
        if (waited > 300) throw new Error(`Not ready in 300 s: ${JSON.stringify(now.job)}`)
        await new Promise(resolve => setTimeout(resolve, 2000))
      }
      expect(await status(draft, 'podman')).toMatchObject({ tool: 'podman', docker: { kind: 'ready' }, container: { kind: 'running', ours: true, port: 55444 } })
    } finally {
      await stop(draft, true, 'podman')
    }
    expect((await status(draft, 'podman')).container).toEqual({ kind: 'missing' })
  }, 420_000)
})
