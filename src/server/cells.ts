import type { Cell, CypherGraph, CypherNode, CypherRelationship } from '../studio/database'
import { WHOLE } from './sqlCypher'

/** What a database's client gives that is its own: told from a plain value by the client alone, so given by it. */
export interface Client {
  /** A node, a relationship or a path of the client's, or nothing where it is none. */
  cell(value: unknown, cells: Cells): Cell | undefined
  /** A whole number of the client's, or nothing where it is none. */
  scalar(value: unknown): Cell | undefined
  /** What kind of value of the client's it is, for one shown as its text. */
  type(value: unknown): string | undefined
}

/**
 * Turns what a database gives back into cells the browser can show, and gathers the nodes and relationships among
 * them into a graph. Neo4j, Memgraph and Neptune answer over Bolt, with the driver's own types; FalkorDB's client
 * gives plain objects of its own shapes. On Postgres and Oracle, the Cypher compiled to SQL gives JSON, a node, a
 * relationship or a path marked as one: see sqlCypher.
 */
export class Cells {
  private readonly nodes = new Map<string, CypherNode>()
  private readonly relationships = new Map<string, CypherRelationship>()

  constructor(
    private readonly engine: 'bolt' | 'falkordb' | 'sql',
    private readonly client?: Client,
  ) {}

  cell(value: unknown): Cell {
    if (value === null || value === undefined) return { kind: 'null' }
    const known = this.client?.cell(value, this)
    if (known) return known
    if (this.engine === 'falkordb' && typeof value === 'object') {
      const shaped = value as Record<string, unknown>
      if (Array.isArray(shaped.labels) && 'properties' in shaped && 'id' in shaped) {
        return { kind: 'node', node: this.node(String(shaped.id), shaped.labels as string[], shaped.properties as Record<string, unknown>) }
      }
      if ('relationshipType' in shaped && 'sourceId' in shaped && 'destinationId' in shaped) {
        return {
          kind: 'relationship',
          relationship: this.relationship(
            String(shaped.id), String(shaped.relationshipType), String(shaped.sourceId), String(shaped.destinationId),
            shaped.properties as Record<string, unknown>,
          ),
        }
      }
      if (Array.isArray(shaped.nodes) && Array.isArray(shaped.edges)) {
        const nodes = shaped.nodes.map(n => this.cell(n)).flatMap(c => (c.kind === 'node' ? [c.node] : []))
        const relationships = shaped.edges.map(e => this.cell(e)).flatMap(c => (c.kind === 'relationship' ? [c.relationship] : []))
        return { kind: 'path', nodes, relationships }
      }
    }
    if (this.engine === 'sql' && typeof value === 'object' && WHOLE in value) {
      const whole = value as Record<string, unknown>
      const properties = (whole.properties ?? {}) as Record<string, unknown>
      if (whole[WHOLE] === 'node') return { kind: 'node', node: this.node(String(whole.id), whole.labels as string[], properties) }
      if (whole[WHOLE] === 'relationship') {
        return {
          kind: 'relationship',
          relationship: this.relationship(String(whole.id), String(whole.type), String(whole.start), String(whole.end), properties),
        }
      }
      if (whole[WHOLE] === 'path') {
        const nodes = (whole.nodes as unknown[]).map(n => this.cell(n)).flatMap(c => (c.kind === 'node' ? [c.node] : []))
        const relationships = (whole.relationships as unknown[]).map(r => this.cell(r)).flatMap(c => (c.kind === 'relationship' ? [c.relationship] : []))
        return { kind: 'path', nodes, relationships }
      }
    }
    if (Array.isArray(value)) return { kind: 'list', items: value.map(v => this.cell(v)) }
    if (typeof value === 'object' && isPlainObject(value)) {
      return { kind: 'map', entries: Object.entries(value).map(([key, v]) => ({ key, value: this.cell(v) })) }
    }
    return scalar(value, this.client)
  }

  /** The nodes and relationships the cells held, each once. A relationship's ends are in it, if only by id. */
  graph(): CypherGraph {
    for (const r of this.relationships.values()) {
      for (const end of [r.from, r.to]) {
        if (!this.nodes.has(end)) this.nodes.set(end, { id: end, labels: [], properties: {}, partial: true })
      }
    }
    return { nodes: [...this.nodes.values()], relationships: [...this.relationships.values()] }
  }

  node(id: string, labels: string[], properties: Record<string, unknown>): CypherNode {
    const node: CypherNode = { id, labels: [...labels], properties: plainProperties(properties, this.client) }
    // A node seen whole replaces one known only as a relationship's end.
    const known = this.nodes.get(id)
    if (!known || known.partial) this.nodes.set(id, node)
    return node
  }

  relationship(id: string, type: string, from: string, to: string, properties: Record<string, unknown>): CypherRelationship {
    const relationship: CypherRelationship = { id, type, from, to, properties: plainProperties(properties, this.client) }
    this.relationships.set(id, relationship)
    return relationship
  }
}

const isPlainObject = (value: object) => {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** A value that is not a node, a relationship, a path, a list or a map, as the browser shows it. */
function scalar(value: unknown, client?: Client): Cell {
  if (typeof value === 'boolean' || typeof value === 'string') return { kind: 'value', value }
  if (typeof value === 'number') return Number.isFinite(value) ? { kind: 'value', value } : { kind: 'value', value: String(value), type: 'float' }
  if (typeof value === 'bigint') return wholeNumber(value.toString())
  const known = client?.scalar(value)
  if (known) return known
  if (value instanceof Date) return { kind: 'value', value: value.toISOString(), type: 'datetime' }
  // Bolt gives bytes as an Int8Array, and a Node client may give a Buffer, which is a Uint8Array.
  if (value instanceof Int8Array || value instanceof Uint8Array) return { kind: 'value', value: `${value.length} bytes`, type: 'bytes' }
  // A temporal value, a point, or anything else with a meaningful text: shown as that text.
  const type = client?.type(value)
  return { kind: 'value', value: String(value), ...(type ? { type } : {}) }
}

/** A whole number too large for a JavaScript number, kept exact as its digits. */
export const wholeNumber = (digits: string): Cell => ({ kind: 'value', value: digits, type: 'int' })

/** A node's or a relationship's properties as plain JSON, for the inspector. */
function plainProperties(properties: Record<string, unknown>, client?: Client): Record<string, unknown> {
  return Object.fromEntries(Object.entries(properties ?? {}).map(([key, value]) => [key, plain(value, client)]))
}

/** A property's value as plain JSON: what has no JSON of its own, as a temporal value or a large integer, as its text. */
export function plain(value: unknown, client?: Client): unknown {
  if (value === null || value === undefined) return null
  if (Array.isArray(value)) return value.map(v => plain(v, client))
  if (typeof value === 'object' && isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, plain(v, client)]))
  }
  const cell = scalar(value, client)
  return cell.kind === 'value' ? cell.value : null
}
