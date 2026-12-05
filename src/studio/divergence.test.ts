import { describe, expect, it } from 'vitest'
import { divergence, divergenceNote } from './divergence'
import type { SqlCompiled } from './database'

const sql = (store: SqlCompiled['store']): SqlCompiled => ({ store, sql: 'SELECT 1', setup: [], parameters: [], warnings: [] })
const refused = (store: SqlCompiled['store'], refusal = `No, on ${store}`): SqlCompiled => ({ store, refusal })

describe('divergence', () => {
  it('is none where every store compiles the statement', () => {
    expect(divergence({ stores: [sql('POSTGRES'), sql('ORACLE'), sql('SQLITE')] })).toBeNull()
  })

  it('is none where every store refuses it, as a statement that is not Cypher is', () => {
    expect(divergence({ stores: [refused('POSTGRES'), refused('ORACLE'), refused('SQLITE')] })).toBeNull()
  })

  it('names the stores that compile it, and each that refuses it with its refusal in its words', () => {
    expect(divergence({ stores: [sql('POSTGRES'), refused('ORACLE', 'On Oracle, not yet.'), sql('SQLITE')] })).toEqual({
      compiling: ['POSTGRES', 'SQLITE'],
      refusing: [{ store: 'ORACLE', refusal: 'On Oracle, not yet.' }],
    })
    expect(divergence({ stores: [refused('POSTGRES'), refused('ORACLE'), sql('SQLITE')] })).toEqual({
      compiling: ['SQLITE'],
      refusing: [refused('POSTGRES'), refused('ORACLE')],
    })
  })

  it('is said naming the stores, one or more on either side', () => {
    expect(divergenceNote(divergence({ stores: [sql('POSTGRES'), refused('ORACLE'), sql('SQLITE')] })!)).toBe('Only Postgres and SQLite compile this: Oracle refuses it.')
    expect(divergenceNote(divergence({ stores: [refused('POSTGRES'), refused('ORACLE'), sql('SQLITE')] })!)).toBe('Only SQLite compiles this: Postgres and Oracle refuse it.')
  })
})
