import type { Fragment } from './api'
import type { Cell } from './database'

/*
 * Large values, such as an embedding's 1,536 numbers, collapsed to a chip that expands (#195). By size alone, so nothing
 * is guessed: a list of more than NUMBERS_OVER numbers, or more than ITEMS_OVER items of any kind. Called an embedding
 * only where something real says the property is a vector: here, the model's declaration of it (Drivine's vector index on
 * the property, `vector` in the catalog); never a list's shape or a property's name.
 */

/** More numbers than this in a list, and it is collapsed: a short list of numbers still reads well inline. */
export const NUMBERS_OVER = 32
/** More items of any kind than this in a list, and it is collapsed. */
export const ITEMS_OVER = 64

/** A list collapsed: how many items it has, whether all are numbers, and, where the model says so, that it is a vector. */
export interface Collapsed {
  readonly count: number
  readonly numbers: boolean
  readonly vector: boolean
}

const collapse = (count: number, numbers: boolean): Omit<Collapsed, 'vector'> | null =>
  (numbers && count > NUMBERS_OVER) || count > ITEMS_OVER ? { count, numbers } : null

/** A value as the graph gives it (a node's property), collapsed where it is a large list; else null. */
export function collapsedValue(value: unknown, vector = false): Collapsed | null {
  if (!Array.isArray(value)) return null
  const shape = collapse(value.length, value.length > 0 && value.every(v => typeof v === 'number'))
  return shape ? { ...shape, vector: vector && shape.numbers } : null
}

/** A cell of a result, collapsed where it is a large list; else null. A cell names no property, so it is no vector here. */
export function collapsedCell(cell: Cell): Collapsed | null {
  if (cell.kind !== 'list') return null
  const numbers = cell.items.length > 0 && cell.items.every(item => item.kind === 'value' && typeof item.value === 'number')
  const shape = collapse(cell.items.length, numbers)
  return shape ? { ...shape, vector: false } : null
}

/** Whether a list or a map of a row, not collapsed itself, holds a list that is, at any depth: its text shows only the chip. */
export function holdsCollapsed(cell: Cell): boolean {
  const inner = cell.kind === 'list' ? cell.items : cell.kind === 'map' ? cell.entries.map(e => e.value) : []
  return inner.some(item => collapsedCell(item) !== null || holdsCollapsed(item))
}

/** Whether a list or a map of plain values, not collapsed itself, holds a list that is, at any depth (a property's value). */
export function holdsLarge(value: unknown): boolean {
  const inner = Array.isArray(value) ? value : value !== null && typeof value === 'object' ? Object.values(value) : []
  return inner.some(item => collapsedValue(item) !== null || holdsLarge(item))
}

/** A plain value as its JSON, but for each large list in it, which is its chip: `{"v":[1536 numbers]}`. */
export function heldText(value: unknown): string {
  if (Array.isArray(value)) {
    const collapsed = collapsedValue(value)
    return collapsed ? chipText(collapsed) : `[${value.map(heldText).join(',')}]`
  }
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}:${heldText(v)}`).join(',')}}`
  return JSON.stringify(value) ?? String(value)
}

/** A collapsed list's chip: `[embedding · 1536 dims]` where the model says it is a vector, `[1536 numbers]`, `[200 items]`. */
export const chipText = (collapsed: Collapsed): string =>
  collapsed.vector ? `[embedding · ${collapsed.count} dims]` : `[${collapsed.count} ${collapsed.numbers ? 'numbers' : 'items'}]`

/**
 * Whether the model declares a node's property a vector: each fragment whose labels the node carries, which takes in
 * the fragment a node was loaded as, as the Canvas loads it, and a node from Cypher alike, whose `fragment` is only its
 * first label (`graphOf`), so is never matched as a fragment's name. A fragment with no labels names no node. The
 * property is matched by the name it is stored under, which a node's properties are keyed by, never its declared name:
 * that may be another property's stored name.
 */
export function vectorProperty(fragments: readonly Fragment[], node: { labels: readonly string[] }, key: string): boolean {
  // One the code no longer declares (removed) declares nothing.
  const own = fragments.filter(f => !f.removed && f.labels.length > 0 && f.labels.every(l => node.labels.includes(l)))
  return own.some(f => f.properties.some(p => p.vector !== undefined && p.stored === key))
}
