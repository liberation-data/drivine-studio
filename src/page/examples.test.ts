import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { describe, expect, it } from 'vitest'
import { validateQuery } from '../server/queryRules'
import { examples } from './examples'
import { SAMPLE } from './sample'
import { pageStore } from './store'

describe('the examples', () => {
  it('each pass the rules a saved query is held to, so they can be renamed, moved or deleted as any other', () => {
    for (const query of examples(new Date(0)).queries) {
      const { name, statement, parameters, folder } = query
      expect(validateQuery({ name, statement, parameters, folder }), name).toEqual({ name, statement, parameters, folder })
    }
  })
  it('each give something back on the sample graph, the films and the people who made them', async () => {
    const store = await pageStore(await sqlite3InitModule(), SAMPLE)
    for (const { name, statement } of examples(new Date(0)).queries) {
      const result = await store.run(statement, {}, { writes: true })
      expect(result.rows.length, name).toBeGreaterThan(0)
      expect(result.rows.flat().some(cell => cell.kind !== 'null'), name).toBe(true)
    }
  })
})
