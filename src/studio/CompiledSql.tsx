import { CodeBlock } from '@liberation-data/desk/react'
import { DATABASE_NAMES } from './database'
import type { CompiledSql } from './database'

/**
 * What a statement compiles to, as given: shown beside the editor as it is typed. A refusal is announced to a screen
 * reader; `quiet`, beside the editor, it is not, as it changes at every pause in typing.
 */
export function CompiledSqlBody({ compiled, quiet = false }: { compiled: CompiledSql; quiet?: boolean }) {
  if ('native' in compiled) {
    const name = DATABASE_NAMES[compiled.native] ?? compiled.native
    return (
      <div className="studio-hint">
        <h2>Runs natively on {name}</h2>
        <p>Drivine sends the Cypher as it is written, and {name} runs it: there is no SQL.</p>
      </div>
    )
  }
  const store = DATABASE_NAMES[compiled.store]
  if ('refusal' in compiled) {
    return (
      <div className="studio-hint">
        <h2>Not compiled to SQL for {store}</h2>
        <p role={quiet ? undefined : 'status'}>{compiled.refusal}</p>
      </div>
    )
  }
  return (
    <div className="studio-sql">
      {compiled.warnings.map(warning => <p key={warning} className="desk-text-small desk-text-muted">{warning}</p>)}
      {compiled.setup.length > 0 && <CodeBlock label={`Run first on ${store}`} code={compiled.setup.map(it => (it.trimEnd().endsWith(';') ? it : `${it};`)).join('\n\n')} />}
      <CodeBlock label={`SQL on ${store}`} code={compiled.sql} />
      {compiled.parameters.length > 0 && (
        <section aria-label="Parameters bound by name">
          <h3 className="desk-text-small">Parameters, bound by name</h3>
          <dl className="studio-sql-parameters">
            {compiled.parameters.map(({ name, value }) => (
              <div key={name}><dt>${name}</dt><dd>{value}</dd></div>
            ))}
          </dl>
        </section>
      )}
    </div>
  )
}
