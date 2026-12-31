import {
  Alert, Button, Checkbox, CodeBlock, Disclosure, Led, Loading, menuAction, menuSeparator, Pane, PaneHeader, PopUpButton, Sheet, Spinner, Split, TextField,
  Toolbar, useContextMenu,
} from '@liberation-data/desk/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useStudio } from './App'
import { dockerCommand, dockerFix, fillFor, foundName, listed, sameKind, written } from './docker'
import type { DockerFix, DockerStatus } from './docker'
import { addConnection, connectionDocker, connectionDockerAction, DATABASE_NAMES, DATABASE_TYPES, dockerAction, dockerStatus, freeDockerPort, makeGraph, removeConnection, RUNS_CYPHER, testConnection, updateConnection } from './database'
import type { ConnectionInput, DatabaseType, StudioConnection } from './database'
import { down, lampOf, nameOf } from './connectionMenu'
import { NoGraph } from './fetching'
import { filePicker } from './nativeMenu'
import { deskHost } from './hosted'
import { hostedByDesk } from './hostedDesk'
import { useOnline } from './online'
import { NewSampleGraph } from './NewSampleGraph'
import type { MadeSampleGraph } from './NewSampleGraph'

// `noGraph`: the database has no graph, and the studio can make it there, if asked to (Create the Graph).
// `inUse`: another application has the SQLite file open, so Studio reads a copy of it and writes nothing to it (#251).
type Test = { state: 'testing' } | { state: 'passed'; milliseconds: number; inUse?: boolean } | { state: 'failed'; message: string; noGraph?: boolean }
/** What the editor shows: a connection, a new one not yet added, or nothing. */
type Chosen = string | 'new' | null

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/*
 * The connections beside the one chosen, in one window: a click on one shows it to edit, with what acts on it (Test,
 * Use) beside it. Long enough to want room of its own, the editor is not a sheet over the list it was chosen from.
 */
export function Connections() {
  const { connections, connectionProblem, reloadConnections, connection: active, chooseConnection, openInCypher } = useStudio()
  // A lamp beside each that can be tried: up, or not running (see down).
  const up = useOnline((connections ?? []).filter(c => RUNS_CYPHER.includes(c.type)).map(c => c.id))
  const [chosen, setChosen] = useState<Chosen>(() => active?.id ?? null)
  // Where to go once unsaved changes are let go of, while that is being asked.
  const [leaving, setLeaving] = useState<{ to: Chosen } | null>(null)
  const [dirty, setDirty] = useState(false)
  const [removing, setRemoving] = useState<StudioConnection | null>(null)
  // A database to make in Docker: asked for in a sheet, then the connection made for it, started as it opens.
  const [makingInDocker, setMakingInDocker] = useState(false)
  // Hosted, none: the studio runs no containers (#267).
  const offered = useMemo(() => containersOffered(hostedByDesk()), [])
  // A sample graph to make (#76), asked for in a sheet. Hosted, none: it is a file made in the studio's home.
  const [makingSample, setMakingSample] = useState(false)
  const samplesShown = useMemo(() => samplesOffered(hostedByDesk()), [])
  // Made: chosen and used, and its first saved query opened in Cypher, so there is something to look at at once.
  const sampleMade = ({ connection, query }: MadeSampleGraph) => {
    setMakingSample(false)
    setDirty(false)
    setChosen(connection.id)
    reloadConnections()
    chooseConnection(connection.id)
    if (query) openInCypher(query.cypher, '', undefined, connection.id)
  }
  const [startFor, setStartFor] = useState<string | null>(null)
  const [tests, setTests] = useState<Record<string, Test>>({})
  const [problem, setProblem] = useState<string | null>(null)

  // Something is always shown once there is something to show: the one in use, else the first.
  const shown = chosen === 'new' ? 'new' : (connections?.find(c => c.id === chosen) ?? connections?.find(c => c.id === active?.id) ?? connections?.[0] ?? null)

  const choose = (to: Chosen) => {
    const current = shown === 'new' ? 'new' : (shown?.id ?? null)
    if (to === current) return
    if (dirty) setLeaving({ to })
    else setChosen(to)
  }

  const test = (connection: StudioConnection) => {
    setTests(t => ({ ...t, [connection.id]: { state: 'testing' } }))
    testConnection(connection.id).then(
      ({ milliseconds, inUse }) => setTests(t => ({ ...t, [connection.id]: { state: 'passed', milliseconds, inUse } })),
      (e: unknown) => setTests(t => ({ ...t, [connection.id]: { state: 'failed', message: message(e), noGraph: e instanceof NoGraph } })),
    )
  }

  const remove = (connection: StudioConnection) => {
    setRemoving(null)
    removeConnection(connection.id).then(() => {
      setDirty(false)
      setChosen(null)
      reloadConnections()
    }, (e: unknown) => setProblem(message(e)))
  }

  if (connectionProblem) {
    return (
      <div className="studio-hint" role="alert">
        <h2>The connections could not be read</h2>
        <p>{connectionProblem}</p>
        <Button onClick={reloadConnections}>Try again</Button>
      </div>
    )
  }
  if (!connections) return <Loading label="Reading the connections" />

  const list = (
    <Pane
      label="Connections"
      padded
      footer={
        <Toolbar label="Connection controls">
          <Button size="small" onClick={() => choose('new')} title="Add a connection">+</Button>
          <Button
            size="small"
            onClick={() => shown && shown !== 'new' && setRemoving(shown)}
            disabled={!shown || shown === 'new' || shown.source !== 'studio'}
            title="Remove the connection"
          >
            −
          </Button>
          {offered && <Button size="small" onClick={() => setMakingInDocker(true)} title="Run a new database in Docker, and connect to it">New in Docker…</Button>}
          {samplesShown && <Button size="small" onClick={() => setMakingSample(true)} title="Make a sample graph to look at, in a new SQLite file">New Sample Graph…</Button>}
        </Toolbar>
      }
    >
      {connections.length === 0 && shown !== 'new' && (
        <p className="desk-text-small desk-text-muted">
          None yet. Add one, or start the studio with Drivine&apos;s DATABASE_TYPE, DATABASE_HOST and the rest set.
        </p>
      )}
      <ul className="studio-entries" aria-label="Connections">
        {connections.map(c => (
          <ConnectionEntry
            key={c.id}
            connection={c}
            online={RUNS_CYPHER.includes(c.type) ? up[c.id] : undefined}
            chosen={shown !== 'new' && shown?.id === c.id}
            inUse={active?.id === c.id}
            test={tests[c.id]}
            onChoose={() => choose(c.id)}
            onUse={() => chooseConnection(c.id)}
            onTest={() => test(c)}
            onRemove={() => setRemoving(c)}
          />
        ))}
        {shown === 'new' && (
          <li>
            <button type="button" className="studio-entry" aria-current="true">
              <span className="studio-entry-name">New Connection</span>
            </button>
          </li>
        )}
      </ul>
      {problem && <p className="studio-bad desk-text-small" role="alert">{problem}</p>}
    </Pane>
  )

  return (
    <>
      <Split side={list} size={300} min={240} remember="drivine-studio.connections" label="Resize the list of connections">
        {shown ? (
          <ConnectionEditor
            // A different connection is a fresh draft.
            key={shown === 'new' ? 'new' : shown.id}
            editing={shown}
            inUse={shown !== 'new' && active?.id === shown.id}
            test={shown === 'new' ? undefined : tests[shown.id]}
            onTest={test}
            onUse={id => chooseConnection(id)}
            onNewInDocker={() => setMakingInDocker(true)}
            onDirty={setDirty}
            onSaved={saved => {
              setDirty(false)
              // A test of the settings it had says nothing of the ones it has now.
              setTests(({ [saved.id]: _, ...rest }) => rest)
              setChosen(saved.id)
              reloadConnections()
              // The first connection there is, is the one to use.
              if (!active) chooseConnection(saved.id)
            }}
            onCancelNew={() => {
              setDirty(false)
              setChosen(null)
            }}
            startDocker={shown !== 'new' && shown.id === startFor}
            onDockerStarted={() => setStartFor(null)}
          />
        ) : (
          <div className="studio-hint">
            <h2>No connections</h2>
            <p>Add the database the studio is to read: Neo4j, Memgraph, FalkorDB, Neptune, Postgres, Oracle or a SQLite file.</p>
            <Button onClick={() => choose('new')}>Add Connection</Button>
            {samplesShown && (
              <p className="desk-text-small desk-text-muted">
                Nothing to connect to yet? <Button size="small" onClick={() => setMakingSample(true)}>New Sample Graph…</Button>
              </p>
            )}
          </div>
        )}
      </Split>
      {samplesShown && makingSample && <NewSampleGraph onCancel={() => setMakingSample(false)} onMade={sampleMade} />}
      {offered && makingInDocker && (
        <NewInDocker
          connections={connections ?? []}
          onCancel={() => setMakingInDocker(false)}
          onMade={saved => {
            setMakingInDocker(false)
            setDirty(false)
            setChosen(saved.id)
            setStartFor(saved.id)
            reloadConnections()
            if (!active) chooseConnection(saved.id)
          }}
        />
      )}
      <Alert
        open={leaving !== null}
        title="Discard your changes?"
        message="The changes to this connection have not been saved."
        confirmLabel="Discard Changes"
        destructive
        onConfirm={() => {
          setDirty(false)
          setChosen(leaving?.to ?? null)
          setLeaving(null)
        }}
        onCancel={() => setLeaving(null)}
      />
      <Alert
        open={removing !== null}
        title={`Remove ${removing?.name ?? 'the connection'}?`}
        message="The studio forgets the connection and its password. The database is not touched."
        confirmLabel="Remove"
        destructive
        onConfirm={() => removing && remove(removing)}
        onCancel={() => setRemoving(null)}
      />
    </>
  )
}


/** What the database field is, for each kind of database. */
const DATABASE_FIELD: Record<DatabaseType, { label: string; help: string } | null> = {
  NEO4J: { label: 'Database', help: 'The server\'s default database when empty.' },
  MEMGRAPH: null,
  NEPTUNE: null,
  FALKORDB: { label: 'Graph', help: 'The graph to query: graph when empty.' },
  POSTGRES: { label: 'Database', help: 'The Postgres database to connect to, which can hold several graphs. Required.' },
  ORACLE: { label: 'Service name', help: 'Required, such as FREEPDB1.' },
  SQLITE: { label: 'File', help: 'The SQLite file an application using Drivine keeps its graph in. The studio never makes one.' },
}

/** The types whose graph names its tables, which the Graph field names: Drivine's SQL stores. */
const GRAPH_TYPES: readonly DatabaseType[] = ['POSTGRES', 'ORACLE', 'SQLITE']

/** What the Graph field of Postgres, Oracle and SQLite is, with the tables the graph named has: drivine's when it is empty, as the server trims it. */
export const graphHelp = (graph: string): string => {
  const name = graph.trim() || 'drivine'
  return `The graph within the database, kept in its own tables: here ${name}_node and ${name}_edge. drivine when empty.`
}

const DEFAULT_PORTS: Record<DatabaseType, string> = {
  NEO4J: '7687', MEMGRAPH: '7687', NEPTUNE: '8182', FALKORDB: '6379', POSTGRES: '5432', ORACLE: '1521', SQLITE: '',
}

interface Draft {
  name: string
  type: DatabaseType
  host: string
  port: string
  user: string
  password: string
  clearPassword: boolean
  database: string
  graph: string
  allowWrites: boolean
}

const draftOf = (editing: StudioConnection | 'new'): Draft =>
  editing === 'new'
    ? { name: '', type: 'NEO4J', host: 'localhost', port: '', user: '', password: '', clearPassword: false, database: '', graph: '', allowWrites: false }
    : {
        name: editing.name, type: editing.type, host: editing.host, port: editing.port ? String(editing.port) : '',
        user: editing.user ?? '', password: '', clearPassword: false, database: editing.database ?? '', graph: editing.graph ?? '',
        allowWrites: editing.allowWrites === true,
      }

/**
 * The draft as the server takes it. An empty field is left out, so the server's defaults apply. A SQLite file has no
 * host, port, user or password, so none is sent, even one typed while the draft was another type.
 */
export function inputOf(draft: Draft): ConnectionInput {
  const port = Number.parseInt(draft.port, 10)
  if (draft.type === 'SQLITE') {
    return {
      name: draft.name,
      type: draft.type,
      host: '',
      ...(draft.database ? { database: draft.database } : {}),
      ...(draft.graph ? { graph: draft.graph } : {}),
      ...(draft.allowWrites ? { allowWrites: true } : {}),
    }
  }
  return {
    name: draft.name,
    type: draft.type,
    host: draft.host,
    ...(Number.isFinite(port) ? { port } : {}),
    ...(draft.user ? { user: draft.user } : {}),
    ...(draft.password ? { password: draft.password } : {}),
    ...(draft.clearPassword && !draft.password ? { clearPassword: true } : {}),
    ...(draft.database && DATABASE_FIELD[draft.type] ? { database: draft.database } : {}),
    ...(draft.graph && GRAPH_TYPES.includes(draft.type) ? { graph: draft.graph } : {}),
    ...(draft.allowWrites ? { allowWrites: true } : {}),
  }
}

/** What the editor says of a read-only connection, in place of Allow writes. */
export const READ_ONLY_NOTE = 'Read-only: the studio only reads this connection. A statement that writes is refused before it is sent.'

/**
 * What the editor says under Allow writes, once it is on. Hosted, the world's connection only reads and can't be made to
 * write: one that writes is the person's own, added beside it, and what it writes is theirs to answer for.
 */
export const writesWarning = (hosted: boolean): string =>
  'Statements run in the Cypher window on this connection will change the database. Each is committed as it runs, and there is no undo.' +
  (hosted ? ' This is your own connection, apart from the world\'s, which only reads: what it writes is at your own risk.' : '')

/**
 * The offer to make the graph of a connection whose database has none (#176): never on its own, and said as what it is,
 * a schema write to that database, made with Drivine's own first connection whether or not the connection allows
 * writes, which is of the statements run on it. Tested again once made.
 */
export function MakeGraph({ connection, onMade }: { connection: StudioConnection; onMade: () => void }) {
  const [making, setMaking] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const graph = connection.graph || 'drivine'
  const make = () => {
    setMaking(true)
    setRefusal(null)
    makeGraph(connection.id).then(
      () => {
        setMaking(false)
        onMade()
      },
      (e: unknown) => {
        setMaking(false)
        setRefusal(message(e))
      },
    )
  }
  return (
    <div className="studio-make-graph">
      <p className="desk-text-small">
        Create the graph <code>{graph}</code> here: it adds the tables <code>{graph}_node</code> and <code>{graph}_edge</code> to
        this database, as an application using Drivine does when it first connects. It is a change to the database&apos;s
        schema, made whether or not the connection allows writes.
      </p>
      <Button size="small" onClick={make} disabled={making}>{making ? 'Creating the Graph…' : 'Create the Graph'}</Button>
      {refusal && <p className="desk-text-small studio-bad" role="alert">{refusal}</p>}
    </div>
  )
}

/** What a test says of a SQLite file another application has open (#251): that what is shown is a copy, written nothing. */
export const IN_USE = 'Another application has this file open, so Studio reads a copy, taken again as the file changes, and writes nothing to it.'

/** Under a connection whose last test passed on a SQLite file another application has open: {@link IN_USE}. */
export function InUseNote({ test }: { test: Test | undefined }) {
  return test?.state === 'passed' && test.inUse ? <p className="desk-text-small desk-text-muted" role="status">{IN_USE}</p> : null
}

/** How the last test went, after a connection's name: a tick and how long it took, or a cross. */
function TestMark({ test }: { test: Test }) {
  if (test.state === 'testing') return <span className="studio-test desk-text-small desk-text-muted" role="status">Testing…</span>
  return test.state === 'passed' ? (
    <span className="studio-test desk-text-small" role="status" aria-label={`Connected in ${test.milliseconds} ms`}>
      <span className="studio-test-passed" aria-hidden="true">✓</span>
      <span className="desk-text-muted">({test.milliseconds} ms)</span>
    </span>
  ) : (
    // Why, in full, is under the title: a driver's reason runs to sentences.
    <span className="studio-test desk-text-small" role="status" aria-label="Failed to connect">
      <span className="studio-bad" aria-hidden="true">✕</span>
      <span className="desk-text-muted">(failed)</span>
    </span>
  )
}

export interface EntryProps {
  readonly connection: StudioConnection
  readonly chosen: boolean
  readonly inUse: boolean
  readonly test: Test | undefined
  /** Whether it answers, tried every few seconds: undefined while first tried, or where it can't be. */
  readonly online: boolean | undefined
  readonly onChoose: () => void
  readonly onUse: () => void
  readonly onTest: () => void
  readonly onRemove: () => void
}

/** A connection in the list: a click shows it, a double-click uses it, and its menu holds what can be done to it. */
export function ConnectionEntry({ connection: c, chosen, inUse, test, online, onChoose, onUse, onTest, onRemove }: EntryProps) {
  const { target, menu } = useContextMenu({
    label: `Actions for ${c.name}`,
    items: () => [
      menuAction('Use', onUse, { disabled: inUse }),
      ...(RUNS_CYPHER.includes(c.type) ? [menuAction('Test', onTest, { disabled: test?.state === 'testing' })] : []),
      ...(c.source === 'studio' ? [menuSeparator(), menuAction('Remove…', onRemove)] : []),
    ],
  })
  return (
    <li>
      <button
        type="button"
        className="studio-entry studio-connection-entry"
        aria-current={chosen ? 'true' : undefined}
        onClick={onChoose}
        onDoubleClick={onUse}
        {...target}
      >
        <span className="studio-entry-name">
          <Led color={lampOf(online)} label={online === undefined ? undefined : online ? 'Up' : down(c.type, c.problem).replace(/^./, first => first.toUpperCase())} />
          <span className="studio-connection-name" title={c.name}>{c.name}</span>
          {test && test.state !== 'testing' && (
            <span className={test.state === 'passed' ? 'studio-test-passed' : 'studio-bad'} aria-label={test.state === 'passed' ? 'Connected' : 'Failed'}>
              {test.state === 'passed' ? '✓' : '✕'}
            </span>
          )}
          {inUse && <span className="studio-tag studio-tag-ok">In use</span>}
          {c.allowWrites && <span className="studio-tag studio-tag-warn">Writes allowed</span>}
        </span>
        <span className="studio-entry-detail desk-text-caption desk-text-muted">
          {nameOf(c.type)} · {c.type === 'SQLITE' ? c.database : <>{c.host}{c.port ? `:${c.port}` : ''}</>}
        </span>
      </button>
      {menu}
    </li>
  )
}

interface EditorProps {
  readonly editing: StudioConnection | 'new'
  readonly inUse: boolean
  readonly test: Test | undefined
  readonly onTest: (connection: StudioConnection) => void
  readonly onUse: (id: string) => void
  readonly onDirty: (dirty: boolean) => void
  readonly onSaved: (saved: StudioConnection) => void
  readonly onCancelNew: () => void
  /** Opens New in Docker, which runs a database and makes its connection: a connection made here only connects. */
  readonly onNewInDocker: () => void
  /** Made by New in Docker: its container is started as it opens. */
  readonly startDocker?: boolean
  readonly onDockerStarted?: () => void
}

function ConnectionEditor({ editing, inUse, test, onTest, onUse, onNewInDocker, onDirty, onSaved, onCancelNew, startDocker, onDockerStarted }: EditorProps) {
  const initial = useMemo(() => draftOf(editing), [editing])
  const [draft, setDraft] = useState<Draft>(initial)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const set = (patch: Partial<Draft>) => setDraft(d => ({ ...d, ...patch }))
  const field = DATABASE_FIELD[draft.type]
  // A file has no host, port, user or password, and is chosen in the desktop app's file picker, where there is one.
  const file = draft.type === 'SQLITE'
  const pickFile = useMemo(filePicker, [])
  // Hosted, the world's connection only reads: one that writes is the person's own, and the warning says so.
  const hosted = useMemo(() => deskHost() !== undefined, [])
  const isNew = editing === 'new'
  const hadPassword = !isNew && editing.hasPassword
  // One from the environment is the studio's to read, not to change: it is set where the studio was started.
  const fixed = !isNew && editing.source === 'environment'
  // Made by New in Docker: a database the studio runs, whose container it starts and stops here.
  const ranInDocker = !isNew && editing.madeInDocker === true
  // Hosted, no container is offered, the studio's own or one to link: the server runs none then (#267).
  const offered = useMemo(() => containersOffered(hostedByDesk()), [])
  const changed = JSON.stringify(draft) !== JSON.stringify(initial)
  const [dockerAsk, setDockerAsk] = useState(0)
  useEffect(() => {
    if (!startDocker) return
    setDockerAsk(n => n + 1)
    onDockerStarted?.()
  }, [startDocker, onDockerStarted])

  useEffect(() => onDirty(changed), [changed, onDirty])

  const save = (event?: FormEvent) => {
    event?.preventDefault()
    if (fixed) return
    setSaving(true)
    setProblem(null)
    const input = inputOf(draft)
    const saved = isNew ? addConnection(input) : updateConnection(editing.id, input)
    saved.then(onSaved, (e: unknown) => {
      setSaving(false)
      setProblem(message(e))
    })
  }

  const revert = () => {
    if (isNew) return onCancelNew()
    setDraft(initial)
    setProblem(null)
  }

  const header = (
    <PaneHeader
      title={isNew ? 'New Connection' : <>{editing.name}{test && <TestMark test={test} />}</>}
      actions={
        isNew ? undefined : (
          <>
            {RUNS_CYPHER.includes(editing.type) && (
              <Button
                size="small"
                onClick={() => onTest(editing)}
                disabled={test?.state === 'testing' || changed}
                title={changed ? 'Save first: a test tries the saved settings' : undefined}
              >
                Test
              </Button>
            )}
            <Button size="small" onClick={() => onUse(editing.id)} disabled={inUse}>{inUse ? 'In Use' : 'Use'}</Button>
          </>
        )
      }
    />
  )

  const footer = fixed ? undefined : (
    <Toolbar
      label="Save or revert"
      trailing={
        <>
          <Button onClick={revert} disabled={!isNew && !changed}>{isNew ? 'Cancel' : 'Revert'}</Button>
          <Button intent="default" onClick={() => save()} disabled={saving || (!isNew && !changed)}>{isNew ? 'Add' : 'Save'}</Button>
        </>
      }
    >
      <span className="desk-text-caption desk-text-muted desk-grow">Kept in connections.json in the studio&apos;s home, readable by you alone.</span>
    </Toolbar>
  )

  return (
    <Pane header={header} footer={footer} padded label={isNew ? 'New Connection' : editing.name}>
      {/* The mark by the title says how it went; why one failed is worth its own lines. */}
      {test?.state === 'failed' && (
        <div className="studio-test-failed">
          <p className="desk-text-small studio-bad" role="alert">{test.message}</p>
          {/* Its container stopped, gone, or Docker not running: Docker says which, on any kind of database (#193). */}
          {offered && !isNew && dockerOffers({ fixed, file, changed, ranInDocker, linked: !!editing.dockerContainer }).fix && (
            <DockerFixOffer key={test.message} connection={editing} onMake={() => setDockerAsk(n => n + 1)} onStarted={() => onTest(editing)} onLinked={onSaved} />
          )}
          {!isNew && test.noGraph && !fixed && !editing.readOnly && <MakeGraph connection={editing} onMade={() => onTest(editing)} />}
        </div>
      )}
      <InUseNote test={test} />
      {fixed && editing.problem && <p className="desk-text-small studio-bad" role="alert">{editing.problem}</p>}
      {fixed && (
        <p className="desk-text-small desk-text-muted">
          From the environment the studio was started in, by Drivine&apos;s DATABASE_TYPE, {file ? 'DATABASE_NAME' : 'DATABASE_HOST'} and the rest. Change
          those, and start the studio again, to change it.
        </p>
      )}
      <form className="studio-fields" onSubmit={save} aria-label="Connection">
        <fieldset disabled={fixed}>
          <TextField label="Name" value={draft.name} onChange={e => set({ name: e.target.value })} autoFocus={isNew} />
          <PopUpButton
            label="Type"
            value={draft.type}
            onChange={type => set({ type })}
            disabled={fixed}
            options={DATABASE_TYPES.map(t => ({ value: t, label: DATABASE_NAMES[t] }))}
          />
          {!file && <TextField label="Host" value={draft.host} onChange={e => set({ host: e.target.value })} />}
          {!file && (
            <TextField label="Port" type="number" min={1} max={65535} value={draft.port} placeholder={DEFAULT_PORTS[draft.type]} onChange={e => set({ port: e.target.value })} />
          )}
          {draft.type !== 'NEPTUNE' && !file && <TextField label="User" value={draft.user} autoComplete="off" onChange={e => set({ user: e.target.value })} />}
          {draft.type !== 'NEPTUNE' && !file && (
            <TextField
              label="Password" type="password" autoComplete="new-password"
              value={draft.password}
              placeholder={hadPassword && !draft.clearPassword ? 'Unchanged' : ''}
              onChange={e => set({ password: e.target.value })}
            />
          )}
          {hadPassword && !draft.password && !fixed && !file && (
            <div className="studio-wide">
              <Checkbox label="Forget the password" checked={draft.clearPassword} onChange={clearPassword => set({ clearPassword })} />
            </div>
          )}
          {field && !file && <TextField label={field.label} help={field.help} value={draft.database} onChange={e => set({ database: e.target.value })} />}
          {field && file && (
            <div className="studio-wide studio-file">
              <TextField
                label={field.label} help={field.help} value={draft.database} placeholder="~/data/graph.db" spellCheck={false}
                onChange={e => set({ database: e.target.value })}
              />
              {pickFile && !fixed && (
                <Button onClick={() => void pickFile().then(path => path && set({ database: path }))}>Choose…</Button>
              )}
            </div>
          )}
          {GRAPH_TYPES.includes(draft.type) && (
            <TextField label="Graph" help={graphHelp(draft.graph)} value={draft.graph} onChange={e => set({ graph: e.target.value })} />
          )}
          {/* Read-only (hosted, the world's graph): never written, so there is no Allow writes to show. */}
          {fixed && editing.readOnly ? (
            <p className="studio-wide desk-text-small desk-text-muted" role="note">{READ_ONLY_NOTE}</p>
          ) : (
          <div className="studio-wide">
            <Checkbox
              label="Allow writes"
              description={
                file
                  ? 'From the Cypher window only, compiled to SQL by Drivine. Off, each statement runs on the file opened read-only.'
                  : GRAPH_TYPES.includes(draft.type)
                    ? 'From the Cypher window only, compiled to SQL by Drivine. Off, each statement runs read-only and is rolled back.'
                    : 'From the Cypher window only. Off, each statement runs where it cannot write. The Canvas only ever reads.'
              }
              checked={draft.allowWrites}
              onChange={allowWrites => set({ allowWrites })}
            />
          </div>
          )}
          {draft.allowWrites && (
            <p className="studio-wide studio-warn desk-text-small" role="note">{writesWarning(hosted)}</p>
          )}
        </fieldset>
        {problem && <p className="studio-bad desk-text-small" role="alert">{problem}</p>}
        {/* Enter submits from any field. */}
        <button type="submit" hidden />
      </form>
      {/*
        * Its container, where New in Docker made it: the studio runs that database, so it starts and stops it here. Any
        * other connection only connects, to a database already running, a Docker one included; one to run is New in
        * Docker's. A file is not a server: there is nothing to run.
        */}
      {offered && ranInDocker && !file && (
        <RunInDocker draft={draft} connectionId={editing.id} passwordKept={hadPassword && !draft.clearPassword} onFill={set} ask={dockerAsk} />
      )}
      {offered && !isNew && dockerOffers({ fixed, file, changed, ranInDocker, linked: !!editing.dockerContainer }).link && (
        <DockerLink key={`${editing.id} ${test?.state ?? ''}`} connection={editing} passed={test?.state === 'passed'} onLinked={onSaved} />
      )}
      {offered && !ranInDocker && !fixed && !file && (
        <p className="desk-text-small desk-text-muted studio-new-in-docker">
          No database to connect to? <Button size="small" onClick={onNewInDocker}>New in Docker…</Button>
        </p>
      )}
    </Pane>
  )
}

/**
 * Whether the studio offers to run containers (#267): New in Docker, a connection's own container, and one to link it
 * to. Not hosted: a host may give the studio a home of its own, where Docker's and Podman's containers would be the
 * hosted session's, not the person's, and the server runs none then. New in Docker is the desktop app's, and the
 * studio's run on its own.
 */
export const containersOffered = (hosted: boolean): boolean => !hosted

/**
 * Whether the studio offers New Sample Graph (#76). Not hosted: a sample is a SQLite file the studio makes in its home,
 * and a host may give it a home of its own, where the file would be the hosted session's, not the person's.
 */
export const samplesOffered = (hosted: boolean): boolean => !hosted

/**
 * Which of a saved connection's Docker offers its editor shows (#193): the fix where its own or linked container is
 * behind a failed test, and the link to one that serves it. Neither while its settings are being changed: each acts on
 * the connection as it is saved, and the link, saving it, would end the editor's unsaved changes' guard.
 */
export const dockerOffers = ({ fixed, file, changed, ranInDocker, linked }: {
  fixed: boolean
  file: boolean
  changed: boolean
  ranInDocker: boolean
  linked: boolean
}): { fix: boolean; link: boolean } => {
  const may = !fixed && !file && !changed
  return { fix: may && (ranInDocker || linked), link: may && !ranInDocker }
}

/**
 * What to do where a Docker-backed connection didn't answer (#193), as its container stands (dockerFix): start Docker,
 * start its container, make the studio's own again, or say what is wrong with a linked one. The studio's own is started
 * or made by its container's section below (onMake), a linked one here, and then the connection is tested again.
 */
function DockerFixOffer({ connection, onMake, onStarted, onLinked }: {
  connection: StudioConnection
  onMake: () => void
  onStarted: () => void
  onLinked: (saved: StudioConnection) => void
}) {
  const [fix, setFix] = useState<DockerFix | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    connectionDocker(connection.id).then(of => current && setFix(dockerFix(of)), () => current && setFix(null))
    return () => { current = false }
  }, [connection.id])
  const act = (action: 'start' | 'unlink', then: (answer: unknown) => void) => {
    setBusy(true)
    setProblem(null)
    connectionDockerAction(connection.id, action).then(
      answer => { setBusy(false); then(answer) },
      (e: unknown) => { setBusy(false); setProblem(message(e)) },
    )
  }
  if (fix === null || fix.kind === 'none') return null
  return (
    <div className="studio-docker-fix">
      {/* Docker itself is never started here: its note says how, on this system (#193). */}
      {(fix.kind === 'start-docker' || fix.kind === 'install-docker') && <p className="desk-text-small studio-warn" role="note">{fix.why}</p>}
      {fix.kind === 'start-container' && (
        <Button size="small" disabled={busy} onClick={() => (fix.name === null ? onMake() : act('start', onStarted))}>
          {busy ? 'Starting the Container…' : 'Start Container'}
        </Button>
      )}
      {fix.kind === 'make-container' && <Button size="small" onClick={onMake}>Make It in Docker</Button>}
      {fix.kind === 'linked-gone' && (
        <>
          <p className="desk-text-small studio-warn" role="note">{fix.why}</p>
          <Button size="small" disabled={busy} onClick={() => act('unlink', saved => onLinked(saved as StudioConnection))}>Forget the Container</Button>
        </>
      )}
      {problem && <p className="desk-text-small studio-bad" role="alert">{problem}</p>}
    </div>
  )
}

/**
 * The Docker container a connection the studio didn't make is linked to, or one to link it to: one that publishes its
 * port and serves its kind, found once its test passes (#193). Linked, a stopped container is offered to be started
 * where the connection doesn't answer (DockerFixOffer). The server finds the container; the page only asks.
 */
function DockerLink({ connection, passed, onLinked }: { connection: StudioConnection; passed: boolean; onLinked: (saved: StudioConnection) => void }) {
  const [servedBy, setServedBy] = useState<{ name: string; id: string; image: string | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const linked = connection.dockerContainer?.name ?? null
  useEffect(() => {
    if (linked !== null || !passed) return
    let current = true
    connectionDocker(connection.id).then(of => current && setServedBy(of.servedBy), () => current && setServedBy(null))
    return () => { current = false }
  }, [connection.id, linked, passed])
  const act = (action: 'link' | 'unlink') => {
    setBusy(true)
    setProblem(null)
    connectionDockerAction(connection.id, action, action === 'link' ? servedBy?.id : undefined).then(
      saved => { setBusy(false); onLinked(saved as StudioConnection) },
      (e: unknown) => { setBusy(false); setProblem(message(e)) },
    )
  }
  if (linked === null && servedBy === null) return null
  return (
    <div className="studio-docker-link">
      {linked !== null ? (
        <p className="desk-text-small desk-text-muted">
          Linked to the Docker container <code>{linked}</code>: where it is stopped, the studio offers to start it, and it
          never stops or removes it.{' '}
          <Button size="small" disabled={busy} onClick={() => act('unlink')}>Forget It</Button>
        </p>
      ) : (
        <p className="desk-text-small desk-text-muted">
          The Docker container <code>{servedBy?.name}</code>
          {servedBy?.image ? <>, made from <code>{servedBy.image}</code>,</> : ''} serves this connection on its port. Linked, the
          studio offers to start it where it is stopped, and never stops or removes it.{' '}
          <Button size="small" disabled={busy} onClick={() => act('link')}>Link It</Button>
        </p>
      )}
      {problem && <p className="desk-text-small studio-bad" role="alert">{problem}</p>}
    </div>
  )
}

/**
 * No database yet: one of this kind, run here in Docker as Drivine's own tests run it. The studio starts it, as Neo4j
 * Desktop does, and fills in the connection once it answers; or the command is there to paste into a terminal.
 */
function RunInDocker({ draft, connectionId, passwordKept, onFill, ask }: {
  draft: Draft
  connectionId: string | undefined
  passwordKept: boolean
  onFill: (fill: Partial<Draft>) => void
  /** Raised to open this and start the container: a test that found nothing listening offers it. */
  ask: number
}) {
  const [open, setOpen] = useState(false)
  const section = useRef<HTMLDivElement>(null)
  const [here, setHere] = useState<DockerStatus | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  const made = dockerCommand(draft)
  const fill = made.kind === 'command' ? fillFor(made.fill, draft, passwordKept) : {}
  const names: Record<string, string> = { port: 'Port', user: 'User', password: 'Password', database: DATABASE_FIELD[draft.type]?.label ?? 'Database' }
  const filled = Object.keys(fill).map(key => names[key] ?? key)
  // The password the studio keeps is never in the page: Start uses it on the server, and the command says where it goes.
  const shown = passwordKept && !draft.password ? dockerCommand({ ...draft, password: 'YOUR-PASSWORD' }) : made
  const job = here?.job ?? null
  const busy = job !== null && job.state !== 'ready' && job.state !== 'failed'
  const name = made.kind === 'command' ? made.run.name : ''

  // Read while it is open, and again every second and a half while a start is under way.
  const refresh = useCallback(() => {
    dockerStatus(draft, connectionId).then(setHere, (e: unknown) => setProblem(message(e)))
  }, [draft.type, draft.host, draft.port, connectionId])
  useEffect(() => {
    if (open && made.kind === 'command') refresh()
  }, [open, made.kind, refresh])
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(refresh, 1500)
    return () => clearInterval(timer)
  }, [busy, refresh])

  // Once it answers, the connection is set to match it: only what is empty, as Fill In does.
  const filledFor = useRef<number | null>(null)
  useEffect(() => {
    if (job?.state === 'ready' && filledFor.current !== job.started) {
      filledFor.current = job.started
      onFill(fill)
    }
  }, [job, fill, onFill])

  const act = (action: 'start' | 'stop' | 'remove') => {
    setProblem(null)
    setRemoving(false)
    dockerAction(action, draft, connectionId).then(refresh, (e: unknown) => {
      setProblem(message(e))
      refresh()
    })
  }

  const asked = useRef(ask)
  useEffect(() => {
    if (ask === asked.current) return
    asked.current = ask
    setOpen(true)
    section.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    act('start')
  }, [ask]) // act reads the draft as it is when asked

  const container = here?.container
  const ours = container !== undefined && container.kind !== 'missing' && container.ours
  const taken = here?.port.kind === 'taken' ? here.port : null
  // What is on the port is this kind of database already: there is nothing to start.
  const already = taken !== null && sameKind(taken.runs, draft.type)
  const portNumber = draft.port || (made.kind === 'command' ? String(made.run.port) : '')
  const holder = taken?.by ? `, in ${taken.by}` : ''
  const startable = container !== undefined && (container.kind === 'missing' || (container.kind === 'stopped' && ours))
  return (
    <div ref={section}>
    <Disclosure label="Its Docker Container" open={open} onOpenChange={setOpen}>
      {made.kind === 'none' ? (
        <p className="desk-text-small desk-text-muted">{made.why}</p>
      ) : (
        <div className="studio-form">
          <p className="desk-text-small desk-text-muted">
            The studio runs this {DATABASE_NAMES[draft.type]} here in Docker, as Drivine&apos;s own tests do
            {draft.type === 'POSTGRES' || draft.type === 'ORACLE' ? ', and makes its empty graph.' : '.'}
          </p>
          {here?.docker.kind === 'absent' && <p className="desk-text-small studio-warn" role="note">{here.docker.why}</p>}
          {here?.docker.kind === 'ready' && container && (
            <div className="studio-docker">
              <span className="desk-text-small" role="status">
                {container.kind === 'missing' && !already && <>{name} is not made yet.</>}
                {container.kind === 'running' && <>{name} is running{container.port ? ` on port ${container.port}` : ''}.</>}
                {container.kind === 'stopped' && <>{name} is stopped. Its data is kept.</>}
                {container.kind !== 'missing' && !container.ours && ' The studio did not make it, so leaves it alone.'}
              </span>
              <span className="desk-grow" />
              {startable && !already && (
                <Button intent="default" onClick={() => act('start')} disabled={busy || taken !== null}>
                  Start {DATABASE_NAMES[draft.type]} in Docker
                </Button>
              )}
              {container.kind === 'running' && ours && <Button size="small" onClick={() => act('stop')} disabled={busy}>Stop</Button>}
              {ours && <Button size="small" intent="quiet" onClick={() => setRemoving(true)} disabled={busy}>Remove…</Button>}
            </div>
          )}
          {taken && startable && !busy && (
            already ? (
              <p className="desk-text-small studio-ok" role="note">
                {foundName(taken.runs!)} is already running on port {portNumber}{holder}. There&apos;s nothing to start: Test the connection to use it.
              </p>
            ) : taken.runs ? (
              <p className="desk-text-small studio-warn" role="note">
                Port {portNumber} is in use by {foundName(taken.runs)}{holder}, not {DATABASE_NAMES[draft.type]}. Choose another port to start{' '}
                {DATABASE_NAMES[draft.type]} here.
              </p>
            ) : (
              <p className="desk-text-small studio-warn" role="note">
                Port {portNumber} is in use by {taken.by ?? 'something else on this machine'}. Choose another port to start one here, or Test
                the connection: a database may be there already.
              </p>
            )
          )}
          {job && (
            <p className={`desk-text-small ${job.state === 'failed' ? 'studio-bad' : 'desk-text-muted'} studio-docker-job`} role={job.state === 'failed' ? 'alert' : 'status'}>
              {busy && <Spinner label="Working" size="small" />}
              {job.state === 'failed' ? job.error : job.state === 'ready' ? `Ready: it answered in ${Math.round((job.milliseconds ?? 0) / 1000)} s.` : job.detail}
            </p>
          )}
          {problem && <p className="desk-text-small studio-bad" role="alert">{problem}</p>}
          {made.note && <p className="desk-text-small desk-text-muted">{made.note}</p>}
          <p className="desk-text-small desk-text-muted">
            Or run it yourself, in a terminal{shown !== made ? ', with the connection’s password for YOUR-PASSWORD' : ''}:
          </p>
          {shown.kind === 'command' && <CodeBlock code={written(shown.run, here?.tool)} language="shell" />}
          {/* Only what is empty, and said: a button that changed fields it did not name would be a surprise. */}
          {filled.length > 0 && (
            <div>
              <Button size="small" onClick={() => onFill(fill)}>Fill In {listed(filled)}</Button>
            </div>
          )}
          <Alert
            open={removing}
            title={`Remove ${name}?`}
            message="Docker removes the container and the data in it. The connection stays."
            confirmLabel="Remove"
            destructive
            onConfirm={() => act('remove')}
            onCancel={() => setRemoving(false)}
          />
        </div>
      )}
    </Disclosure>
    </div>
  )
}

/** The kinds of database Docker runs here: all but Neptune, which runs on AWS only, and SQLite, a file. */
const IN_DOCKER = DATABASE_TYPES.filter(type => type !== 'NEPTUNE' && type !== 'SQLITE')

/**
 * A new database, run in Docker: which kind, under what name, on which port. The connection is made with the settings
 * the container is made with (Drivine's tests' own), and its container started as it opens, so the person picks a kind
 * and has a database to read.
 */
function NewInDocker({ connections, onMade, onCancel }: {
  connections: readonly StudioConnection[]
  onMade: (saved: StudioConnection) => void
  onCancel: () => void
}) {
  const taken = connections.map(c => c.name)
  const [type, setType] = useState<DatabaseType>('NEO4J')
  const named = (t: DatabaseType) => {
    const base = `${DATABASE_NAMES[t]} in Docker`
    let name = base
    for (let n = 2; taken.includes(name); n++) name = `${base} ${n}`
    return name
  }
  const [name, setName] = useState(() => named('NEO4J'))
  const [nameEdited, setNameEdited] = useState(false)
  const [port, setPort] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!nameEdited) setName(named(type))
    setPort('')
    freeDockerPort(type).then(p => setPort(String(p)), () => setPort(DEFAULT_PORTS[type]))
  }, [type])

  const made = dockerCommand({ type, host: 'localhost', port, user: '', password: '', database: '' })
  const fill = made.kind === 'command' ? made.fill : {}
  const settings = [fill.user && `user ${fill.user}`, fill.password && `password ${fill.password}`, fill.database && `database ${fill.database}`].filter(Boolean)

  // Set at once, before the state is: Return in a field submits as well as the button, and a second Create and Start
  // made while the first's image is still downloading would find nothing to refuse, and keep a second connection.
  const making = useRef(false)
  const make = () => {
    if (making.current) return
    if (made.kind !== 'command') return setProblem(made.why)
    making.current = true
    setBusy(true)
    setProblem(null)
    const portNumber = Number(port)
    makeInDocker({
      name: name.trim(),
      type,
      host: 'localhost',
      ...(Number.isFinite(portNumber) && port ? { port: portNumber } : {}),
      ...(fill.user ? { user: fill.user } : {}),
      ...(fill.password ? { password: fill.password } : {}),
      ...(fill.database ? { database: fill.database } : {}),
      madeInDocker: true,
    }, connections).then(onMade, (e: unknown) => {
      making.current = false
      setBusy(false)
      setProblem(message(e))
    })
  }

  return (
    <Sheet
      open
      // Not while it is being made: the start is asked for, and the connection is kept once it is.
      onDismiss={() => busy || onCancel()}
      title="New Database in Docker"
      description="Runs one here in Docker, as Drivine’s own tests do, and makes a connection to it."
      actions={
        <>
          <Button onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button intent="default" onClick={make} disabled={busy || !name.trim() || !port}>Create and Start</Button>
        </>
      }
    >
      <form
        className="studio-form"
        onSubmit={event => {
          event.preventDefault()
          make()
        }}
      >
        <PopUpButton label="Database" value={type} onChange={setType} options={IN_DOCKER.map(t => ({ value: t, label: DATABASE_NAMES[t] }))} />
        <TextField label="Name" value={name} onChange={e => { setName(e.target.value); setNameEdited(true) }} />
        <TextField label="Port" type="number" min={1} max={65535} value={port} help="Its usual port, or the next free one here." onChange={e => setPort(e.target.value)} />
        {settings.length > 0 && <p className="desk-text-small desk-text-muted">The connection is made with Drivine’s test settings: {settings.join(', ')}.</p>}
        {/* Neo4j's note is its user, which the line above already gives. */}
        {made.kind === 'command' && made.note && type !== 'NEO4J' && <p className="desk-text-small desk-text-muted">{made.note}</p>}
        {problem && <p className="studio-bad desk-text-small" role="alert">{problem}</p>}
      </form>
    </Sheet>
  )
}

/**
 * Makes New in Docker's connection: its container is started first, with the very settings the connection is kept
 * with, and the connection kept only once the start is under way. One that can't start, as where the studio's container
 * for this database is already there for another connection, or its port is taken, is refused before anything is kept.
 * The connection's editor then shows how the start goes, a failed download included, with Start to try again; its own
 * start finds this one under way rather than begin another.
 */
export async function makeInDocker(
  input: ConnectionInput,
  connections: readonly StudioConnection[],
  api: Pick<typeof import('./database'), 'dockerStatus' | 'dockerAction' | 'addConnection'> = { dockerStatus, dockerAction, addConnection },
): Promise<StudioConnection> {
  const draft = {
    type: input.type, host: input.host, port: input.port === undefined ? '' : String(input.port),
    user: input.user ?? '', password: input.password ?? '', database: input.database ?? '',
  }
  const clash = clashOf(await api.dockerStatus(draft), input.type, connections, draft.port)
  if (clash) throw new Error(clash)
  await api.dockerAction('start', draft)
  return api.addConnection(input)
}

/**
 * Why New in Docker can't run another database of this kind on this port, or null where it can: the studio's
 * container for it is already there, as for another connection New in Docker made. Its name is said, so the person
 * uses that connection, rather than point this one at its database or remove its container, and with it its data. One
 * no connection is for is the person's to use again, on its own port, or to remove.
 */
export function clashOf(here: DockerStatus, type: DatabaseType, connections: readonly StudioConnection[], port: string): string | null {
  const container = here.container
  if (container.kind === 'missing' || !container.ours) return null
  // Its owner made it with the tool it was found with: Docker's and Podman's each may have one of the name (#193).
  const owner = connections.find(c => c.madeInDocker && (c.containerTool ?? 'docker') === here.tool && c.type === type && c.port === container.port)
  const where = container.port === null ? '' : ` on port ${container.port}`
  if (owner) {
    return `The studio's ${DATABASE_NAMES[type]} container is already there${where}, for ${owner.name}. Use that connection, or remove its container there first.`
  }
  // Left by a connection since removed: started again as it is, on its own port.
  if (container.port !== null && String(container.port) === port.trim()) return null
  const name = dockerCommand({ type, host: 'localhost', port, user: '', password: '', database: '' })
  const named = name.kind === 'command' ? name.run.name : 'it'
  const remove = `in a terminal (${here.tool} rm -f ${named}), and its data, to make a new one.`
  const reuse = container.port === null ? 'Remove it' : `Set Port to ${container.port} to use it again, with what it holds, or remove it`
  return `The studio's ${DATABASE_NAMES[type]} container is already there${where}, for no connection. ${reuse} ${remove}`
}
