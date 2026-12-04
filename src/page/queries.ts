import { EXTENSION, fileOf, folderOf, QueryError, within } from '../server/queryRules'
import type { QueryFolder, QueryInput, QueryShelf, SavedQuery } from '../server/queryRules'
import type { Kept } from './kept'
import { examples } from './examples'

/** Saved queries as the server keeps them (server/queries.ts), in the browser's storage in place of files; a first visit starts with the examples (examples.ts). */
export interface PageQueries {
  list(): QueryShelf
  add(input: QueryInput): SavedQuery
  update(id: string, input: QueryInput): SavedQuery
  remove(id: string): void
  addFolder(path: unknown): QueryFolder
  removeFolder(path: unknown): void
}

interface Shelf {
  folders: string[]
  queries: SavedQuery[]
}

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

export function pageQueries(kept: Kept, now: () => Date = () => new Date()): PageQueries {
  const read = (): Shelf => {
    const it = kept.get('queries') as Partial<Shelf> | null
    // None kept yet: the page's first visit, which starts with the examples.
    if (it === null) return examples(now())
    return {
      folders: Array.isArray(it?.folders) ? it.folders.filter(f => typeof f === 'string') : [],
      queries: Array.isArray(it?.queries) ? it.queries.filter(q => [q?.id, q?.name, q?.folder, q?.statement, q?.parameters].every(it => typeof it === 'string')) : [],
    }
  }
  const write = (shelf: Shelf) => kept.set('queries', shelf)
  /** A file system that keeps names' case may still take two that differ only by it for one; the page never does. */
  const find = (shelf: Shelf, id: string) => shelf.queries.find(q => q.id === id)
  /** A folder takes a name as a query does: they are files in one folder on the server. */
  const has = (shelf: Shelf, path: string) => shelf.folders.includes(path) || find(shelf, path) !== undefined
  const checked = (id: string) => {
    const file = nameOf(id)
    try {
      folderOf(parentOf(id))
    } catch {
      throw new QueryError(`There is no saved query ${id}.`)
    }
    if (!file.endsWith(EXTENSION) || file !== fileOf(file.slice(0, -EXTENSION.length))) throw new QueryError(`There is no saved query ${id}.`)
  }
  const saved = (shelf: Shelf, input: QueryInput): SavedQuery => {
    if (input.folder && !shelf.folders.includes(input.folder)) throw new QueryError(`There is no folder ${input.folder}.`)
    const file = fileOf(input.name)
    return {
      id: within(input.folder, file),
      name: file.slice(0, -EXTENSION.length),
      folder: input.folder,
      parameters: input.parameters.trim(),
      statement: input.statement.replace(/\n$/, ''),
      saved: now().toISOString(),
    }
  }
  const taken = (name: string) => new QueryError(`There is a saved query named ${name} there already. Choose another name.`)
  return {
    list() {
      const shelf = read()
      const folders = shelf.folders.map(path => ({
        path,
        name: nameOf(path),
        folders: shelf.folders.filter(f => f !== path && parentOf(f) === path).length,
        queries: shelf.queries.filter(q => q.folder === path).length,
      }))
      return {
        folders: folders.sort((a, b) => a.path.localeCompare(b.path)),
        queries: [...shelf.queries].sort((a, b) => a.name.localeCompare(b.name)),
      }
    },
    add(input) {
      const shelf = read()
      if (has(shelf, within(input.folder, fileOf(input.name)))) throw taken(input.name)
      const query = saved(shelf, input)
      write({ ...shelf, queries: [...shelf.queries, query] })
      return query
    },
    update(id, input) {
      checked(id)
      const shelf = read()
      if (!find(shelf, id)) throw new QueryError(`There is no saved query ${id}.`)
      const to = within(input.folder, fileOf(input.name))
      if (to !== id && has(shelf, to)) throw taken(input.name)
      const query = saved(shelf, input)
      write({ ...shelf, queries: [...shelf.queries.filter(q => q.id !== id), query] })
      return query
    },
    remove(id) {
      checked(id)
      const shelf = read()
      if (!find(shelf, id)) throw new QueryError(`There is no saved query ${id}.`)
      write({ ...shelf, queries: shelf.queries.filter(q => q.id !== id) })
    },
    addFolder(path) {
      const folder = folderOf(typeof path === 'string' ? path.trim() : '')
      if (!folder) throw new QueryError('Give the folder a name.')
      const shelf = read()
      const parent = parentOf(folder)
      if (parent && !shelf.folders.includes(parent)) throw new QueryError(`There is no folder ${parent}.`)
      if (has(shelf, folder)) throw new QueryError(`There is a folder named ${folder} already.`)
      write({ ...shelf, folders: [...shelf.folders, folder] })
      return { path: folder, name: nameOf(folder), folders: 0, queries: 0 }
    },
    removeFolder(path) {
      const folder = folderOf(typeof path === 'string' ? path : '')
      if (!folder) throw new QueryError('The top of the queries is not a folder to remove.')
      const shelf = read()
      if (!shelf.folders.includes(folder)) throw new QueryError(`There is no folder ${folder}.`)
      const holds = shelf.queries.some(q => q.folder === folder) || shelf.folders.some(f => parentOf(f) === folder)
      if (holds) throw new QueryError(`${folder} is not empty. Move or delete what is in it first.`)
      write({ ...shelf, folders: shelf.folders.filter(f => f !== folder) })
    },
  }
}
