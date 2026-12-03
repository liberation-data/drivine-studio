import { createRoot } from 'react-dom/client'
import '@liberation-data/desk/desk.css'
import '../studio/theme.css'
import '../studio/studio.css'
import { setBackend } from '../studio/backend'
import { pageAnswers } from './answers'
import { kept } from './kept'
import { remoteStore } from './remote'
import type { WorkerLike } from './remote'

// The studio in a page (#78): its graph in a Worker, and the rest answered here. Set before anything of the studio's runs.
const base = new URL('.', document.baseURI)
const at = (path: string) => new URL(path, base).href
const listeners = new Set<() => void>()
const graph = remoteStore(
  () => new Worker(at(`${process.env.PAGE_ENGINE}/worker.js`), { type: 'module' }) as WorkerLike,
  () => listeners.forEach(it => it()),
)
let catalog: Promise<Record<string, string[]>> | undefined
const answers = pageAnswers(graph, kept(), {
  catalog: () => (catalog ??= fetch(at('icons/tags.json')).then(r => {
    if (!r.ok) throw new Error(`The icons can't be read (${r.status}).`)
    return r.json() as Promise<Record<string, string[]>>
  }).catch((e: unknown) => {
    catalog = undefined
    throw e
  })),
  svg: encoded => at(`icons/${encoded}.svg`),
  load: url => fetch(url),
})
setBackend({
  ...answers,
  page: {
    windows: ['cypher', 'files', 'settings', 'about'],
    reset: graph.reset,
    onRestart: listener => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  },
})
// No file is opened here. One dropped on the editor would be read into it, and one dropped elsewhere would be opened by
// the browser in the page's place. Taken before the editor hears of it; text dragged is left to it.
for (const type of ['dragenter', 'dragover', 'drop'] as const) {
  window.addEventListener(type, event => {
    if (!event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    event.stopImmediatePropagation()
    event.dataTransfer.dropEffect = 'none'
  }, { capture: true })
}
const root = document.getElementById('root')!
import('../studio/App').then(({ App }) => createRoot(root).render(<App />), (e: unknown) => {
  root.textContent = 'Drivine Studio can’t be loaded: reload the page, or try a newer browser.'
  throw e
})
