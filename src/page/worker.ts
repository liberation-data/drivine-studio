import { give, perform } from './remote'
import type { Asked } from './remote'
import type { PageStore } from './store'

// The Worker that holds the page's graph (see remote.ts). The engine is imported once this has run, not by it: the
// compiler's module awaits its Wasm as it loads, and what is sent to a Worker before its `onmessage` is set is lost.
const scope = globalThis as unknown as { onmessage: (event: { data: Asked }) => void; postMessage(message: unknown): void }
let graph: Promise<PageStore> | undefined
scope.onmessage = ({ data }) => {
  graph ??= import('./engine').then(({ start }) => start()).catch((e: unknown) => {
    // A file that is gone after a deploy, or a browser without what the compiler's Wasm needs: what it says says neither.
    throw new Error(`The studio’s database can’t start: reload the page, or try a newer browser. (${e instanceof Error ? e.message : String(e)})`, { cause: e })
  })
  void perform(graph, data).then(answered => give(answered, it => scope.postMessage(it)))
}
