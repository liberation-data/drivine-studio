/*
 * What a label's words say of its icon, and what is kept of icons: of no file or model, so a page has it too (#78).
 */

/**
 * An icon for each label, from Lucide's set: the one chosen for it in the studio; else the one a short list of common
 * words gives, with the person's own words added in Settings; else the one a small local model finds nearest the
 * label's words, when it is near enough. A label the model is unsure of gets none, as a wrong icon reads worse than a
 * plain node.
 */
export interface LabelIcon {
  /** A Lucide icon's name, or null for none. */
  icon: string | null
  source: 'chosen' | 'common' | 'nearest' | 'none'
  /** How near the label the model found the icon, from -1 to 1: only for `nearest`. */
  score?: number
}

/** Below this, the nearest icon was as often wrong as right, in a test of sixty labels; above it, four in five right. */
export const NEAREST = 0.45

/** Words that say how a class is used, not what it is: `ChunkNode` is a chunk. */
const NOISE = new Set(['node', 'fragment', 'view', 'sample', 'core', 'element', 'entity', 'model', 'record', 'item'])

/**
 * Common words and their icons, which a general model gets wrong: Order is a sort order to it, Note a note in music,
 * Project a projector. A label's whole words are looked up first, then each from the last.
 */
export const COMMON: Record<string, string> = {
  person: 'user', user: 'user', people: 'users', customer: 'user', member: 'user', account: 'user',
  author: 'user-pen', actor: 'user-round', team: 'users', group: 'users', membership: 'users', role: 'shield-user',
  permission: 'key-round', organization: 'building', organisation: 'building', company: 'building',
  issue: 'circle-dot', bug: 'circle-dot', project: 'folder-kanban', task: 'list-todo', todo: 'list-todo',
  note: 'sticky-note', doc: 'file-text', document: 'file-text', file: 'file', article: 'newspaper', post: 'newspaper',
  paper: 'file-text', book: 'book-open', chunk: 'layers', movie: 'clapperboard', film: 'film', video: 'video',
  image: 'image', photo: 'image', product: 'package', order: 'shopping-cart', invoice: 'receipt',
  payment: 'credit-card', country: 'flag', location: 'map-pin', place: 'map-pin', address: 'map-pinned',
  city: 'landmark', email: 'mail', mail: 'mail', message: 'message-square', comment: 'message-circle',
  event: 'calendar', meeting: 'calendar-clock', skill: 'award', server: 'server', database: 'database',
  tag: 'tag', label: 'tag', topic: 'hash', commit: 'git-commit-horizontal', repository: 'folder-git-2',
  repo: 'folder-git-2', branch: 'git-branch', vehicle: 'car', car: 'car', animal: 'dog', recipe: 'chef-hat',
  ingredient: 'apple', link: 'link', url: 'link', notification: 'bell', ticket: 'ticket', store: 'store',
  shop: 'store', wallet: 'wallet', bank: 'landmark', course: 'graduation-cap', job: 'briefcase',
  embedding: 'sparkles', vector: 'sparkles', concept: 'brain', network: 'network', content: 'file-text',
  persona: 'venetian-mask',
}

/**
 * Icons of one particular thing, which the model picks for a label that is only like it: Patient and Drug a cigarette,
 * Disease a rat, Plan a phone, Category a cat. One of them is taken only for a label that names it, as `Cigarette` or
 * `PhoneNumber`; for any other label the next nearest icon is, if it is near enough. Add to it when a label gets one
 * of these: `npm run test:icons` says what a change does to the labels it checks.
 */
export const ONLY_BY_NAME: ReadonlySet<string> = new Set([
  'bell-dot', 'cat', 'cigarette', 'circle-fading-play', 'diamond-percent', 'focus', 'mail', 'phone', 'rat', 'satellite',
])

/**
 * Whether the label's words allow the icon: any icon, unless it is ONLY_BY_NAME, or on the person's own list beside it,
 * and none of its words are said.
 */
export function allows(said: string[], icon: string, own: readonly string[] = []): boolean {
  return !(ONLY_BY_NAME.has(icon) || own.includes(icon)) || icon.split('-').some(it => said.includes(it))
}

/**
 * A label's words, lowercased, without those that say how it is used, and without bare numbers: `SampleDocNode` gives
 * `doc`, and `Address2` gives `address`. Letters are any script's, so `Größe` is a word, not two.
 */
export function words(label: string): string[] {
  const all = label
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2')
    .replace(/(\p{L})(\p{N})/gu, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .map(it => it.toLowerCase())
    .filter(it => it !== '')
  const meaningful = all.filter(it => !NOISE.has(it) && !/^\p{N}+$/u.test(it))
  return meaningful.length ? meaningful : all
}

/** The icon of the common word a label's words name, from the person's own words or COMMON. */
export function common(label: string, own: Readonly<Record<string, string>> = {}): string | undefined {
  return commonWord(label, own)?.icon
}

/**
 * The common word a label's words name, the whole of them first, then each from the last; and its icon, and whether
 * the word is the person's own. Their own word comes before COMMON's, so a word of theirs can give COMMON's another icon.
 */
export function commonWord(label: string, own: Readonly<Record<string, string>> = {}): { word: string; icon: string; own: boolean } | undefined {
  const found = words(label)
  // Only the lists' own words: an object's own `constructor` is no label's icon.
  const look = (word: string) =>
    Object.hasOwn(own, word) ? { word, icon: own[word]!, own: true }
      : Object.hasOwn(COMMON, word) ? { word, icon: COMMON[word]!, own: false }
        : undefined
  return look(found.join('')) ?? [...found].reverse().map(look).find(it => it !== undefined)
}

/**
 * A word for the person's own list, as a label's words are looked up: `Work History` and `WorkHistory` are both
 * `workhistory`, and `ChunkNode` is `chunk`, as the label ChunkNode is looked up. Empty for a text with no word.
 */
export const wordOf = (text: string): string => words(text).join('')

/**
 * What the studio keeps of icons, in icons.json in its home: the icons chosen for labels, by label, null for none; and
 * the person's own common words and icons taken only by name, added to COMMON and ONLY_BY_NAME. A file from before the
 * lists has only `labels`.
 */
export interface IconsFile {
  labels: Record<string, string | null>
  words: Record<string, string>
  onlyByName: string[]
}
