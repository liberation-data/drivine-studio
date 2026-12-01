import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { give, perform } from './remote'
import type { Asked } from './remote'
import { SAMPLE } from './sample'
import { pageStore } from './store'

// The Worker that holds the page's graph (see remote.ts).
const graph = sqlite3InitModule().then(sqlite3 => pageStore(sqlite3, SAMPLE))
// Said to each statement that asks for it, not to the console alone.
graph.catch(() => undefined)

const scope = globalThis as unknown as { onmessage: (event: { data: Asked }) => void; postMessage(message: unknown): void }
scope.onmessage = ({ data }) => void perform(graph, data).then(answered => give(answered, it => scope.postMessage(it)))
