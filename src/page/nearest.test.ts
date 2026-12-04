import { describe, expect, it, vi } from 'vitest'
import { embedIn, mayLoad, vectorsOf } from './nearest'
import type { EmbedAnswered, EmbedAsked, ModelWorker } from './nearest'

describe('whether the model may be downloaded', () => {
  it('may, unless the person saves data, or the connection is slow or a phone’s', () => {
    expect(mayLoad(undefined)).toBe(true)
    expect(mayLoad({})).toBe(true)
    expect(mayLoad({ effectiveType: '4g', type: 'wifi' })).toBe(true)
    expect(mayLoad({ effectiveType: '3g' })).toBe(true)
    expect(mayLoad({ saveData: true, effectiveType: '4g' })).toBe(false)
    expect(mayLoad({ effectiveType: '2g' })).toBe(false)
    expect(mayLoad({ effectiveType: 'slow-2g' })).toBe(false)
    expect(mayLoad({ type: 'cellular', effectiveType: '4g' })).toBe(false)
  })
})

describe('the vectors', () => {
  const meta = { model: 'm', dimensions: 2, names: ['a', 'b'] }
  it('are read as their files say', () => {
    const it = vectorsOf(meta, new Int8Array([127, 0, 0, -127]).buffer)
    expect([it.model, it.dimensions, it.names, Array.from(it.values)]).toEqual(['m', 2, ['a', 'b'], [127, 0, 0, -127]])
  })
  it('are refused where one file doesn’t hold what the other says', () => {
    for (const [given, bytes] of [
      [meta, 3], [meta, 5], [{ ...meta, dimensions: 1.5 }, 4], [{ ...meta, names: 'ab' }, 4], [{ ...meta, model: 1 }, 4], [null, 4], [[], 4],
    ] as [unknown, number][]) expect(() => vectorsOf(given, new ArrayBuffer(bytes)), JSON.stringify(given)).toThrow(/vectors/)
  })
})

/** A model's Worker, which answers only when told. */
class Fake implements ModelWorker {
  asked: EmbedAsked[] = []
  onmessage: ((event: { data: EmbedAnswered }) => void) | null = null
  onerror: ((event: { message?: string }) => void) | null = null
  postMessage(message: EmbedAsked) { this.asked.push(message) }
  answer(data: EmbedAnswered) { this.onmessage?.({ data }) }
}

describe('the model in its Worker', () => {
  it('answers each text by its own id, in whatever order the answers come', async () => {
    const worker = new Fake()
    const embed = embedIn(worker)
    const [a, b] = [embed('cat'), embed('dog')]
    expect(worker.asked).toEqual([{ id: 0, text: 'cat' }, { id: 1, text: 'dog' }])
    worker.answer({ id: 1, vector: [2] })
    worker.answer({ id: 0, vector: [1] })
    // One it never asked, or asked and was answered, is passed over.
    worker.answer({ id: 0, vector: [9] })
    worker.answer({ id: 7, vector: [9] })
    expect([await a, await b]).toEqual([[1], [2]])
  })
  it('rejects the one it failed, and goes on', async () => {
    const worker = new Fake()
    const embed = embedIn(worker)
    const failed = embed('cat')
    worker.answer({ id: 0, error: 'no' })
    await expect(failed).rejects.toThrow('no')
    const next = embed('dog')
    worker.answer({ id: 1, vector: [1] })
    expect(await next).toEqual([1])
  })
  it('gives up a text it has no answer for in time, once the model has answered, and every one after', async () => {
    vi.useFakeTimers()
    try {
      const worker = new Fake()
      const embed = embedIn(worker, 1000)
      // The first waits as long as the model takes to download.
      const answered = embed('a')
      await vi.advanceTimersByTimeAsync(10_000)
      worker.answer({ id: 0, vector: [1] })
      expect(await answered).toEqual([1])
      const silent = embed('b')
      const failed = expect(silent).rejects.toThrow(/no answer in 1 s/)
      await vi.advanceTimersByTimeAsync(999)
      worker.answer({ id: 7, vector: [9] })
      await vi.advanceTimersByTimeAsync(1)
      await failed
      await expect(embed('c')).rejects.toThrow(/no answer/)
      // An answer that comes too late is passed over.
      worker.answer({ id: 1, vector: [2] })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
  it('rejects all it waits for, and all it is asked after, where the Worker fails', async () => {
    const worker = new Fake()
    const embed = embedIn(worker)
    const waiting = [embed('a'), embed('b')]
    worker.onerror?.({ message: 'gone' })
    for (const it of waiting) await expect(it).rejects.toThrow(/icon model stopped: gone/)
    await expect(embed('c')).rejects.toThrow(/icon model stopped/)
    expect(worker.asked).toHaveLength(2)
  })
})
