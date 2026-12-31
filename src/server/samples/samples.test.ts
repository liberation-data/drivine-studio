import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { forget, readRows } from '../datasources'
import { makeSample, sample, samples, statements } from './index'

let home: string
const saved = process.env.DRIVINE_STUDIO_HOME
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'studio-samples-'))
  process.env.DRIVINE_STUDIO_HOME = home
})
afterEach(async () => {
  if (saved === undefined) delete process.env.DRIVINE_STUDIO_HOME
  else process.env.DRIVINE_STUDIO_HOME = saved
  await rm(home, { recursive: true, force: true })
})

describe('the samples', () => {
  it('lists each with what its sample.json says', () => {
    expect(samples().map(s => s.id)).toContain('northwind')
    expect(sample('northwind').licence).toBe('MIT')
    expect(statements('northwind').length).toBeGreaterThan(5)
  })

  it.each(samples().map(s => s.id))('makes %s on a new SQLite file, with the nodes and relationships it says', async id => {
    const started = Date.now()
    const made = await makeSample(id)
    process.stdout.write(`${id}: ${Date.now() - started} ms\n`)
    const nodes = await readRows(made.connection, 'MATCH (n) RETURN count(n) AS n', {}, 1, v => v)
    const relationships = await readRows(made.connection, 'MATCH ()-[r]->() RETURN count(r) AS n', {}, 1, v => v)
    expect([nodes.rows[0], relationships.rows[0]]).toEqual([[sample(id).nodes], [sample(id).relationships]])
    // Each saved query answers, as its title says it will: some rows, on the graph just made.
    for (const query of sample(id).queries) {
      const answered = await readRows(made.connection, query.cypher, {}, 50, v => v)
      expect(answered.rows.length, query.title).toBeGreaterThan(0)
    }
    expect(made.query).toEqual(sample(id).queries[0])
    expect(made.connection).toMatchObject({ type: 'SQLITE', name: sample(id).title, graph: 'drivine' })
    expect(made.connection.allowWrites).toBeUndefined()
    await forget(made.connection.id)
  }, 120_000)

  it('makes a second copy of a sample beside the first, never over it', async () => {
    const first = await makeSample('kitchen')
    const second = await makeSample('kitchen')
    expect([first.connection.database, second.connection.database]).toEqual([join(home, 'samples', 'kitchen.db'), join(home, 'samples', 'kitchen-2.db')])
    await forget(first.connection.id)
    await forget(second.connection.id)
  })

  it('refuses a sample there is none of', async () => {
    await expect(makeSample('nope')).rejects.toThrow('There is no sample graph nope.')
  })
})
