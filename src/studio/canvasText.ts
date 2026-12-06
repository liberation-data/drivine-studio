/**
 * Desk's text sizes for what CSS can't size: a canvas, such as the graph view's, draws its labels at a number of
 * pixels. A Desk text token (`--desk-text-caption` …) may be a `calc()` of Desk's text scale (Desk 0.50,
 * `--desk-text-scale`), which `getComputedStyle` gives back as written, so the size is measured: an element sized by
 * the token, its font size as the browser works it out.
 */

/** A CSS length in px as a number of pixels (`11px`, `10.5px`), or `fallback` where it is none. */
export const pxOf = (value: string, fallback: number): number => {
  const match = /^\s*([\d.]+)px\s*$/.exec(value)
  const px = match ? Number(match[1]) : NaN
  return Number.isFinite(px) && px > 0 ? px : fallback
}

/** The pixels the Desk text token `token` sizes text at inside `within`, or `fallback` where it can't be worked out. */
export const textPx = (within: HTMLElement, token: string, fallback: number): number => {
  const probe = document.createElement('span')
  probe.style.position = 'absolute'
  probe.style.visibility = 'hidden'
  probe.style.fontSize = `var(${token})`
  within.appendChild(probe)
  try {
    return pxOf(getComputedStyle(probe).fontSize, fallback)
  } finally {
    probe.remove()
  }
}

/**
 * Calls `listener` when the text size `measure` gives changes: Desk sets its text scale on the page's root, so a change
 * of the root's attributes is when it may have. Gives back what stops it.
 */
export const onTextSizeChange = (measure: () => number, listener: () => void): (() => void) => {
  let last = measure()
  const observer = new MutationObserver(() => {
    const now = measure()
    if (now !== last) {
      last = now
      listener()
    }
  })
  observer.observe(document.documentElement, { attributes: true })
  return () => observer.disconnect()
}
