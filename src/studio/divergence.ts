import type { SqlCompiled, StoreComparison } from './database'

type Store = SqlCompiled['store']
type Refused = Extract<SqlCompiled, { refusal: string }>

/**
 * Where the stores part ways over a statement: some compile it and some refuse it. Only that is called out. The SQL
 * itself always differs between dialects, so a line-by-line comparison of it would say nothing worth reading. None
 * where every store compiles it, or every store refuses it.
 */
export interface Divergence {
  compiling: Store[]
  refusing: Refused[]
}

export function divergence(comparison: StoreComparison): Divergence | null {
  const refusing = comparison.stores.filter((it): it is Refused => 'refusal' in it)
  if (refusing.length === 0 || refusing.length === comparison.stores.length) return null
  return { compiling: comparison.stores.filter(it => !('refusal' in it)).map(it => it.store), refusing }
}
