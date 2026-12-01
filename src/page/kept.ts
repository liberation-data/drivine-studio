/** What the page keeps between visits, as JSON by name. */
export interface Kept {
  get(name: string): unknown
  set(name: string, value: unknown): void
}

/**
 * Kept in the browser's own storage where it lets it be, and else for as long as the page is open: a private window may
 * have none, or refuse it. What was written last is what is read, whether or not it could be kept.
 */
export function kept(storage: () => Pick<Storage, 'getItem' | 'setItem'> | undefined = () => window.localStorage, prefix = 'drivine-studio.page.'): Kept {
  const unkept = new Map<string, unknown>()
  return {
    get(name) {
      if (unkept.has(name)) return unkept.get(name)
      try {
        return JSON.parse(storage()?.getItem(prefix + name) ?? 'null') as unknown
      } catch {
        return null
      }
    },
    set(name, value) {
      try {
        const there = storage()
        if (!there) throw new Error('none')
        there.setItem(prefix + name, JSON.stringify(value))
        unkept.delete(name)
      } catch {
        unkept.set(name, value)
      }
    },
  }
}
