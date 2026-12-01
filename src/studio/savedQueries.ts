// The statements kept to run again, as the studio's server keeps them: src/app/api/queries.
import type { QueryFolder, QueryInput, QueryShelf, SavedQuery } from '../server/queries'
import { ask } from './backend'
import { json, read } from './fetching'

export type { QueryFolder, QueryInput, QueryShelf, SavedQuery }

const API = '/api/queries'

/** A query's id as a path in the URL: each folder and the file, encoded, between slashes. */
const pathOf = (id: string) => id.split('/').map(encodeURIComponent).join('/')

export const addFolder = (path: string): Promise<QueryFolder> => ask(`${API}/folders`, json('POST', { path })).then(r => read<QueryFolder>(r))

export const removeFolder = (path: string): Promise<void> => ask(`${API}/folders`, json('DELETE', { path })).then(r => read<void>(r))

export const listQueries = (): Promise<QueryShelf> => ask(API, { cache: 'no-store' }).then(r => read<QueryShelf>(r))

export const addQuery = (input: QueryInput): Promise<SavedQuery> => ask(API, json('POST', input)).then(r => read<SavedQuery>(r))

export const updateQuery = (id: string, input: QueryInput): Promise<SavedQuery> =>
  ask(`${API}/${pathOf(id)}`, json('PUT', input)).then(r => read<SavedQuery>(r))

export const removeQuery = (id: string): Promise<void> =>
  ask(`${API}/${pathOf(id)}`, json('DELETE')).then(r => read<void>(r))

/** A statement's first line that says anything, for a list or a name to start from. */
export const firstLine = (statement: string): string => statement.split('\n').find(line => line.trim() !== '')?.trim() ?? ''

/** The drag type of a saved query picked up in Files: dropped on Cypher it opens there, on the dock it is kept. */
export const QUERY_DRAG = 'drivine-studio.query'

/** What a saved query carries when it is picked up: enough to open it, and to find it again by its id. */
export interface QueryDrag {
  id: string
  name: string
  folder: string
  statement: string
  parameters: string
}

export const dragOf = (q: SavedQuery): QueryDrag => ({ id: q.id, name: q.name, folder: q.folder, statement: q.statement, parameters: q.parameters })
