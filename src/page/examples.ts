import type { SavedQuery } from '../server/queryRules'
import { fileOf, within } from '../server/queryRules'

/*
 * What the page's saved queries start with, the first time it is opened: statements to run on its sample graph (see
 * sample.ts) with one click, as the Cypher playground on drivine.org offered. Each is the person's to change or delete;
 * once they have, the page keeps what they made of them.
 */

/** The folder they are in. */
export const EXAMPLES_FOLDER = 'Examples'

const EXAMPLES: readonly { name: string; statement: string }[] = [
  { name: 'The whole graph', statement: 'MATCH (n)\nOPTIONAL MATCH (n)-[r]->(m)\nRETURN n, r, m' },
  {
    name: 'Who acted in The Matrix',
    statement: "MATCH (p:Person)-[r:ACTED_IN]->(m:Movie {title: 'The Matrix'})\nRETURN p.name AS actor, r.role AS role\nORDER BY actor",
  },
  {
    name: 'Keanu’s films, newest first',
    statement: "MATCH (:Person {name: 'Keanu Reeves'})-[:ACTED_IN]->(m:Movie)\nRETURN m.title AS title, m.released AS released\nORDER BY released DESC",
  },
  {
    name: 'Co-stars, counted',
    statement: "MATCH (keanu:Person {name: 'Keanu Reeves'})-[:ACTED_IN]->(m)<-[:ACTED_IN]-(other:Person)\nRETURN other.name AS costar, count(m) AS films, collect(m.title) AS titles\nORDER BY films DESC, costar",
  },
  {
    name: 'Directors and their casts',
    statement: 'MATCH (d:Person)-[:DIRECTED]->(m:Movie)\nOPTIONAL MATCH (a:Person)-[:ACTED_IN]->(m)\nRETURN m.title AS title, collect(DISTINCT d.name) AS directors, count(DISTINCT a) AS cast\nORDER BY title',
  },
  {
    name: 'Up to three hops from Hugo Weaving',
    statement: "MATCH (hugo:Person {name: 'Hugo Weaving'})-[:ACTED_IN*1..3]-(n)\nRETURN DISTINCT hugo, n",
  },
  {
    name: 'Add a film, then read it back',
    statement: "MERGE (m:Movie {title: 'The Matrix Resurrections'})\nSET m.released = 2021\nWITH m\nMATCH (keanu:Person {name: 'Keanu Reeves'})\nMERGE (keanu)-[:ACTED_IN {role: 'Neo'}]->(m)\nRETURN keanu, m",
  },
]

/** The saved queries a page starts with, in their folder, as saved at `at`. */
export const examples = (at: Date): { folders: string[]; queries: SavedQuery[] } => ({
  folders: [EXAMPLES_FOLDER],
  queries: EXAMPLES.map(({ name, statement }) => ({
    id: within(EXAMPLES_FOLDER, fileOf(name)), name, folder: EXAMPLES_FOLDER, statement, parameters: '', saved: at.toISOString(),
  })),
})
