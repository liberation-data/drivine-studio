import { afterEach, describe, expect, it, vi } from 'vitest'
import { onTextSizeChange, pxOf, textPx } from './canvasText'

afterEach(() => {
  vi.unstubAllGlobals()
})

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

// No DOM here: an element that holds children, and a computed style that reads the probe's font size.
describe('textPx', () => {
  const within = () => {
    const children = new Set<object>()
    return {
      children,
      appendChild: (child: { remove: () => void }) => {
        children.add(child)
        child.remove = () => children.delete(child)
      },
    }
  }

  it("measures the token's size on a probe, then takes the probe away", () => {
    const element = within()
    vi.stubGlobal('document', { createElement: () => ({ style: {} as Record<string, string> }) })
    vi.stubGlobal('getComputedStyle', (probe: { style: { fontSize: string } }) => {
      expect(element.children.has(probe)).toBe(true)
      return { fontSize: probe.style.fontSize === 'var(--desk-text-caption)' ? '13.75px' : '' }
    })
    expect(textPx(element as unknown as HTMLElement, '--desk-text-caption', 11)).toBe(13.75)
    expect(element.children.size).toBe(0)
  })

  it("takes the probe away when the size can't be read", () => {
    const element = within()
    vi.stubGlobal('document', { createElement: () => ({ style: {} }) })
    vi.stubGlobal('getComputedStyle', () => {
      throw new Error('no style')
    })
    expect(() => textPx(element as unknown as HTMLElement, '--desk-text-caption', 11)).toThrow()
    expect(element.children.size).toBe(0)
  })
})

describe('onTextSizeChange', () => {
  // A MutationObserver run by hand: `mutate` is the root's attributes changing.
  const observing = () => {
    const observers = new Set<() => void>()
    vi.stubGlobal('document', { documentElement: {} })
    vi.stubGlobal(
      'MutationObserver',
      class {
        constructor(private readonly callback: () => void) {}
        observe() {
          observers.add(this.callback)
        }
        disconnect() {
          observers.delete(this.callback)
        }
      },
    )
    return { mutate: () => observers.forEach(callback => callback()), observers }
  }

  it('calls the listener only when the measured size changes', () => {
    const { mutate } = observing()
    let size = 11
    const listener = vi.fn()
    onTextSizeChange(() => size, listener)
    mutate()
    expect(listener).not.toHaveBeenCalled()
    size = 13.75
    mutate()
    expect(listener).toHaveBeenCalledTimes(1)
    mutate()
    expect(listener).toHaveBeenCalledTimes(1)
    size = 11
    mutate()
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('stops when disposed', () => {
    const { mutate, observers } = observing()
    let size = 11
    const listener = vi.fn()
    const stop = onTextSizeChange(() => size, listener)
    stop()
    expect(observers.size).toBe(0)
    size = 13.75
    mutate()
    expect(listener).not.toHaveBeenCalled()
  })
})
