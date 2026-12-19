// What the 3D graph decides without drawing: when it is offered, where it opens, and what stays solid.
import type { GraphEdge, GraphNode } from './api'

/**
 * The most nodes 3D draws. It reads well on a small graph, where every node can carry its label; past a few hundred it
 * is a hairball seen from more sides, and the 2D layout reads better.
 */
export const MAX_3D_NODES = 300

export type Depth = '2d' | '3d'

/** Whether a graph is small enough to draw in 3D. */
export const fits3D = (nodes: number): boolean => nodes <= MAX_3D_NODES

/** What is drawn: 3D only when it is chosen and the graph fits. The choice itself is kept, for the next small graph. */
export const shownDepth = (chosen: Depth, nodes: number): Depth => (chosen === '3d' && fits3D(nodes) ? '3d' : '2d')

type Ends = Pick<GraphEdge, 'from' | 'to'>

/** How many relationships each node has, a loop counted once. */
export function degrees(edges: readonly Ends[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const { from, to } of edges) {
    counts.set(from, (counts.get(from) ?? 0) + 1)
    if (to !== from) counts.set(to, (counts.get(to) ?? 0) + 1)
  }
  return counts
}

/** The node the view opens on: the one with most relationships, the first such in the graph's order. */
export function hubOf(nodes: readonly Pick<GraphNode, 'id'>[], edges: readonly Ends[]): string | undefined {
  const counts = degrees(edges)
  let best: string | undefined
  let most = -1
  for (const { id } of nodes) {
    const count = counts.get(id) ?? 0
    if (count > most) {
      best = id
      most = count
    }
  }
  return best
}

/** A node and those it shares a relationship with, either way. */
export function focusSetOf(id: string, edges: readonly Ends[]): Set<string> {
  const near = new Set([id])
  for (const { from, to } of edges) {
    if (from === id) near.add(to)
    if (to === id) near.add(from)
  }
  return near
}

/**
 * The nodes drawn solid; the rest fade. A node is solid when its fragment is shown in the legend and, with a node in
 * focus, it is that node or one of its neighbours.
 */
export function litOf(nodes: readonly Pick<GraphNode, 'id' | 'fragment'>[], edges: readonly Ends[], focus: string | null, hidden: ReadonlySet<string>): Set<string> {
  const near = focus === null ? null : focusSetOf(focus, edges)
  return new Set(nodes.filter(n => !hidden.has(n.fragment) && (!near || near.has(n.id))).map(n => n.id))
}

/** A relationship is solid when both its ends are. */
export const edgeLit = (edge: Ends, lit: ReadonlySet<string>): boolean => lit.has(edge.from) && lit.has(edge.to)

export interface LegendEntry {
  readonly fragment: string
  readonly count: number
}

/** Each fragment the graph has nodes of, in the catalogue's order, with how many. */
export function legendOf(nodes: readonly Pick<GraphNode, 'fragment'>[], fragments: readonly string[]): LegendEntry[] {
  const counts = new Map<string, number>()
  for (const { fragment } of nodes) counts.set(fragment, (counts.get(fragment) ?? 0) + 1)
  const ordered = [...fragments.filter(f => counts.has(f)), ...[...counts.keys()].filter(f => !fragments.includes(f))]
  return ordered.map(fragment => ({ fragment, count: counts.get(fragment)! }))
}

/** The legend's own checkbox: every fragment shown, none, or some. */
export function shownOf(entries: readonly LegendEntry[], hidden: ReadonlySet<string>): 'all' | 'none' | 'some' {
  const off = entries.filter(e => hidden.has(e.fragment)).length
  return off === 0 ? 'all' : off === entries.length ? 'none' : 'some'
}

/** One fragment shown or hidden. */
export function toggled(hidden: ReadonlySet<string>, fragment: string, shown: boolean): Set<string> {
  const next = new Set(hidden)
  if (shown) next.delete(fragment)
  else next.add(fragment)
  return next
}

/** A caption short enough to sit under a node. */
export const clip = (text: string, most = 24): string => (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text)

/** What a key does to the view. */
export type KeyAction =
  | { readonly kind: 'turn' | 'pan'; readonly h: number; readonly v: number }
  | { readonly kind: 'zoom'; readonly factor: number }
  | { readonly kind: 'fit' | 'all' | 'fly' }

/** How far one press of + or − brings the view in or takes it out. */
const ZOOM_STEP = 0.85

/**
 * What a key pressed on the view does, or null for one it leaves alone. With ⌘, Ctrl or ⌥ held a key is the app's or
 * the browser's, not the view's: ⌘0, ⌘+ and ⌘− set Desk's text size, and ⌘← goes back.
 */
export function keyAction(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>): KeyAction | null {
  if (event.metaKey || event.ctrlKey || event.altKey) return null
  const step = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[event.key]
  if (step) return { kind: event.shiftKey ? 'pan' : 'turn', h: step[0], v: step[1] }
  if (event.key === '+' || event.key === '=') return { kind: 'zoom', factor: ZOOM_STEP }
  if (event.key === '-' || event.key === '_') return { kind: 'zoom', factor: 1 / ZOOM_STEP }
  if (event.key === '0') return { kind: 'fit' }
  if (event.key === 'Escape') return { kind: 'all' }
  if (event.key === 'Enter') return { kind: 'fly' }
  return null
}

/** What the view knows of the reader's attention: the node chosen, the one under the pointer, the one in focus. */
export interface Attention {
  readonly chosen: string | null
  readonly hovered: string | null
  readonly focus: string | null
}

/**
 * The order names are given room in: the node chosen, then the one under the pointer, then the focus node's
 * neighbours, then every other node, those with most relationships first. Ties keep the graph's order.
 */
export function namePriority(ids: readonly string[], edges: readonly Ends[], attention: Attention): string[] {
  const counts = degrees(edges)
  const near = attention.focus === null ? new Set<string>() : focusSetOf(attention.focus, edges)
  const rank = (id: string) => (id === attention.chosen ? 0 : id === attention.hovered ? 1 : near.has(id) ? 2 : 3)
  return ids
    .map((id, i) => ({ id, i, rank: rank(id), degree: counts.get(id) ?? 0 }))
    .sort((a, b) => a.rank - b.rank || b.degree - a.degree || a.i - b.i)
    .map(({ id }) => id)
}

/**
 * A box on screen, in pixels, from its middle: a name's, or an obstacle's, such as a node's shape, which a name must
 * not cover but which is drawn whatever happens. A box never clashes with another of the same node's.
 */
export interface NameBox {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly obstacle?: boolean
}

/** Whether two boxes overlap, with `gap` pixels kept clear between them. */
export const overlaps = (a: NameBox, b: NameBox, gap = 0): boolean =>
  Math.abs(a.x - b.x) * 2 < a.width + b.width + gap * 2 && Math.abs(a.y - b.y) * 2 < a.height + b.height + gap * 2

/**
 * The names shown: taken in the order given, each kept unless its box would overlap one kept before it, or an obstacle
 * given before it, of another node. A box is checked only against those in the cells of a coarse grid it touches, so a
 * frame stays cheap. With `screen`, a box is gridded only where it is on screen: a node close to the view has a box
 * many screens wide, and gridding all of it took Firefox seconds a frame.
 */
export function uncrowded(
  boxes: readonly NameBox[],
  gap = 2,
  cell = 64,
  screen?: { readonly width: number; readonly height: number },
): Set<string> {
  const kept = new Set<string>()
  // Cells by number, not by a string made of the two: a string a cell a frame was the garbage that slowed Firefox.
  const grid = new Map<number, NameBox[]>()
  const across = screen ? Math.ceil(screen.width / cell) : Infinity
  const down = screen ? Math.ceil(screen.height / cell) : Infinity
  const least = screen ? -1 : -Infinity
  const cellsOf = (b: NameBox) => {
    const keys: number[] = []
    const x0 = Math.max(least, Math.floor((b.x - b.width / 2 - gap) / cell))
    const x1 = Math.min(across, Math.floor((b.x + b.width / 2 + gap) / cell))
    const y0 = Math.max(least, Math.floor((b.y - b.height / 2 - gap) / cell))
    const y1 = Math.min(down, Math.floor((b.y + b.height / 2 + gap) / cell))
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) keys.push(x * 65536 + y)
    return keys
  }
  for (const box of boxes) {
    const keys = cellsOf(box)
    if (!box.obstacle) {
      if (keys.some(k => grid.get(k)?.some(other => other.id !== box.id && overlaps(box, other, gap)))) continue
      kept.add(box.id)
    }
    for (const k of keys) {
      const list = grid.get(k)
      if (list) list.push(box)
      else grid.set(k, [box])
    }
  }
  return kept
}

interface Point { readonly x: number; readonly y: number; readonly z: number }

/** The nearest a fit brings the camera to what it looks at, as the view's opening on a node keeps it: a few nodes stay small. */
export const NEAREST_3D = 60

/**
 * Where the camera goes to be `factor` times nearer what it looks at, along the same line, but no nearer than
 * `nearest`, unless it was nearer already, when it stays put.
 */
export function nearer(target: Point, at: Point, factor: number, nearest = NEAREST_3D): Point {
  const distance = Math.hypot(at.x - target.x, at.y - target.y, at.z - target.z)
  if (distance === 0) return { x: at.x, y: at.y, z: at.z }
  const keep = Math.max(distance / factor, Math.min(distance, nearest)) / distance
  return { x: target.x + (at.x - target.x) * keep, y: target.y + (at.y - target.y) * keep, z: target.z + (at.z - target.z) * keep }
}
