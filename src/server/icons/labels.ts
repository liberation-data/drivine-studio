import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readHomeFile, serially, writeHomeFile } from '../home'
import { runsHosted } from '../hosted'
import { NEAREST, COMMON, ONLY_BY_NAME, allows, words, common, commonWord, wordOf } from './words'
import type { LabelIcon, IconsFile } from './words'
import { nearestTo, rankTo } from './rank'
import { FornaxClient } from '../fornax/client'
import type { Pick, Vectors } from './rank'

export { NEAREST, COMMON, ONLY_BY_NAME, allows, words, common, commonWord, wordOf }
export type { LabelIcon, IconsFile }
export { nearestTo, rankTo }
export type { Pick, Vectors }

// The studio's icons file

const FILE = 'icons.json'

/** A record read from the file, with no prototype, so a label such as `__proto__` is a key like any other. */
function recordOf<T>(value: unknown, takes: (it: unknown) => it is T): Record<string, T> {
  const record: Record<string, T> = Object.create(null)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return record
  for (const [key, it] of Object.entries(value)) if (takes(it)) record[key] = it
  return record
}

/** The studio's icons file, as it is now: empty lists where it is not there yet, or has none of them. */
export async function iconsFile(): Promise<IconsFile> {
  const file = await readHomeFile<Record<string, unknown>>(FILE)
  return {
    labels: recordOf(file?.labels, (it): it is string | null => it === null || typeof it === 'string'),
    words: recordOf(file?.words, (it): it is string => typeof it === 'string'),
    onlyByName: Array.isArray(file?.onlyByName) ? file.onlyByName.filter((it): it is string => typeof it === 'string') : [],
  }
}

/** Changes the icons file, once every change before it has finished, so two at once cannot each lose the other's. */
function change(edit: (file: IconsFile) => void): Promise<void> {
  return serially(async () => {
    const file = await iconsFile()
    edit(file)
    await writeHomeFile(FILE, file)
  })
}

/** The icons chosen in the studio, by label, kept in its home: null for a label chosen to have none. */
export async function chosen(): Promise<Record<string, string | null>> {
  return (await iconsFile()).labels
}

/** Chooses a label's icon, or none with null; undefined forgets the choice, so the label's icon is found again. */
export function choose(label: string, icon: string | null | undefined): Promise<void> {
  return change(file => {
    if (icon === undefined) delete file.labels[label]
    else file.labels[label] = icon
  })
}

/** Gives a word of the person's own its icon, or with undefined takes the word off their list. */
export function chooseWord(word: string, icon: string | undefined): Promise<void> {
  return change(file => {
    if (icon === undefined) delete file.words[word]
    else file.words[word] = icon
  })
}

/** Puts an icon on the person's own list of icons taken only by name, or takes it off. */
export function takeOnlyByName(icon: string, listed: boolean): Promise<void> {
  return change(file => {
    const rest = file.onlyByName.filter(it => it !== icon)
    file.onlyByName = listed ? [...rest, icon].sort() : rest
  })
}

// The nearest icon

let vectors: Vectors | undefined
function iconVectors(): Vectors {
  if (!vectors) {
    const dir = join(process.cwd(), 'src', 'server', 'icons')
    const meta = JSON.parse(readFileSync(join(dir, 'icon-vectors.json'), 'utf8')) as Omit<Vectors, 'values'>
    const bytes = readFileSync(join(dir, 'icon-vectors.bin'))
    vectors = { ...meta, values: new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) }
  }
  return vectors
}

/** A text as a unit vector, as the icons' vectors were made. */
export type Embed = (text: string) => Promise<number[]>

/** How long the studio goes without a model it couldn't have before it looks again, as a Fornax4j server may have started. */
export const RETRY = 60_000

/** The icons' model as Fornax4j's catalogue names it: all-MiniLM-L6-v2, the model icon-vectors.json names, mean pooled. */
export const FORNAX_MODEL = 'all-minilm-l6-v2'

/**
 * The model, through the shared Fornax4j server this user's apps share (#272): joined on first use or as the Cypher
 * window opens (/api/icons/warm, #83), read-only, never started, installed or given the model by the studio. Null when
 * there is no server to join, or it can't run the model: labels then get the common words' icons alone, until RETRY
 * has passed. Once joined, the client finds the server again by itself when it restarts; a call that fails then fails
 * the icons of the labels asked in it alone (one call for a turn's labels, {@link batched}).
 * Hosted, always null, without a word on stderr: a hosted studio asks nothing of the machine it runs on (#265), so it
 * never looks for a server, and labels get their chosen and common-word icons alone.
 * On globalThis, as Next may give each route its own copy of this module.
 */
const shared = globalThis as typeof globalThis & { drivineStudioEmbed?: { model: Promise<Embed | null>; failed?: number } }
export function embedder(load: () => Promise<Embed> = loadModel, now: number = Date.now()): Promise<Embed | null> {
  if (runsHosted()) return Promise.resolve(null)
  const failed = shared.drivineStudioEmbed?.failed
  if (failed !== undefined && now - failed >= RETRY) shared.drivineStudioEmbed = undefined
  if (!shared.drivineStudioEmbed) {
    const loading: { model: Promise<Embed | null>; failed?: number } = { model: Promise.resolve(null) }
    loading.model = load().catch((e: unknown) => {
      loading.failed = now
      process.stderr.write(`Drivine Studio: no model to find labels' icons with: ${e instanceof Error ? e.message : String(e)}\n`)
      return null
    })
    shared.drivineStudioEmbed = loading
  }
  return shared.drivineStudioEmbed.model
}

/** The studio's one client of the shared server, on globalThis as the model is. */
const client = globalThis as typeof globalThis & { drivineStudioFornax?: FornaxClient }

/**
 * The model on Fornax4j, its first call checking that the server runs and can run it. Texts asked for in the same
 * turn go in one call, so a page of labels costs one proof and one request, not one each.
 */
async function loadModel(): Promise<Embed> {
  const fornax = (client.drivineStudioFornax ??= new FornaxClient())
  const [probe] = await fornax.embed(FORNAX_MODEL, ['icon'])
  if (probe?.length !== iconVectors().dimensions) {
    throw new Error(`Fornax4j's ${FORNAX_MODEL} gives vectors of ${probe?.length} dimensions, not the icons' ${iconVectors().dimensions}`)
  }
  return batched(texts => fornax.embed(FORNAX_MODEL, texts))
}

/**
 * An Embed that asks `embedAll` once for every text asked for before the next turn of the event loop: each caller gets
 * its own vector, or the batch's failure.
 */
export function batched(embedAll: (texts: string[]) => Promise<number[][]>): Embed {
  let waiting: { text: string; done: (v: number[]) => void; failed: (e: unknown) => void }[] = []
  return text =>
    new Promise<number[]>((done, failed) => {
      if (!waiting.length) {
        setImmediate(() => {
          const batch = waiting
          waiting = []
          embedAll(batch.map(it => it.text)).then(
            vectors => batch.forEach((it, i) => (vectors[i] ? it.done(vectors[i]) : it.failed(new Error('no vector for a label')))),
            (e: unknown) => batch.forEach(it => it.failed(e)),
          )
        })
      }
      waiting.push({ text, done, failed })
    })
}

/** How many of the model's nearest icons are shown for a label: enough to choose from with a click. */
export const PICKS = 5

/**
 * The icons whose words are nearest the label's, nearest first, of those its words allow; none when there is no model
 * or no word. `own` is the person's own list of icons taken only by name.
 */
export async function nearestFew(label: string, count: number, embed: Embed | null = null, own: readonly string[] = []): Promise<Pick[]> {
  const said = words(label)
  if (!said.length) return []
  const model = embed ?? (await embedder())
  if (!model) return []
  const query = await model(said.join(' '))
  return rankTo(query, iconVectors(), icon => allows(said, icon, own), count)
}

/** The icon whose words are nearest the label's, and how near, or undefined when there is no model or no word. */
export async function nearest(label: string, embed: Embed | null = null, own: readonly string[] = []): Promise<Pick | undefined> {
  return (await nearestFew(label, 1, embed, own))[0]
}

const rounded = (score: number) => Math.round(score * 1000) / 1000

/**
 * A label's icon from what the file holds: chosen, else a common word's, else the nearest when it is near enough.
 * `near` asks the model only when it comes to that, as most labels never need it.
 */
async function iconOf(label: string, file: IconsFile, near: () => Promise<Pick | undefined>): Promise<LabelIcon> {
  if (Object.hasOwn(file.labels, label)) return { icon: file.labels[label] ?? null, source: 'chosen' }
  const word = common(label, file.words)
  if (word) return { icon: word, source: 'common' }
  // A label the model fails on gets none, rather than costing the labels asked with it theirs.
  const found = await near().catch(() => undefined)
  return found && found.score >= NEAREST
    ? { icon: found.icon, source: 'nearest', score: rounded(found.score) }
    : { icon: null, source: 'none', ...(found ? { score: rounded(found.score) } : {}) }
}

/** The icon of each label, as LabelIcon says it is found; by the model given, or the studio's own. */
export async function iconsOf(labels: string[], embed: Embed | null = null): Promise<Record<string, LabelIcon>> {
  const file = await iconsFile()
  const found: Record<string, LabelIcon> = Object.create(null)
  // All at once, so the labels the model is asked about go to it in one call; kept in the order asked.
  const asked = [...new Set(labels)]
  const icons = await Promise.all(asked.map(label => iconOf(label, file, () => nearest(label, embed, file.onlyByName))))
  asked.forEach((label, i) => (found[label] = icons[i]!))
  return found
}

/** A label's icon, and why: the common word it was found from, and the model's nearest icons whatever it was found from. */
export interface Explained extends LabelIcon {
  /** The word of the label that gave the icon, and whether it is the person's own: only for `common`. */
  word?: string
  own?: boolean
  /** The model's nearest icons that the label's words allow, nearest first: none without a model. */
  picks: Pick[]
}

/**
 * Each label's icon and why, for Settings to show: as iconsOf finds it, with the model's `count` nearest icons beside
 * it, so a label with none, or the wrong one, is given a better with a click.
 */
export async function explain(labels: string[], count: number = PICKS, embed: Embed | null = null): Promise<Record<string, Explained>> {
  const file = await iconsFile()
  const found: Record<string, Explained> = Object.create(null)
  // All at once, so the model is asked about them in one call; kept in the order asked.
  const asked = [...new Set(labels)]
  const explained = await Promise.all(
    asked.map(async (label): Promise<Explained> => {
      // Asked once, for the picks and the icon alike; a model that fails gives neither.
      const near = await nearestFew(label, count, embed, file.onlyByName).catch(() => [])
      const icon = await iconOf(label, file, async () => near[0])
      const word = icon.source === 'common' ? commonWord(label, file.words) : undefined
      return { ...icon, ...(word ? { word: word.word, own: word.own } : {}), picks: near.map(it => ({ icon: it.icon, score: rounded(it.score) })) }
    }),
  )
  asked.forEach((label, i) => (found[label] = explained[i]!))
  return found
}
