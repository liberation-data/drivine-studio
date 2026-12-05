import { CompiledSqlBody } from './CompiledSql'
import { DATABASE_NAMES } from './database'
import type { StoreComparison } from './database'
import { divergence } from './divergence'

/**
 * What a statement compiles to on each of Postgres, Oracle and SQLite: whether each compiles it, or refuses it in its
 * words; where some compile it and some refuse it, that, called out; then each one's SQL. The SQL isn't compared line
 * by line: dialects always differ, and the difference says nothing worth reading.
 */
export function StoreCompare({ comparison }: { comparison: StoreComparison }) {
  const parted = divergence(comparison)
  const names = (stores: readonly (keyof typeof DATABASE_NAMES)[]) => stores.map(store => DATABASE_NAMES[store]).join(' and ')
  return (
    <div className="studio-compare">
      <p className="desk-text-small desk-text-muted">
        Compiled for each SQL store, and not run. Neo4j, Memgraph and FalkorDB aren&apos;t here: they run the Cypher itself.
      </p>
      {parted && (
        <p className="studio-compare-parted desk-text-small" role="note">
          Only {names(parted.compiling)} {parted.compiling.length === 1 ? 'compiles' : 'compile'} this: {names(parted.refusing.map(it => it.store))}{' '}
          {parted.refusing.length === 1 ? 'refuses' : 'refuse'} it.
        </p>
      )}
      <ul className="studio-compare-stores" aria-label="Each store">
        {comparison.stores.map(it => (
          <li key={it.store} data-refused={'refusal' in it ? '' : undefined}>
            <strong>{DATABASE_NAMES[it.store]}</strong>{' '}
            {'refusal' in it ? <span>refuses it: {it.refusal}</span> : <span className="desk-text-muted">compiles it</span>}
          </li>
        ))}
      </ul>
      {comparison.stores.filter(it => !('refusal' in it)).map(it => <CompiledSqlBody key={it.store} compiled={it} />)}
    </div>
  )
}
