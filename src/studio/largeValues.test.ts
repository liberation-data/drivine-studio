import { describe, expect, it } from 'vitest'
import type { Fragment, Property } from './api'
import type { Cell } from './database'
import { graphOf, plainOf } from './results'
import { chipText, collapsedCell, collapsedValue, holdsCollapsed, ITEMS_OVER, NUMBERS_OVER, vectorProperty } from './largeValues'

const numbers = (n: number) => Array.from({ length: n }, (_, i) => i / 10)
const cells = (values: unknown[]): Cell => ({ kind: 'list', items: values.map(value => (value === null ? { kind: 'null' } : { kind: 'value', value: value as number | string })) })

describe('a large list, collapsed by its size alone (#195)', () => {
  it('collapses more than NUMBERS_OVER numbers, and keeps that many inline', () => {
    expect(collapsedValue(numbers(NUMBERS_OVER))).toBeNull()
    expect(collapsedValue(numbers(NUMBERS_OVER + 1))).toEqual({ count: NUMBERS_OVER + 1, numbers: true, vector: false })
    expect(collapsedCell(cells(numbers(1536)))).toEqual({ count: 1536, numbers: true, vector: false })
  })

  it('collapses more than ITEMS_OVER items of any kind, and keeps that many inline', () => {
    const words = Array.from({ length: ITEMS_OVER }, (_, i) => `w${i}`)
    expect(collapsedValue(words)).toBeNull()
    expect(collapsedValue([...words, 'one more'])).toEqual({ count: ITEMS_OVER + 1, numbers: false, vector: false })
    // A list mostly of numbers, with one that isn't, is items: no shape is guessed at.
    expect(collapsedCell(cells([...numbers(40), 'x']))).toBeNull()
    expect(collapsedValue([...numbers(40), null])).toBeNull()
  })

  it('collapses no value that isn\'t a list', () => {
    expect(collapsedValue('x'.repeat(10_000))).toBeNull()
    expect(collapsedValue({ a: numbers(100) })).toBeNull()
    expect(collapsedCell({ kind: 'value', value: 1 })).toBeNull()
  })

  it('says an embedding only where it is told the property is a vector, and only of numbers', () => {
    expect(chipText(collapsedValue(numbers(1536)) as never)).toBe('[1536 numbers]')
    expect(chipText(collapsedValue(numbers(1536), true) as never)).toBe('[embedding · 1536 dims]')
    expect(chipText(collapsedValue(Array.from({ length: 70 }, () => 'x'), true) as never)).toBe('[70 items]')
  })
})

describe('whether the model declares a node\'s property a vector', () => {
  const prop = (name: string, more: Partial<Property> = {}): Property => ({ name, stored: name, type: 'list', nullable: true, ...more })
  const doc = { id: 'f1', name: 'Doc', module: 'm', labels: ['Doc'], properties: [prop('embedding', { vector: { similarity: 'cosine', dimensions: 1536 } }), prop('tags')] } as unknown as Fragment

  it('reads each fragment whose labels the node carries, as the Canvas loads it and as Cypher gives it', () => {
    expect(vectorProperty([doc], { labels: ['Doc'] }, 'embedding')).toBe(true)
    expect(vectorProperty([doc], { labels: ['Doc', 'Extra'] }, 'embedding')).toBe(true)
    expect(vectorProperty([doc], { labels: ['Other'] }, 'embedding')).toBe(false)
    expect(vectorProperty([doc], { labels: ['Doc'] }, 'tags')).toBe(false)
    expect(vectorProperty([], { labels: ['Doc'] }, 'embedding')).toBe(false)
  })

  it('matches no fragment by its name, which a node from Cypher only seems to give as its first label', () => {
    // graphOf gives a Cypher node its first label as `fragment`: a fragment named so, of other labels, is not its own.
    const named = { ...doc, name: 'Note', labels: ['Document'] } as unknown as Fragment
    expect(vectorProperty([named], graphOf({ nodes: [{ id: '1', labels: ['Note'], properties: {} }], relationships: [] }).graph.nodes[0]!, 'embedding')).toBe(false)
  })

  it('matches no node to a fragment with no labels, and a subtype only where the node carries all of its labels', () => {
    expect(vectorProperty([{ ...doc, labels: [] } as unknown as Fragment], { labels: ['Doc'] }, 'embedding')).toBe(false)
    const special = { ...doc, name: 'Special', labels: ['Doc', 'Special'] } as unknown as Fragment
    const plain = { ...doc, properties: [prop('embedding')] } as unknown as Fragment
    expect(vectorProperty([plain, special], { labels: ['Doc'] }, 'embedding')).toBe(false)
    expect(vectorProperty([plain, special], { labels: ['Special', 'Doc'] }, 'embedding')).toBe(true)
  })

  it('takes no vector from a fragment the code no longer declares', () => {
    expect(vectorProperty([{ ...doc, removed: true } as Fragment], { labels: ['Doc'] }, 'embedding')).toBe(false)
  })

  it('matches the property by the name it is stored under', () => {
    const stored = { ...doc, properties: [prop('embedding', { stored: 'emb', vector: { similarity: 'cosine' } })] } as unknown as Fragment
    expect(vectorProperty([stored], { labels: ['Doc'] }, 'emb')).toBe(true)
  })

  it('matches no property by its declared name where that is not the name it is stored under, which a node is keyed by', () => {
    // A node's properties come back keyed as the store holds them: `embedding` here is `legacy`'s, not the vector's.
    const renamed = { ...doc, properties: [prop('embedding', { stored: 'vec', vector: { similarity: 'cosine' } }), prop('legacy', { stored: 'embedding' })] } as unknown as Fragment
    expect(vectorProperty([renamed], { labels: ['Doc'] }, 'embedding')).toBe(false)
    expect(vectorProperty([renamed], { labels: ['Doc'] }, 'vec')).toBe(true)
  })
})

describe('a large list\'s values, for Copy as JSON', () => {
  it('keeps a nested list and a map whole, never as a chip\'s text', () => {
    const inner: Cell = cells(numbers(40))
    expect(plainOf({ kind: 'list', items: [inner, { kind: 'map', entries: [{ key: 'v', value: inner }] }] }))
      .toEqual([numbers(40), { v: numbers(40) }])
  })
})

describe('a list or a map of a row holding a large list', () => {
  it('is told at any depth, so its cell opens the whole of it', () => {
    const large = cells(numbers(40))
    expect(holdsCollapsed({ kind: 'map', entries: [{ key: 'v', value: large }] })).toBe(true)
    expect(holdsCollapsed({ kind: 'list', items: [{ kind: 'map', entries: [{ key: 'v', value: large }] }] })).toBe(true)
    expect(holdsCollapsed({ kind: 'list', items: [cells(numbers(3))] })).toBe(false)
    expect(holdsCollapsed(large)).toBe(false)
  })
})
