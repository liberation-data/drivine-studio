import { describe, expect, it } from 'vitest'
import { pxOf } from './canvasText'

describe('pxOf', () => {
  it('reads a length in px as its pixels', () => {
    expect(pxOf('11px', 9)).toBe(11)
    expect(pxOf(' 12.5px ', 9)).toBe(12.5)
  })

  it('gives the fallback for what is no length in px', () => {
    // A token written as a calc() of Desk's text scale, as getComputedStyle gives a custom property back.
    expect(pxOf('calc(11px * var(--desk-text-scale))', 9)).toBe(9)
    expect(pxOf('', 9)).toBe(9)
    expect(pxOf('1em', 9)).toBe(9)
    expect(pxOf('0px', 9)).toBe(9)
  })
})
