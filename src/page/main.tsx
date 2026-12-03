import { createRoot } from 'react-dom/client'
import '@liberation-data/desk/desk.css'
import '../studio/theme.css'
import '../studio/studio.css'
import { setBackend } from '../studio/backend'
import { pageAnswers } from './answers'
import { kept } from './kept'
import { remoteStore } from './remote'
import type { WorkerLike } from './remote'
import { embedIn, mayLoad, nearestBy, vectorsOf } from './nearest'
import type { Connection, ModelWorker, Nearest } from './nearest'

// The studio in a page (#78): its graph in a Worker, and the rest answered here. Set before anything of the studio's runs.
const base = new URL('.', document.baseURI)
const at = (path: string) => new URL(path, base).href
const listeners = new Set<() => void>()
const graph = remoteStore(
  () => new Worker(at(`${process.env.PAGE_ENGINE}/worker.js`), { type: 'module' }) as WorkerLike,
  () => listeners.forEach(it => it()),
)
let catalog: Promise<Record<string, string[]>> | undefined
let model: Nearest | null = null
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
}, () => model)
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
import('../studio/App').then(({ App }) => {
  createRoot(root).render(<App />)
  // The icon model, once the studio is drawn and the browser is idle, so nothing a person sees first waits for it.
  requestAnimationFrame(() => setTimeout(() => {
    const idle = (globalThis as { requestIdleCallback?: (run: () => void, options: { timeout: number }) => void }).requestIdleCallback
    if (idle) idle(startModel, { timeout: 5000 })
    else startModel()
  }, 0))
}, (e: unknown) => {
  root.textContent = 'Drivine Studio can’t be loaded: reload the page, or try a newer browser.'
  throw e
})

/**
 * Loads the icon model (nearest.ts), where the connection allows it, and finds every label's icon again once it has:
 * asked once first, so it is ready only where it answers. One that fails leaves the common words' icons, as on a server
 * without one.
 */
function startModel() {
  if (!mayLoad((navigator as { connection?: Connection }).connection)) return
  const folder = process.env.PAGE_MODEL
  const read = (name: string) => fetch(at(`${folder}/${name}`)).then(r => {
    if (!r.ok) throw new Error(`${name} can't be read (${r.status}).`)
    return r
  })
  void (async () => {
    const [meta, bytes] = await Promise.all([read('icon-vectors.json').then(r => r.json()), read('icon-vectors.bin').then(r => r.arrayBuffer())])
    const embed = embedIn(new Worker(at(`${folder}/worker.js`), { type: 'module' }) as unknown as ModelWorker)
    await embed('icon')
    model = nearestBy(embed, vectorsOf(meta, bytes))
    const { refoundAll } = await import('../studio/icons')
    refoundAll()
  })().catch((e: unknown) => console.warn(`Drivine Studio: no model to find labels' icons with: ${e instanceof Error ? e.message : String(e)}`))
}
