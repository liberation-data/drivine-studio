import { DATABASE_NAMES } from './database'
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

/** The note that calls a divergence out, naming the stores: "Only Postgres and SQLite compile this: Oracle refuses it." */
export function divergenceNote(parted: Divergence): string {
  const names = (stores: readonly Store[]) => stores.map(store => DATABASE_NAMES[store]).join(' and ')
  const refusing = parted.refusing.map(it => it.store)
  return `Only ${names(parted.compiling)} ${parted.compiling.length === 1 ? 'compiles' : 'compile'} this: ${names(refusing)} ${refusing.length === 1 ? 'refuses' : 'refuse'} it.`
}
