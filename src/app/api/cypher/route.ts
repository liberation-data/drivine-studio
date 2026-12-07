import { findConnection } from '../../../server/connections'
import { run } from '../../../server/datasources'
import { statementWrites } from '../../../server/sqlCypher'
import { DEFAULT_LIMIT, MAX_LIMIT, readOnlyRefusal } from '../../../studio/database'
import { body, failure, foreign, refuse } from '../../../server/http'
import { madeUnread } from '../../../server/statementError'

export async function POST(request: Request) {
  const refused = foreign(request)
  if (refused) return refused
  const asked = (await body(request)) as Record<string, unknown> | undefined
  if (!asked || typeof asked.connection !== 'string' || typeof asked.statement !== 'string') {
    return refuse(400, 'Name a connection and give a statement.')
  }
  const parameters = asked.parameters ?? {}
  if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
    return refuse(400, 'The parameters are a JSON object, of each name and its value.')
  }
  const limit = asked.limit ?? DEFAULT_LIMIT
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return refuse(400, `The limit is a whole number from 1 to ${MAX_LIMIT}.`)
  }
  let result
  try {
    const connection = await findConnection(asked.connection)
    // A read-only connection (hosted, the world's graph) is told a statement writes before it is sent, on every
    // store: over Bolt a read session would answer with the driver's words, or, on Memgraph, run it and roll it back.
    if (connection.readOnly && statementWrites(connection.graph ?? 'drivine', asked.statement, parameters as Record<string, unknown>)) {
      return refuse(403, readOnlyRefusal(connection.name))
    }
    // The Cypher window is the one place a statement may write, and only on a connection that allows it.
    const writes = connection.allowWrites === true && !connection.readOnly
    result = await run(connection, asked.statement, parameters as Record<string, unknown>, limit, { writes })
  } catch (e) {
    return failure(e)
  }
  // Apart from the run: where what it wrote is written, an answer that can't be made says so, not that it failed.
  try {
    return Response.json(result)
  } catch (e) {
    return failure(result.written ? madeUnread(e) : e)
  }
}
