import { describe, expect, it } from 'vitest'
import type { Fragment, Property } from './api'
import type { Cell } from './database'
import { chipText, collapsedCell, collapsedValue, ITEMS_OVER, NUMBERS_OVER, vectorProperty } from './largeValues'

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

  it('reads the fragment a node was loaded as, or for a node from Cypher each fragment whose labels it carries', () => {
    expect(vectorProperty([doc], { fragment: 'Doc', labels: ['Doc'] }, 'embedding')).toBe(true)
    expect(vectorProperty([doc], { fragment: '', labels: ['Doc', 'Extra'] }, 'embedding')).toBe(true)
    expect(vectorProperty([doc], { fragment: '', labels: ['Other'] }, 'embedding')).toBe(false)
    expect(vectorProperty([doc], { fragment: 'Doc', labels: ['Doc'] }, 'tags')).toBe(false)
    expect(vectorProperty([], { fragment: '', labels: ['Doc'] }, 'embedding')).toBe(false)
  })

  it('matches the property by the name it is stored under too', () => {
    const stored = { ...doc, properties: [prop('embedding', { stored: 'emb', vector: { similarity: 'cosine' } })] } as unknown as Fragment
    expect(vectorProperty([stored], { fragment: 'Doc', labels: ['Doc'] }, 'emb')).toBe(true)
  })
})
