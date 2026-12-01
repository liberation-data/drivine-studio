import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { SAMPLE } from './sample'
import { pageStore } from './store'
import type { PageStore } from './store'

/** Starts SQLite and the compiler, and makes the graph. */
export const start = async (): Promise<PageStore> => pageStore(await sqlite3InitModule(), SAMPLE)
