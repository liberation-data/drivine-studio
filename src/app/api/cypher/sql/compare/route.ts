import { findConnection } from '../../../../../server/connections'
import { compareSql } from '../../../../../server/compiledSql'
import { body, failure, foreign, refuse } from '../../../../../server/http'

/**
 * What a statement compiles to on each of Postgres, Oracle and SQLite, which nothing runs and which needs no database:
 * see compareSql. A connection, where one is named, gives only its graph's name, a graph engine's too, as Drivine would
 * name its tables on a SQL store; with none, or a connection that names no graph, it is the one Drivine reads where a
 * connection names none.
 */
export async function POST(request: Request) {
  const refused = foreign(request)
  if (refused) return refused
  const asked = (await body(request)) as Record<string, unknown> | undefined
  if (!asked || typeof asked.statement !== 'string' || (asked.connection !== undefined && typeof asked.connection !== 'string')) {
    return refuse(400, 'Give a statement, and the connection whose graph it reads, if any.')
  }
  const parameters = asked.parameters ?? {}
  if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
    return refuse(400, 'The parameters are a JSON object, of each name and its value.')
  }
  try {
    const connection = asked.connection === undefined ? undefined : await findConnection(asked.connection)
    return Response.json(compareSql(asked.statement, connection?.graph ?? 'drivine', parameters as Record<string, unknown>))
  } catch (e) {
    return failure(e)
  }
}
