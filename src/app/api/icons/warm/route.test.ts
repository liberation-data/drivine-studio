import { afterEach, describe, expect, it, vi } from 'vitest'

const embedder = vi.hoisted(() => vi.fn(() => Promise.resolve(null)))
vi.mock('../../../../server/icons/labels', () => ({ embedder }))

const { POST } = await import('./route')

const request = (origin: string) =>
  new Request('http://localhost:5187/api/icons/warm', { method: 'POST', headers: { host: 'localhost:5187', origin } })

afterEach(() => {
  embedder.mockClear()
})

describe('/api/icons/warm', () => {
  it('starts loading the model and answers without waiting for it', () => {
    embedder.mockReturnValueOnce(new Promise<null>(() => undefined))
    const answer = POST(request('http://localhost:5187'))
    expect(answer.status).toBe(204)
    expect(embedder).toHaveBeenCalledOnce()
  })

  it('refuses another site\'s page, and loads nothing', () => {
    const answer = POST(request('https://elsewhere.example'))
    expect(answer.status).toBe(403)
    expect(embedder).not.toHaveBeenCalled()
  })
})
