import neo4j from 'neo4j-driver'
import type { Cell, CypherRelationship } from '../studio/database'
import { Cells as AnyCells, plain as anyPlain, wholeNumber } from './cells'
import type { Client } from './cells'

/** What the Bolt driver gives that is its own. */
const bolt: Client = {
  cell(value, cells) {
    if (neo4j.isNode(value)) return { kind: 'node', node: cells.node(value.elementId, value.labels, value.properties) }
    if (neo4j.isRelationship(value)) {
      return {
        kind: 'relationship',
        relationship: cells.relationship(value.elementId, value.type, value.startNodeElementId, value.endNodeElementId, value.properties),
      }
    }
    if (neo4j.isPath(value)) {
      // A segment's relationship runs the way it is stored, which need not be the way the path walks it.
      const nodes = [cells.node(value.start.elementId, value.start.labels, value.start.properties)]
      const relationships: CypherRelationship[] = []
      for (const segment of value.segments) {
        const r = segment.relationship
        relationships.push(cells.relationship(r.elementId, r.type, r.startNodeElementId, r.endNodeElementId, r.properties))
        nodes.push(cells.node(segment.end.elementId, segment.end.labels, segment.end.properties))
      }
      return { kind: 'path', nodes, relationships }
    }
    return undefined
  },
  scalar(value) {
    if (!neo4j.isInt(value as never)) return undefined
    const integer = neo4j.int(value as never)
    return integer.inSafeRange() ? { kind: 'value', value: integer.toNumber() } : wholeNumber(integer.toString())
  },
  type: temporalType,
}

/** Only Bolt's answers hold its nodes; a value of its driver's own may be in any, as one bound as a parameter. */
const elsewhere: Client = { ...bolt, cell: () => undefined }

/** Cells of what the server's databases give back, the Bolt driver's own values among them (see cells.ts). */
export class Cells extends AnyCells {
  constructor(engine: 'bolt' | 'falkordb' | 'sql') {
    super(engine, engine === 'bolt' ? bolt : elsewhere)
  }
}

/** A property's value as plain JSON (see cells.ts), the Bolt driver's own values among them. */
export const plain = (value: unknown): unknown => anyPlain(value, elsewhere)

function temporalType(value: unknown): string | undefined {
  if (neo4j.isDateTime(value as never)) return 'datetime'
  if (neo4j.isLocalDateTime(value as never)) return 'localDatetime'
  if (neo4j.isDate(value as never)) return 'date'
  if (neo4j.isTime(value as never)) return 'time'
  if (neo4j.isLocalTime(value as never)) return 'localTime'
  if (neo4j.isDuration(value as never)) return 'duration'
  if (neo4j.isPoint(value as never)) return 'point'
  return undefined
}
