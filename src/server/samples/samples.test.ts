import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listConnections } from '../connections'
import { forget, readRows, run } from '../datasources'
import { makeSample, sample, samples, statements } from './index'

// A load that fails at its nth statement (`failAt`), and what the connections were as it ran: otherwise Drivine's own.
const load = vi.hoisted(() => ({ failAt: 0, ran: 0, listedMeanwhile: [] as string[][] }))
vi.mock('../datasources', async original => {
  const real = await original<typeof import('../datasources')>()
  return {
    ...real,
    readRows: (async (...args: Parameters<typeof real.readRows>) => {
      if (args[4] !== undefined && args[5]?.writes) {
        load.ran++
        load.listedMeanwhile.push((await listConnections()).map(c => c.name))
        if (load.ran === load.failAt) throw new Error('the disk is full')
      }
      return real.readRows(...args)
    }) as typeof real.readRows,
  }
})

let home: string
const saved = process.env.DRIVINE_STUDIO_HOME
beforeEach(async () => {
  Object.assign(load, { failAt: 0, ran: 0, listedMeanwhile: [] })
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
    // The query opened draws a graph, its nodes with their labels, so the legend and icons have something to show: it
    // returns the nodes beside the relationship, as a relationship alone draws its ends without labels.
    const opened = await run(made.connection, made.query!.cypher, {}, 50)
    expect([opened.graph.nodes.length > 0, opened.graph.relationships.length > 0]).toEqual([true, true])
    expect(opened.graph.nodes.every(n => n.labels.length > 0), 'every node drawn has its labels').toBe(true)
    expect(made.connection).toMatchObject({ type: 'SQLITE', name: sample(id).title, graph: 'drivine' })
    expect(made.connection.allowWrites).toBeUndefined()
    await forget(made.connection.id)
  }, 120_000)

  it('orders the quickest recipes by their time to cook, not by how it is written', async () => {
    const made = await makeSample('kitchen')
    const quickest = sample('kitchen').queries.find(q => q.title === 'The quickest recipes')!
    const answered = await readRows(made.connection, quickest.cypher, {}, 50, v => v)
    expect(answered.rows.map(row => row[0])).toEqual(['Guacamole', 'Omelette aux fines herbes', 'Miso soup', 'Spaghetti al pomodoro', 'Fish tacos'])
    await forget(made.connection.id)
  })

  it('makes a second copy of a sample beside the first, never over it', async () => {
    const first = await makeSample('kitchen')
    const second = await makeSample('kitchen')
    expect([first.connection.database, second.connection.database]).toEqual([join(home, 'samples', 'kitchen.db'), join(home, 'samples', 'kitchen-2.db')])
    await forget(first.connection.id)
    await forget(second.connection.id)
  })

  it('makes two at once, each in a file of its own', async () => {
    const made = await Promise.all([makeSample('kitchen'), makeSample('kitchen')])
    expect(made.map(m => m.connection.database).sort()).toEqual([join(home, 'samples', 'kitchen-2.db'), join(home, 'samples', 'kitchen.db')])
    for (const m of made) await forget(m.connection.id)
  })

  it('lists no connection to a graph still loading: it is added once the sample is in', async () => {
    const made = await makeSample('kitchen')
    expect(load.listedMeanwhile.length).toBe(statements('kitchen').length)
    expect(load.listedMeanwhile.every(names => names.length === 0)).toBe(true)
    expect((await listConnections()).map(c => c.id)).toEqual([made.connection.id])
    await forget(made.connection.id)
  })

  it('where a statement fails, says why, and leaves neither a connection nor a half-made file', async () => {
    load.failAt = 3
    await expect(makeSample('kitchen')).rejects.toThrow('The sample graph Kitchen didn\'t load: the disk is full')
    expect(await listConnections()).toEqual([])
    expect(await readdir(join(home, 'samples'))).toEqual([])
    // So the next has the sample's own name, not kitchen-2.db beside a broken one.
    load.failAt = 0
    const made = await makeSample('kitchen')
    expect(made.connection.database).toBe(join(home, 'samples', 'kitchen.db'))
    await forget(made.connection.id)
  })

  it('refuses a sample there is none of', async () => {
    await expect(makeSample('nope')).rejects.toThrow('There is no sample graph nope.')
  })
})
