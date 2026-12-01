/*
 * What a saved query is and what it may be named: of no file system, so a page keeps them by the same rules (#78).
 */

export interface SavedQuery {
  /** Its file's path in the folder: its folder's, then its name and `.cypher`, as `Films/Keanu.cypher`. */
  id: string
  name: string
  /** The folder it is in, as `Films`, or '' for the top. */
  folder: string
  statement: string
  /** The parameters as typed, a JSON object or nothing: kept as text, so a half-written one is kept as it was. */
  parameters: string
  /** When its file was last written, as an ISO date. */
  saved: string
}

export type QueryInput = Pick<SavedQuery, 'name' | 'statement' | 'parameters' | 'folder'>

/** A folder of queries: its path, as `Films/Keanu`, and what it holds directly. */
export interface QueryFolder {
  path: string
  name: string
  folders: number
  queries: number
}

export interface QueryShelf {
  folders: QueryFolder[]
  queries: SavedQuery[]
}

/** A query's name or statement is wrong, or it is not there: the person can fix it, so it is a 400. */
export class QueryError extends Error {}

export const EXTENSION = '.cypher'
const NAME_LENGTH = 120
/** How deep folders go: enough to keep things tidy, not a tree to get lost in. */
export const DEPTH = 4

/** A name as a file or folder can carry it: what no file system takes, or reads as a path, is left out. */
export function safeName(name: string): string {
  return name
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    // Leading dots would hide the file, or climb out of the folder.
    .replace(/^[.\s]+/, '')
    .trim()
}

/** A file's name for a query's name. */
export const fileOf = (name: string): string => `${safeName(name)}${EXTENSION}`

/** A folder's path checked, each part a name as a folder carries it, or a QueryError. '' is the top. */
export function folderOf(path: string): string {
  if (path === '') return ''
  const parts = path.split('/')
  if (parts.length > DEPTH || parts.some(part => part === '' || part !== safeName(part))) throw new QueryError(`There is no folder ${path}.`)
  return path
}

/** A query's or a folder's path, in a folder or at the top. */
export const within = (folder: string, file: string) => (folder ? `${folder}/${file}` : file)

/** The input checked, or a QueryError saying what to fix. */
export function validateQuery(input: unknown): QueryInput {
  if (typeof input !== 'object' || input === null) throw new QueryError('A query is an object.')
  const raw = input as Record<string, unknown>
  const text = (key: string) => (typeof raw[key] === 'string' ? (raw[key] as string) : '')
  const name = text('name').trim()
  if (!name || fileOf(name) === EXTENSION) throw new QueryError('Give the query a name.')
  if (name.length > NAME_LENGTH) throw new QueryError(`A query's name is at most ${NAME_LENGTH} characters.`)
  const statement = text('statement')
  if (!statement.trim()) throw new QueryError('There is no statement to save.')
  const parameters = text('parameters')
  // The comment they are kept in would end early.
  if (parameters.includes('*/')) throw new QueryError('Parameters with */ in them cannot be kept in the file’s comment.')
  return { name, statement, parameters, folder: folderOf(text('folder')) }
}
