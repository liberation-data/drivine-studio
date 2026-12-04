import { allows, words } from '../server/icons/words'
import { rankTo } from '../server/icons/rank'
import type { Pick, Vectors } from '../server/icons/rank'

/*
 * The icon model in a page (#78): the icons nearest a label's words, as the server finds them, by a model the page loads
 * once it is drawn. Until it has, and where it isn't loaded at all, labels get the common words' icons alone.
 */

/** A text as a unit vector, as the icons' vectors were made. */
export type Embed = (text: string) => Promise<number[]>

/** The `count` icons nearest a label's words, nearest first, of those its words allow; `own` as onlyByName. */
export type Nearest = (label: string, count: number, own?: readonly string[]) => Promise<Pick[]>

/** As the server's nearestFew: none for a label of no words. */
export const nearestBy = (embed: Embed, vectors: Vectors): Nearest => async (label, count, own = []) => {
  const said = words(label)
  if (!said.length) return []
  const query = await embed(said.join(' '))
  return rankTo(query, vectors, icon => allows(said, icon, own), count)
}

/** The vectors from their two files, refused where the one doesn't hold what the other says. */
export function vectorsOf(meta: unknown, bytes: ArrayBuffer): Vectors {
  const it = meta as Partial<Vectors> | null
  if (!it || typeof it.model !== 'string' || !Number.isInteger(it.dimensions) || !Array.isArray(it.names)
    || bytes.byteLength !== it.names.length * it.dimensions!) {
    throw new Error("The icons' vectors aren't what they should be.")
  }
  return { model: it.model, dimensions: it.dimensions!, names: it.names, values: new Int8Array(bytes) }
}

/** What a browser says of its connection, where it says anything (Chromium's NetworkInformation). */
export interface Connection {
  saveData?: boolean
  effectiveType?: string
  type?: string
}

/**
 * Whether the model, tens of megabytes, may be downloaded: not where the person asks to save data, nor on a slow
 * connection or a phone's, which may be paid for by the megabyte. A browser that says nothing of it may.
 */
export const mayLoad = (connection: Connection | undefined): boolean =>
  !connection?.saveData && !['slow-2g', '2g'].includes(connection?.effectiveType ?? '') && connection?.type !== 'cellular'

/** What the model's Worker is asked, and what it answers. */
export interface EmbedAsked { id: number; text: string }
export type EmbedAnswered = { id: number; vector: number[] } | { id: number; error: string }

/** The part of a Worker the page's model is reached by, which a test gives its own of. */
export interface ModelWorker {
  postMessage(message: EmbedAsked): void
  onmessage: ((event: { data: EmbedAnswered }) => void) | null
  onerror: ((event: { message?: string }) => void) | null
}

/**
 * How long a text waits for its vector, once the model has answered one, before it is given up: a Worker gone without a
 * word would otherwise leave every icon asked with it unanswered, common words' too. Before that, the model may still be
 * downloading on a slow connection, which a Worker that fails says.
 */
export const EMBED_WAIT = 60_000

/** Embed by the model in its Worker: each text asked once, its answer by its id; a Worker that fails fails them all. */
export function embedIn(worker: ModelWorker, wait: number = EMBED_WAIT): Embed {
  const waiting = new Map<number, { resolve: (vector: number[]) => void; reject: (e: Error) => void }>()
  let next = 0
  let failed: Error | undefined
  let loaded = false
  worker.onmessage = ({ data }) => {
    const it = waiting.get(data.id)
    if (!it) return
    waiting.delete(data.id)
    if ('error' in data) return it.reject(new Error(data.error))
    loaded = true
    it.resolve(data.vector)
  }
  worker.onerror = event => {
    failed = new Error(`The icon model stopped: ${event.message ?? 'its Worker failed'}`)
    for (const it of waiting.values()) it.reject(failed)
    waiting.clear()
  }
  return text => new Promise((resolve, reject) => {
    if (failed) return reject(failed)
    const id = next++
    const timer = loaded ? setTimeout(() => {
      if (!waiting.delete(id)) return
      failed = new Error(`The icon model gave no answer in ${wait / 1000} s.`)
      reject(failed)
    }, wait) : undefined
    const done = () => clearTimeout(timer)
    waiting.set(id, { resolve: vector => (done(), resolve(vector)), reject: e => (done(), reject(e)) })
    worker.postMessage({ id, text })
  })
}
