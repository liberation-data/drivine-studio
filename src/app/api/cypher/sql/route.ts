import { findConnection } from '../../../../server/connections'
import { compileSql } from '../../../../server/compiledSql'
import { body, failure, foreign, refuse } from '../../../../server/http'

/** What a statement compiles to on the connection's store, which nothing runs: see compileSql. */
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
  try {
    const connection = await findConnection(asked.connection)
    const type = connection.type
    if (type !== 'POSTGRES' && type !== 'ORACLE' && type !== 'SQLITE') return Response.json({ native: type })
    // The graph Drivine's provider reads where the connection names none, as the statement is run on (datasources.ts).
    return Response.json(compileSql(asked.statement, type, connection.graph ?? 'drivine', parameters as Record<string, unknown>))
  } catch (e) {
    return failure(e)
  }
}
