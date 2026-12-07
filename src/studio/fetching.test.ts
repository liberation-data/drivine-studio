import { describe, expect, it } from 'vitest'
import { NoGraph, read } from './fetching'

describe('read', () => {
  it('throws a graph that isn\'t there, and that the studio can make, as NoGraph, and any other refusal as an Error', async () => {
    const refused = (body: unknown) => new Response(JSON.stringify(body), { status: 400 })
    await expect(read(refused({ error: 'No graph.', noGraph: true }))).rejects.toThrow(NoGraph)
    await expect(read(refused({ error: 'No graph.', noGraph: true }))).rejects.toThrow('No graph.')
    const other = await read(refused({ error: 'Give the host.' })).catch((e: unknown) => e)
    expect(other).toBeInstanceOf(Error)
    expect(other).not.toBeInstanceOf(NoGraph)
  })
})
