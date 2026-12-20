import { DEFAULT_LIMIT, MAX_LIMIT } from '../studio/database'
import type { Backend } from '../studio/backend'
import { COMMON, common, commonWord, NEAREST, ONLY_BY_NAME, wordOf } from '../server/icons/words'
import type { IconsFile, LabelIcon } from '../server/icons/words'
import type { Pick as IconPick } from '../server/icons/rank'
import type { Nearest } from './nearest'
import { QueryError, validateQuery } from '../server/queryRules'
import { namesOf } from '../server/schemaSql'
import { madeUnread, StatementError } from '../server/statementError'
import type { Kept } from './kept'
import { pageQueries } from './queries'
import type { RemoteStore } from './remote'

/*
 * The studio's requests, answered in the page as its server's routes answer them (src/app/api): the same checks, words
 * and statuses. A page has one connection, its own graph; icons by common words, and by the icon model once it has
 * loaded (nearest.ts); and no model files or Docker.
 */

/** The page's one connection, which is its graph. */
export const PAGE_CONNECTION = {
  id: 'page', name: 'Sample graph', type: 'SQLITE', host: '', allowWrites: true, source: 'studio', hasPassword: false,
} as const

/** Lucide's icons, as the page's own files: their names and tags, and where each is drawn. */
export interface Icons {
  catalog(): Promise<Record<string, string[]>>
  /** Where an icon's SVG is, from its name already encoded. */
  svg(encoded: string): string
  /** The SVG at that place. */
  load(url: string): Promise<Response>
}

/** The page's graph. */
export type PageGraph = Pick<RemoteStore, 'run' | 'sql' | 'schema' | 'compile' | 'compare'>

const refuse = (status: number, error: string) => Response.json({ error }, { status })
const failure = (e: unknown) => refuse(e instanceof StatementError || e instanceof QueryError ? 400 : 502, e instanceof Error ? e.message || e.name : String(e))
const aborted = (signal: AbortSignal) => signal.reason ?? new DOMException('This operation was aborted', 'AbortError')

/** Settles as `work` does, or rejects as soon as the signal aborts, as `fetch` does: a late answer is never given. */
function unlessAborted<T>(work: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return work
  if (signal.aborted) return Promise.reject(aborted(signal) as Error)
  return new Promise((resolve, reject) => {
    const stop = () => reject(aborted(signal) as Error)
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

const labelsOf = (asked: unknown): string[] | undefined => {
  const labels = (asked as { labels?: unknown } | undefined)?.labels
  return Array.isArray(labels) && labels.length <= 500 && labels.every(it => typeof it === 'string') ? labels : undefined
}

const rounded = (score: number) => Math.round(score * 1000) / 1000

/** Answers for the studio's server, from the graph and what the page keeps. */
export function pageAnswers(graph: PageGraph, kept: Kept, icons: Icons, model: () => Nearest | null = () => null): Backend {
  const queries = pageQueries(kept)
  const file = (): IconsFile => {
    const it = kept.get('icons') as Partial<IconsFile> | null
    const record = <T>(value: unknown, takes: (v: unknown) => v is T): Record<string, T> =>
      Object.assign(Object.create(null) as Record<string, T>, Object.fromEntries(
        Object.entries(typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}).filter((e): e is [string, T] => takes(e[1])),
      ))
    return {
      labels: record(it?.labels, (v): v is string | null => v === null || typeof v === 'string'),
      words: record(it?.words, (v): v is string => typeof v === 'string'),
      onlyByName: Array.isArray(it?.onlyByName) ? it.onlyByName.filter(v => typeof v === 'string') : [],
    }
  }
  const change = (edit: (it: IconsFile) => void) => {
    const it = file()
    edit(it)
    kept.set('icons', it)
  }
  const isIcon = async (name: unknown): Promise<boolean> =>
    typeof name === 'string' && /^[a-z0-9-]+$/.test(name) && Object.hasOwn(await icons.catalog(), name)
  // The model's nearest icons, as the server's: none until it is loaded, and none from a model that fails.
  const nearFew = async (label: string, count: number, from: IconsFile): Promise<IconPick[]> => {
    const near = model()
    return near ? near(label, count, from.onlyByName).catch(() => []) : []
  }
  // As the server's: chosen, else a common word's, else the nearest when near enough. The model is asked only then.
  const iconOf = async (label: string, from: IconsFile, nearest: () => Promise<IconPick | undefined> = async () => (await nearFew(label, 1, from))[0]): Promise<LabelIcon> => {
    if (Object.hasOwn(from.labels, label)) return { icon: from.labels[label] ?? null, source: 'chosen' }
    const word = common(label, from.words)
    if (word) return { icon: word, source: 'common' }
    const found = await nearest()
    return found && found.score >= NEAREST
      ? { icon: found.icon, source: 'nearest', score: rounded(found.score) }
      : { icon: null, source: 'none', ...(found ? { score: rounded(found.score) } : {}) }
  }
  const byLabel = async <T>(labels: string[], of: (label: string) => Promise<T>): Promise<Record<string, T>> => {
    const all = Object.create(null) as Record<string, T>
    for (const label of new Set(labels)) all[label] = await of(label)
    return all
  }
  const lists = () => {
    const it = file()
    return Response.json({
      chosen: it.labels, words: it.words, onlyByName: it.onlyByName,
      builtIn: { words: COMMON, onlyByName: [...ONLY_BY_NAME].sort() }, nearest: NEAREST,
    })
  }
  const mine = (id: unknown) => {
    if (id !== PAGE_CONNECTION.id) throw new StatementError(`There is no connection ${String(id)}.`)
  }

  type Answer = (asked: never, url: URL, signal?: AbortSignal | null) => Response | Promise<Response>
  const routes: Record<string, Answer> = {
    'POST /api/cypher': async (asked: { connection?: unknown; statement?: unknown; parameters?: unknown; limit?: unknown } | undefined, _url, signal) => {
      if (!asked || typeof asked.connection !== 'string' || typeof asked.statement !== 'string') return refuse(400, 'Name a connection and give a statement.')
      const parameters = asked.parameters ?? {}
      if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
        return refuse(400, 'The parameters are a JSON object, of each name and its value.')
      }
      const limit = asked.limit ?? DEFAULT_LIMIT
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        return refuse(400, `The limit is a whole number from 1 to ${MAX_LIMIT}.`)
      }
      mine(asked.connection)
      const result = await graph.run(asked.statement, parameters as Record<string, unknown>, { limit, writes: true, signal })
      try {
        return Response.json(result)
      } catch (e) {
        throw result.written ? madeUnread(e) : e
      }
    },
    'POST /api/cypher/sql': async (asked: { connection?: unknown; statement?: unknown; parameters?: unknown } | undefined) => {
      if (!asked || typeof asked.connection !== 'string' || typeof asked.statement !== 'string') return refuse(400, 'Name a connection and give a statement.')
      const parameters = asked.parameters ?? {}
      if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
        return refuse(400, 'The parameters are a JSON object, of each name and its value.')
      }
      mine(asked.connection)
      return Response.json(await graph.compile(asked.statement, parameters as Record<string, unknown>))
    },
    'POST /api/cypher/sql/compare': async (asked: { connection?: unknown; statement?: unknown; parameters?: unknown } | undefined) => {
      if (!asked || typeof asked.statement !== 'string' || (asked.connection !== undefined && typeof asked.connection !== 'string')) {
        return refuse(400, 'Give a statement, and the connection whose graph it reads, if any.')
      }
      const parameters = asked.parameters ?? {}
      if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
        return refuse(400, 'The parameters are a JSON object, of each name and its value.')
      }
      if (asked.connection !== undefined) mine(asked.connection)
      return Response.json(await graph.compare(asked.statement, parameters as Record<string, unknown>))
    },
    'POST /api/cypher/connect': async (asked: { connection?: unknown; ids?: unknown } | undefined, _url, signal) => {
      const ids = asked?.ids
      if (typeof asked?.connection !== 'string' || !Array.isArray(ids) || !ids.every(id => typeof id === 'string')) {
        return refuse(400, 'Give a connection and the ids of the nodes to connect.')
      }
      if (ids.length > 5000) return refuse(400, 'Too many nodes to connect: at most 5,000.')
      mine(asked.connection)
      if (ids.length < 2) return Response.json({ relationships: [], truncated: false })
      const result = await graph.run(
        'MATCH (a)-[r]->(b) WHERE id(a) IN $ids AND id(b) IN $ids RETURN r', { ids: ids.map(Number).filter(Number.isFinite) }, { limit: 1000, signal, ends: true },
      )
      return Response.json({ relationships: result.graph.relationships, truncated: result.truncated })
    },
    'GET /api/schema': async (_, url) => {
      const id = url.searchParams.get('connection')
      if (!id) return refuse(400, 'Name a connection.')
      mine(id)
      const started = performance.now()
      const names = async (sql: string) => namesOf(await graph.sql(sql))
      const { labels, relationshipTypes, propertyKeys } = await graph.schema()
      const schema = { labels: await names(labels), relationshipTypes: await names(relationshipTypes), propertyKeys: await names(propertyKeys) }
      return Response.json({ ...schema, milliseconds: Math.round(performance.now() - started) })
    },
    'GET /api/connections': () => Response.json([PAGE_CONNECTION]),
    [`POST /api/connections/${PAGE_CONNECTION.id}/test`]: async () => {
      const result = await graph.run('MATCH (n) RETURN 1 AS one LIMIT 1', {}, { limit: 1 })
      return Response.json({ milliseconds: result.milliseconds })
    },
    'GET /api/catalog': () => Response.json({ models: [], fragments: [], relationshipFragments: [], views: [], problems: [] }),
    'GET /api/models': () => Response.json([]),
    'GET /api/models/files': (_, url) => (url.searchParams.has('path') ? refuse(400, 'That is not a model file the studio reads.') : Response.json([])),
    'POST /api/icons': async (asked: unknown) => {
      const labels = labelsOf(asked)
      if (!labels) return refuse(400, 'Give the labels, a list of at most 500.')
      const from = file()
      return Response.json(await byLabel(labels, label => iconOf(label, from)))
    },
    'PUT /api/icons': async (asked: { label?: unknown; icon?: unknown; forget?: unknown } | undefined) => {
      if (!asked || typeof asked.label !== 'string' || asked.label === '') return refuse(400, 'Name the label.')
      const { label, icon } = asked
      const forget = asked.forget === true
      if (!forget && icon !== null && !(await isIcon(icon))) return refuse(400, "Name one of Lucide's icons, or null for none.")
      change(it => {
        if (forget) delete it.labels[label]
        else it.labels[label] = icon as string | null
      })
      return Response.json(await iconOf(label, file()))
    },
    // The page loads its model once the studio is drawn (main.tsx): there is nothing more to start as Cypher opens.
    'POST /api/icons/warm': () => new Response(null, { status: 204 }),
    'GET /api/icons/catalog': async () => Response.json(await icons.catalog()),
    'POST /api/icons/explain': async (asked: unknown) => {
      const labels = labelsOf(asked)
      if (!labels) return refuse(400, 'Give the labels, a list of at most 500.')
      const picks = (asked as { picks?: unknown }).picks ?? 5
      if (typeof picks !== 'number' || !Number.isInteger(picks) || picks < 1 || picks > 20) return refuse(400, 'Ask for 1 to 20 picks.')
      const from = file()
      return Response.json(await byLabel(labels, async label => {
        // Asked once, for the picks and the icon alike, as the server does.
        const near = await nearFew(label, picks, from)
        const icon = await iconOf(label, from, async () => near[0])
        const word = icon.source === 'common' ? commonWord(label, from.words) : undefined
        return { ...icon, ...(word ? { word: word.word, own: word.own } : {}), picks: near.map(it => ({ icon: it.icon, score: rounded(it.score) })) }
      }))
    },
    'GET /api/icons/lists': lists,
    'PUT /api/icons/lists': async (given: unknown) => {
      const asked = (typeof given === 'object' && given !== null ? given : undefined) as Record<string, unknown> | undefined
      if (asked && 'word' in asked) {
        const word = typeof asked.word === 'string' ? wordOf(asked.word) : ''
        if (!word) return refuse(400, 'Name a word.')
        if (asked.forget !== true && !(await isIcon(asked.icon))) return refuse(400, "Name one of Lucide's icons for the word.")
        change(it => {
          if (asked.forget === true) delete it.words[word]
          else it.words[word] = asked.icon as string
        })
        return lists()
      }
      if (asked && 'onlyByName' in asked) {
        const icon = asked.onlyByName
        if (!(await isIcon(icon))) return refuse(400, "Name one of Lucide's icons.")
        if (typeof asked.listed !== 'boolean') return refuse(400, 'Say whether the icon is listed.')
        change(it => {
          const rest = it.onlyByName.filter(v => v !== icon)
          it.onlyByName = asked.listed ? [...rest, icon as string].sort() : rest
        })
        return lists()
      }
      return refuse(400, 'Give a word and its icon, or an icon to take only by name.')
    },
    'GET /api/queries': () => Response.json(queries.list()),
    'POST /api/queries': (asked: unknown) => Response.json(queries.add(validateQuery(asked)), { status: 201 }),
    'POST /api/queries/folders': (asked: { path?: unknown } | undefined) => Response.json(queries.addFolder(asked?.path), { status: 201 }),
    'DELETE /api/queries/folders': (asked: { path?: unknown } | undefined) => {
      queries.removeFolder(asked?.path)
      return Response.json(null)
    },
  }

  const SVG = '/api/icons/svg/'
  const QUERY = '/api/queries/'
  const answer = async (path: string, init?: RequestInit): Promise<Response> => {
    try {
      const url = new URL(path, 'http://page')
      const method = init?.method ?? 'GET'
      let asked: unknown
      try {
        asked = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      } catch {
        // As the server reads a body that isn't JSON: there is none.
      }
      const route = Object.hasOwn(routes, `${method} ${url.pathname}`) ? routes[`${method} ${url.pathname}`] : undefined
      if (route) return await route(asked as never, url, init?.signal)
      if (method === 'GET' && url.pathname.startsWith(SVG)) {
        return (await isIcon(decodeURIComponent(url.pathname.slice(SVG.length)))) ? await icons.load(icons.svg(url.pathname.slice(SVG.length))) : refuse(404, 'There is no such icon.')
      }
      if (url.pathname.startsWith(QUERY) && (method === 'PUT' || method === 'DELETE')) {
        const id = url.pathname.slice(QUERY.length).split('/').map(decodeURIComponent).join('/')
        if (method === 'PUT') return Response.json(queries.update(id, validateQuery(asked)))
        queries.remove(id)
        return Response.json(null)
      }
      return refuse(404, 'The studio in the browser has nothing there.')
    } catch (e) {
      return failure(e)
    }
  }
  return {
    ask: (path, init) => (init?.signal?.aborted ? Promise.reject(aborted(init.signal) as Error) : unlessAborted(answer(path, init), init?.signal)),
    // What encodeURIComponent leaves, and CSS takes for the end of an unquoted url().
    url: path => (path.startsWith(SVG) ? icons.svg(path.slice(SVG.length)).replace(/[()']/g, it => `%${it.charCodeAt(0).toString(16)}`) : path),
  }
}
