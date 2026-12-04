import { describe, expect, it } from 'vitest'
import { compileSql } from './compiledSql'
import { SharedCypherCompiler } from '@liberation-data/drivine/cypher/SharedCypherCompiler'

describe('the SQL a statement compiles to', () => {
  it('is the statement as written, on each store, its parameters bound by name rather than filled in', () => {
    for (const store of ['POSTGRES', 'ORACLE', 'SQLITE'] as const) {
      const compiled = compileSql('MATCH (p:Person) WHERE p.age > $age RETURN p.name AS name', store, 'g', { age: 40 })
      if (!('sql' in compiled)) throw new Error(`${store} refused it`)
      expect(compiled.store).toBe(store)
      expect(compiled.sql).toContain('g_node')
      expect(compiled.sql).toContain('$_cy_age')
      expect(compiled.sql).not.toContain('40')
      expect(compiled.parameters).toContainEqual({ name: '_cy_age', value: '40' })
      // Not the statement the studio wraps it in, to read each node whole.
      expect(compiled.sql).not.toContain('studio_c0')
    }
  })

  it('is the SQL Drivine runs, on Oracle as on the others: compiled with the graph Drivine gives the compiler', () => {
    const cypher = 'MATCH (p:Person {name: $name}) WHERE p.age > $age RETURN p.name AS name, p AS p'
    const parameters = { name: 'Ada', age: 40.5 }
    for (const [store, drivine] of [['POSTGRES', 'postgres'], ['ORACLE', 'oracle'], ['SQLITE', 'sqlite']] as const) {
      const compiled = compileSql(cypher, store, 'g', parameters)
      if (!('sql' in compiled)) throw new Error(compiled.refusal)
      expect(compiled.sql).toBe(new SharedCypherCompiler(drivine, { name: 'g' }).compile(cypher, parameters).sql)
    }
  })

  it('gives a map parameter as Drivine binds it: a map, though a key of it looks like a tag', () => {
    const compiled = compileSql('RETURN $m.a AS a', 'SQLITE', 'g', { m: { a: 1, $t: 'x' } })
    if (!('sql' in compiled)) throw new Error(compiled.refusal)
    expect(compiled.parameters.map(it => it.name)).toEqual(['_cy_m'])
    expect(JSON.parse(compiled.parameters.at(0)?.value ?? '')).toEqual({ a: 1, $$t: 'x' })
  })

  it('gives what a write runs first, on Postgres', () => {
    const compiled = compileSql('CREATE (n:Person {name: $name})', 'POSTGRES', 'g', { name: 'Ada' })
    if (!('sql' in compiled)) throw new Error(compiled.refusal)
    expect(compiled.setup.length).toBeGreaterThan(0)
  })

  it('gives the compiler’s refusal in its own words: of a statement it doesn’t take, of one that isn’t Cypher, of a parameter with no value', () => {
    expect(compileSql('MATCH p = ()-->() RETURN p', 'SQLITE', 'g')).toEqual({
      store: 'SQLITE', refusal: expect.stringMatching(/^A path is not a value drivine gives the same on each store/),
    })
    expect(compileSql('MATCH (n RETURN n', 'ORACLE', 'g')).toEqual({ store: 'ORACLE', refusal: expect.stringMatching(/^The statement is not Cypher, at line 1/) })
    expect(compileSql('RETURN $x AS x', 'POSTGRES', 'g')).toEqual({ store: 'POSTGRES', refusal: 'The statement has a parameter $x, and no value is bound to it.' })
  })
})
