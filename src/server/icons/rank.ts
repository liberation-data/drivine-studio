/*
 * The icons nearest a label's words, from the vectors of their words: of no file or model, so a page ranks them as the
 * server does (#78).
 */

/** Each icon's words as a unit vector, in bytes at 127 to 1, made by `model` (scripts/icon-vectors.mjs). */
export interface Vectors {
  model: string
  dimensions: number
  names: string[]
  values: Int8Array
}

/** An icon the model found for a label, and how near, from -1 to 1. */
export interface Pick {
  icon: string
  score: number
}

/**
 * The icon nearest a unit vector, of those `allowed` takes: the stored vectors are unit vectors in bytes, at 127 to 1.
 */
export function nearestTo(query: number[], icons: Vectors, allowed: (icon: string) => boolean = () => true): Pick {
  return rankTo(query, icons, allowed, 1)[0] ?? { icon: icons.names[0]!, score: -Infinity }
}

/** The `count` icons nearest a unit vector, nearest first, of those `allowed` takes. */
export function rankTo(query: number[], icons: Vectors, allowed: (icon: string) => boolean, count: number): Pick[] {
  // The nearest so far, nearest first: few enough that keeping them in order as each icon is scored is cheap.
  const best: { at: number; dot: number }[] = []
  if (count < 1) return []
  for (let i = 0; i < icons.names.length; i++) {
    if (!allowed(icons.names[i]!)) continue
    let dot = 0
    for (let j = 0; j < icons.dimensions; j++) dot += query[j]! * icons.values[i * icons.dimensions + j]!
    if (best.length === count && dot <= best[count - 1]!.dot) continue
    const at = best.findIndex(it => dot > it.dot)
    best.splice(at < 0 ? best.length : at, 0, { at: i, dot })
    if (best.length > count) best.pop()
  }
  return best.map(it => ({ icon: icons.names[it.at]!, score: it.dot / 127 }))
}
