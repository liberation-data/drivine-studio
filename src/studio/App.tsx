import { addCommandHandler, createDesk, DeskCommands, localLayoutStore, WINDOW_SIZES } from '@liberation-data/desk'
import type { WindowLimits } from '@liberation-data/desk'
import {
  Button, DeskShell, Desktop, Dock, Led, MenuBar, Split, dockItem, dockSeparator, menuAction, menuCommand, menuHeader, menuSeparator, openAbout,
  useHostWelcome, useToast, windowMenuItems,
} from '@liberation-data/desk/react'
import type { Drag } from '@liberation-data/desk/react'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { loadCatalog } from './api'
import type { Catalog } from './api'
import { offers, page } from './backend'
import { Canvas } from './Canvas'
import { Catalogue } from './Catalogue'
import { Connections } from './Connections'
import { Cypher } from './Cypher'
import { Files, QueryIcon } from './Files'
import { Settings } from './Settings'
import { hostedByDesk, dockWithDesksSettings, menusLessAboutAndSettings, studioApp, useDockImages, withImages } from './hostedDesk'
import { STUDIO_HOSTED, appearance, applyAppearance } from './appearance'
import { listQueries, QUERY_DRAG } from './savedQueries'
import type { QueryDrag } from './savedQueries'
import { connectionChoices, connectionInUse, lampOf } from './connectionMenu'
import { ALLOWS_WRITES, listConnections, openFile, writeRefusal } from './database'
import { fileTaker, openedNotice } from './handedFiles'
import type { StudioConnection } from './database'
import { inCatalog, nextSubject } from './model'
import { cliItem, nativeMenuBar, nativeMenus, onMac, useNativeMenus } from './nativeMenu'
import type { CliState } from './nativeMenu'
import { useOnline } from './online'
import type { Subject } from './model'

/*
 * Each kind of window opens the way the person last left it: at the frame they moved or resized it to, or filling the
 * desk if they zoomed it (#222). Kept in this browser or the desktop app, by kind, under desk.layouts.drivine-studio; a
 * frame kept on a bigger screen is moved back on and made smaller, and opens filling when that would make it too small
 * to use. Until a kind is left somewhere, it opens at its preferred size (LIMITS).
 */
export const LAYOUTS = 'drivine-studio'

/** What a SQLite file handed to the app is shown with (#236): its graph, each node, and what each points at. */
export const WHOLE_GRAPH = 'MATCH (n) OPTIONAL MATCH (n)-[r]->(m) RETURN n, r, m'
const desk = createDesk({ layouts: localLayoutStore(LAYOUTS) })

/** What the menus ask of a window, which the window that can do it answers. */
export const StudioCommands = {
  save: 'studio.query.save',
  saveAs: 'studio.query.saveAs',
  open: 'studio.open',
  settings: 'studio.settings',
  /** The Connections window: where a window with no database to use sends the person. */
  connections: 'studio.connections',
} as const

// What the whole studio answers, wherever focus is: commands, so their shortcuts work as the menu bar shows them.
if (typeof document !== 'undefined') {
  addCommandHandler(document, StudioCommands.open, () => desk.open('files'))
  addCommandHandler(document, StudioCommands.settings, () => desk.open('settings'))
  addCommandHandler(document, StudioCommands.connections, () => offers('connections') && desk.open('connections'))
}
// In the desktop app on a Mac, the menus are the app's own menu bar (#134); elsewhere the page draws Desk's (#162).
const native = nativeMenus()
const nativeBar = nativeMenuBar(native)

/*
 * How small each window may be made: room for its side panel at its narrowest and for what it shows beside or below
 * it, so a control is never squeezed past reading. And the size each opens at the first time, before it has been left
 * anywhere (LAYOUTS): about as big as what it shows, so none fills a large desk.
 */
export const LIMITS: Record<string, WindowLimits> = {
  // The workspaces open at Desk's size for one, free beside the rest rather than filling a large desk (#222): Explore's
  // canvas and its views; Cypher's editor and its answers. On a desk too small for one, as a laptop's often is, filling.
  explore: { ...WINDOW_SIZES.workspace, minWidth: 640, minHeight: 360 },
  cypher: { ...WINDOW_SIZES.workspace, minWidth: 520, minHeight: 360 },
  // The forms open at Desk's size for a document, free, not filling a large desk (#211): Connections' list and its
  // editor with two fields to a row; Settings' sections and Icons' table beside them. Not Desk's form size: at 720 wide it
  // is narrower than Settings' minimum, and than Connections' list beside its editor's 640.
  connections: { ...WINDOW_SIZES.document, minWidth: 560, minHeight: 360 },
  settings: { ...WINDOW_SIZES.document, minWidth: 760, minHeight: 400 },
  // Files' folders beside the query chosen: a document's size (#222).
  files: { ...WINDOW_SIZES.document, minWidth: 640, minHeight: 360 },
}

/**
 * What each window is looking at, in its title bar: the connection it runs on, and whether that only reads (Explore
 * always) or may write (Cypher, on a connection that allows it).
 */
function noteOf(id: string, connection: StudioConnection | null): ReactNode {
  if (id !== 'explore' && id !== 'cypher') return null
  const name = connection?.name ?? 'no connection'
  if (id === 'explore') return `${name} · read-only`
  return connection?.allowWrites ? <>{name} · <span className="studio-warn">writes allowed</span></> : name
}

/** Where the desktop app is, for who would use data of their own: the page has its sample alone. */
const DOWNLOAD = 'https://drivine.org/#get-studio'

/** What each window is, where the studio is a page. */
export function pageInfoOf(id: string, hosted: boolean): ReactNode {
  if (id === 'files') return 'Queries saved from Cypher, in folders of your own, kept in this browser alone. Double-click a query to open it in Cypher.'
  // Hosted, the studio wears the host's theme, and its Settings have no Appearance.
  if (id === 'settings') return `${hosted ? 'Each' : 'Appearance, and each'} label's icon with why it has it, kept in this browser alone.`
  if (id === 'cypher') return 'Cypher, compiled to SQL by Drivine and run on SQLite, all in this page: nothing is sent to a server. The graph may be changed; Reset Sample Graph, in the Drivine Studio menu, puts it back.'
  return null
}

/** What each window is, behind the (i) in its title bar. */
export function infoOf(id: string, connection: StudioConnection | null, hosted: boolean): ReactNode {
  if (page()) return pageInfoOf(id, hosted)
  if (id === 'explore') {
    return 'The views and fragments your code declares, read from its model files. Drag one onto the canvas, or choose it, to load it as Drivine would. Loading only ever reads.'
  }
  if (id === 'cypher') {
    return (
      <>
        <p>Cypher run on the connection chosen: as it is on Neo4j, Memgraph and FalkorDB, and compiled to SQL by Drivine on Postgres, Oracle and SQLite.</p>
        <p>
          {connection?.allowWrites
            ? `${ALLOWS_WRITES} There is no undo.`
            : connection?.source === 'environment'
              ? writeRefusal(connection)
              : 'Each statement runs where it cannot write. To change the database, turn on Allow writes for the connection in Connections.'}
        </p>
      </>
    )
  }
  if (id === 'files') {
    return 'Queries saved from Cypher, each a .cypher file in the queries folder of the studio’s home, in folders of your own, so an editor opens them too; and the model files the studio reads, one for each module. Double-click a query to open it in Cypher.'
  }
  if (id === 'connections') {
    return 'The databases the studio reads, kept in connections.json in its home, passwords too, readable by you alone. One from the environment is set where the studio was started.'
  }
  if (id === 'settings') {
    return (
      <>
        {!hosted && <p>Appearance: light, dark, or as the system is, kept in this browser or the desktop app.</p>}
        <p>Icons: each label&apos;s icon and why it has it, and your own common words and icons taken only by name, kept in icons.json in its home, for every connection alike.</p>
      </>
    )
  }
  return null
}

// About is Desk's panel, which its title bar names 'About' (appWindowTitle); the Window menu names it the same.
const TITLES: Record<string, string> = { files: 'Files', explore: 'Explore', cypher: 'Cypher', connections: 'Connections', settings: 'Settings', about: 'About' }
const title = (id: string) => TITLES[id] ?? id

/**
 * What the desk shows with no window open: the studio's own welcome, or, hosted, the host's in its place (#218). A host
 * knows how the studio is reached inside it, which the studio cannot, so its title and text stand for the studio's;
 * they are plain text, drawn as text, never as HTML. Its one action is a link, opened as any link, or a command sent
 * back to the host. The studio's own Explore and Cypher stay under either: they are how its work is begun, not words.
 * Hosted, it is on the host's wallpaper, which may be any colour, so it is on Desk's panel for text there (#207).
 */
function Welcome({ hosted }: { hosted: boolean }) {
  const host = useHostWelcome()
  const welcome = hosted ? host?.welcome : undefined
  const action = welcome?.action
  return (
    <div className="studio-hint">
      <div className={hosted ? 'studio-hint-panel desk-on-wallpaper' : 'studio-hint-panel'}>
        <h2>{welcome?.title ?? 'Drivine Studio'}</h2>
        {welcome
          ? <>
              <p className="studio-hint-host">{welcome.body}</p>
              {action && ('href' in action
                ? <p><a href={action.href} target="_blank" rel="noopener noreferrer">{action.label}</a></p>
                : <p><Button onClick={host!.run}>{action.label}</Button></p>)}
            </>
          : page()
            ? <>
                <p>A sample sandbox to try Cypher in, on a graph of films. Runs entirely in your browser: what you change in the graph is gone when the page is. Alpha.</p>
                <p>Want to use your own data? <a href={DOWNLOAD} target="_blank" rel="noopener noreferrer">Download Drivine Studio</a></p>
              </>
            : <p>Explore the views and fragments your code declares, or write Cypher of your own.</p>}
        <div className="studio-hint-actions">
          {offers('explore') && <Button onClick={() => desk.open('explore')}>Explore</Button>}
          <Button onClick={() => desk.open('cypher')}>Cypher</Button>
        </div>
      </div>
    </div>
  )
}

/** A saved query as the Cypher window knows the one it holds. */
export interface SavedAs {
  id: string
  name: string
  folder: string
}

export interface PendingCypher {
  statement: string
  parameters: Record<string, unknown> | string
  saved?: SavedAs
  /** The connection to run it on, once that is the one in use, as a file handed to the app is shown (#236). */
  runOn?: string
}

interface Studio {
  catalog: Catalog | null
  /** Why the catalogue could not be read, when it could not. */
  problem: string | null
  reload: () => void
  subject: Subject | null
  /** Puts a view or fragment on the canvas, unless it is there already, and brings Explore forward. */
  show: (subject: Subject | null) => void
  connections: StudioConnection[] | null
  /** Why the connections could not be read, when they could not. */
  connectionProblem: string | null
  reloadConnections: () => void
  /** The connection the Cypher window runs on. */
  connection: StudioConnection | null
  chooseConnection: (id: string) => void
  /**
   * A statement the Cypher window is to take up, with its parameters (as given, or as typed), once it is open: and the
   * saved query it is, when it is one, so saving it again saves over it.
   */
  pendingCypher: PendingCypher | null
  /** Opens the Cypher window on a statement, and runs it on the connection `runOn` where one is given. */
  openInCypher: (statement: string, parameters: Record<string, unknown> | string, saved?: SavedAs, runOn?: string) => void
  /** Counts the saves, so a list of saved queries reads them again after one. */
  queriesChanged: number
  savedQuery: () => void
  /** The folder the Files window is in, which a new query is saved to unless another is chosen. */
  browsing: string
  browse: (folder: string) => void
  /** The Cypher window has taken up the statement. */
  takeCypher: () => void
}

const StudioContext = createContext<Studio | null>(null)

export function useStudio(): Studio {
  const studio = useContext(StudioContext)
  if (!studio) throw new Error('useStudio outside the studio')
  return studio
}

// Module scope, so the desk's memoisation of window content holds.
function renderWindow(id: string): ReactNode {
  // The catalogue and the canvas it fills are one app, so one window: only the edge between them moves.
  if (id === 'explore') {
    return (
      <Split side={<Catalogue />} size={300} remember="drivine-studio.explore" label="Resize the catalogue">
        <Canvas />
      </Split>
    )
  }
  if (id === 'cypher') return <Cypher />
  if (id === 'connections') return <Connections />
  if (id === 'settings') return <Settings />
  if (id === 'files') return <Files />
  return null
}

const icon = (path: string) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={path} />
  </svg>
)
// The connection in use, kept in this browser only: a convenience, and lost without harm.
const CONNECTION = 'drivine-studio.connection'
const rememberedConnection = (): string | null => {
  try {
    return window.localStorage.getItem(CONNECTION)
  } catch {
    return null
  }
}

const KEPT = 'drivine-studio.dock.queries'
const rememberedKept = (): QueryDrag[] => {
  try {
    const kept = JSON.parse(window.localStorage.getItem(KEPT) ?? '[]') as unknown
    return Array.isArray(kept) ? kept.filter((q): q is QueryDrag => typeof q?.id === 'string' && typeof q?.statement === 'string') : []
  } catch {
    return []
  }
}

/** The dock's line icons, by item id: drawn by `icon` in the studio's own dock, and into pictures for a host's. */
const DOCK_ICONS = {
  files: 'M4 5a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM8 11l-2 2 2 2M16 11l2 2-2 2M13 10l-2 6',
  explore: 'M6 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM7.7 7l8.5 2.4M16.6 11.5l-7.2 5.3M6.4 8l1.2 8',
  cypher: 'M8 6l-5 6 5 6M16 6l5 6-5 6M14 4l-4 16',
  connections: 'M4 6c0-1.1 3.6-2 8-2s8 .9 8 2-3.6 2-8 2-8-.9-8-2zM4 6v12c0 1.1 3.6 2 8 2s8-.9 8-2V6M4 12c0 1.1 3.6 2 8 2s8-.9 8-2',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
}

const DOCK = [
  // First, as the Finder is in a Mac's dock: what has been kept, to open again.
  dockItem({ id: 'files', label: 'Files', description: page() ? 'Saved queries, in folders' : 'Saved queries, in folders, and the model files the studio reads', icon: icon(DOCK_ICONS.files) }),
  dockItem({ id: 'explore', label: 'Explore', description: 'Views and fragments, loaded and seen as a graph', icon: icon(DOCK_ICONS.explore) }),
  dockItem({ id: 'cypher', label: 'Cypher', description: 'Run Cypher, see a graph or rows', icon: icon(DOCK_ICONS.cypher) }),
  dockItem({ id: 'connections', label: 'Connections', description: 'The databases to read', icon: icon(DOCK_ICONS.connections) }),
  // Last, as a Mac's System Settings sits at the end of its dock.
  dockItem({ id: 'settings', label: 'Settings', description: 'How the studio looks, and the labels\' icons', icon: icon(DOCK_ICONS.settings) }),
]

/**
 * A SQLite file handed to the desktop app (#236), as `drivine-studio store.db` names one: opened on its connection, which
 * is then the one in use, its graph drawn in Cypher, and said in a toast, or why it couldn't be. A toast, as the person
 * asked for it and sees the result: it covers none of a window's title bar, and goes on its own. Not in Explore, which
 * shows what model files declare, and a file comes with none. Those handed over before the page was ready are waiting
 * for it.
 */
function HandedFiles({ takeFiles, reloadConnections, chooseConnection, openInCypher }: {
  takeFiles: () => Promise<string[]>
  reloadConnections: () => void
  chooseConnection: (id: string) => void
  openInCypher: (statement: string, parameters: string, saved: undefined, runOn: string) => void
}) {
  const toast = useToast()
  useEffect(() => {
    const open = (path: string) =>
      openFile(path).then(
        opened => {
          reloadConnections()
          chooseConnection(opened.connection.id)
          openInCypher(WHOLE_GRAPH, '', undefined, opened.connection.id)
          toast.show({ message: openedNotice(opened), tone: 'ok', duration: 10000 })
        },
        // Longer than the opened toast: it says what to do instead.
        (e: unknown) => void toast.show({ message: e instanceof Error ? e.message : String(e), tone: 'bad', duration: 20000 }),
      )
    const take = fileTaker(takeFiles, open)
    void take()
    return native?.onFilesWaiting?.(() => void take())
  }, [takeFiles, reloadConnections, chooseConnection, openInCypher, toast])
  return null
}


export function App() {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [subject, setSubject] = useState<Subject | null>(null)
  const [connections, setConnections] = useState<StudioConnection[] | null>(null)
  const [connectionProblem, setConnectionProblem] = useState<string | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  // The head's script set the page's appearance before React started; the desktop app's menus are told it here.
  // Hosted, the host's theme is worn instead (see hostedDesk.ts), so the studio's own choice is not put over it.
  useEffect(() => {
    if (!hostedByDesk()) applyAppearance(appearance())
  }, [])
  const [pendingCypher, setPendingCypher] = useState<Studio['pendingCypher']>(null)
  const openInCypher = useCallback((statement: string, parameters: Record<string, unknown> | string, saved?: SavedAs, runOn?: string) => {
    setPendingCypher({ statement, parameters, ...(saved ? { saved } : {}), ...(runOn ? { runOn } : {}) })
    desk.open('cypher')
  }, [])
  const [queriesChanged, setQueriesChanged] = useState(0)
  const savedQuery = useCallback(() => setQueriesChanged(n => n + 1), [])
  const [browsing, browse] = useState('')
  const takeCypher = useCallback(() => setPendingCypher(null), [])

  const reload = useCallback(() => {
    setProblem(null)
    loadCatalog().then(
      read => {
        setCatalog(read)
        // What is on the canvas is loaded as the files now declare it, and leaves once none does.
        setSubject(current => inCatalog(current, read))
      },
      (e: unknown) => setProblem(e instanceof Error ? e.message : String(e)),
    )
  }, [])
  useEffect(reload, [reload])

  const reloadConnections = useCallback(() => {
    setConnectionProblem(null)
    listConnections().then(setConnections, (e: unknown) => setConnectionProblem(e instanceof Error ? e.message : String(e)))
  }, [])
  useEffect(reloadConnections, [reloadConnections])
  useEffect(() => setChosen(rememberedConnection()), [])

  const chooseConnection = useCallback((id: string) => {
    setChosen(id)
    try {
      window.localStorage.setItem(CONNECTION, id)
    } catch {
      // Not remembered; still in use.
    }
  }, [])
  const connection = useMemo(() => connectionInUse(connections, chosen), [connections, chosen])

  const show = useCallback((next: Subject | null) => {
    setSubject(current => nextSubject(current, next))
    if (next) desk.open('explore')
  }, [])

  const studio = useMemo(
    () => ({
      catalog, problem, reload, subject, show, connections, connectionProblem, reloadConnections, connection, chooseConnection,
      pendingCypher, openInCypher, takeCypher, queriesChanged, savedQuery, browsing, browse,
    }),
    [
      catalog, problem, reload, subject, show, connections, connectionProblem, reloadConnections, connection, chooseConnection,
      pendingCypher, openInCypher, takeCypher, queriesChanged, savedQuery, browsing,
    ],
  )

  // The drivine command the desktop app carries (#94), for its app menu's item: asked once, and answered by each action.
  const [cli, setCli] = useState<CliState>(null)
  useEffect(() => {
    void native?.cli?.().then(setCli, () => setCli(null))
  }, [])
  const cliMenu = cliItem(cli)
  const cliAction = useCallback((install: boolean) => {
    const done = install ? native?.installCli?.() : native?.uninstallCli?.()
    void done?.then(setCli, () => undefined)
  }, [])

  // In a page, the graph goes back as it started when it is asked to, and where a statement had to be stopped: said, as
  // what was written is gone.
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => page()?.onRestart(() => setNotice('A statement was stopped, and the graph is back as it started.')), [])
  const resetGraph = useCallback(() => {
    void page()?.reset().then(() => setNotice('The graph is back as it started.'), (e: unknown) => setNotice(e instanceof Error ? e.message : String(e)))
  }, [])

  const menus = useMemo(() => [
    // The app's own menu: what is about the studio and how it is set up, as a Mac app keeps its Settings there.
    { id: 'studio', label: 'Drivine Studio', emphasis: true, items: [
        // Desk's About, with the Drivine cow (#156). In a browser Desk's menu bar places its own About and Settings…
        // (menusLessAboutAndSettings), as it does in the desktop app off a Mac; on a Mac the app's menu bar is these menus
        // as they are.
        menuAction('About Drivine Studio', () => openAbout(desk)),
        menuSeparator(),
        menuCommand('Settings…', StudioCommands.settings, { shortcut: 'mod+,' }),
        ...(offers('connections') ? [
          menuCommand('Connections…', StudioCommands.connections),
          menuAction('Reload Connections', reloadConnections),
        ] : []),
        ...(cliMenu ? [menuSeparator(), menuAction(cliMenu.label, () => cliAction(cliMenu.install))] : []),
        // Off a Mac the desktop app has no menu bar of its own: what its app menu had, the page's has (#162).
        ...(native && !nativeBar ? [
          menuSeparator(),
          ...(native.showLog ? [menuAction('Open Log File', () => native.showLog?.())] : []),
          ...(native.quit ? [menuAction('Quit Drivine Studio', () => native.quit?.(), { shortcut: 'mod+q' })] : []),
        ] : []),
        ...(page() ? [
          menuSeparator(),
          menuAction('Reset Sample Graph', resetGraph),
          menuAction('Download Drivine Studio…', () => { window.open(DOWNLOAD, '_blank', 'noopener,noreferrer') }),
        ] : []),
      ] },
    // The documents: queries to make, open and keep, and the model files the studio reads.
    {
      id: 'file',
      label: 'File',
      items: [
        menuAction('New Query', () => openInCypher('', '')),
        menuCommand('Open…', StudioCommands.open, { shortcut: 'mod+o' }),
        menuSeparator(),
        // The Cypher window answers these, when it is the one in front: dimmed otherwise, as a Mac's are.
        menuCommand('Save', StudioCommands.save, { shortcut: 'mod+s' }),
        menuCommand('Save As…', StudioCommands.saveAs, { shortcut: 'mod+shift+s' }),
        menuSeparator(),
        ...(offers('explore') ? [menuAction('Reload Model Files', reload), menuSeparator()] : []),
        menuCommand('Close Window', DeskCommands.closeWindow),
      ],
    },
    {
      id: 'window',
      label: 'Window',
      // The studio's windows to open, as a Mac app lists its own tools here, then the ones open now.
      items: () => [
        ...['files', 'explore', 'cypher', 'connections', 'settings'].filter(offers).map(id => menuAction(title(id), () => desk.open(id))),
        menuSeparator(),
        menuCommand('Arrange', DeskCommands.arrange, { shortcut: 'mod+alt+a' }),
        menuSeparator(),
        ...windowMenuItems(desk.getState(), id => desk.focus(id), title),
      ],
    },
  ], [reload, reloadConnections, openInCypher, resetGraph, cliMenu, cliAction])

  // Whether each is up, tried every few seconds: a menu gives no word of opening or closing to try it then.
  const up = useOnline((connections ?? []).map(c => c.id))
  /*
   * The connection in use, at the trailing end of the menu bar: one for the whole studio, so chosen where the whole
   * studio is, not in a window. Each window's title bar names it too. Its lamp says whether it answers; its menu
   * says each connection's database. The one place the studio shows it (#213): no widget on the desk says it again.
   */
  const status = useMemo(() => [{
    id: 'connection',
    label: connection?.name ?? 'No Connection',
    title: (
      <span className="studio-connection-menu">
        <span className="studio-connection-icon" aria-hidden="true" />
        {connection && <Led color={lampOf(up[connection.id], connection.problem)} />}
        {connection?.name ?? 'No Connection'}
      </span>
    ),
    items: () => [
      menuHeader('Connection'),
      // Those that are up first; one that isn't running greyed out, saying so.
      ...connectionChoices(connections ?? [], up, connection?.id).map(({ connection: c, detail, disabled, checked }) =>
        menuAction(c.name, () => chooseConnection(c.id), { checked, detail, disabled }),
      ),
      ...(connections?.length ? [menuSeparator()] : []),
      ...(offers('connections') ? [menuAction('Connections…', () => desk.open('connections'))] : []),
    ],
  }], [connections, connection, chooseConnection, up])
  /*
   * The studio declares itself to Desk, which draws About (the Drivine cow, #156) and places About and Settings… in the
   * app menu and the dock, on its own as when hosted. Hosted by a Desk host, the host draws the one menu bar and dock,
   * and has the one Settings and About. Read after the first render, as the server renders the page unhosted.
   */
  const [hosted, setHosted] = useState(false)
  useEffect(() => {
    const isHosted = hostedByDesk()
    setHosted(isHosted)
    document.documentElement.toggleAttribute(STUDIO_HOSTED, isHosted)
  }, [])
  const app = useMemo(() => studioApp({ hosted, open: route => desk.open('settings', route ? { route } : undefined) }), [hosted])
  useNativeMenus(nativeBar, menus, desk, status)

  /*
   * Queries kept in the dock: dragged there from Files, as a file is dragged to a Mac's Dock, after the studio's own
   * windows. A click opens it in Cypher, as it is saved now; kept in this browser, by the query's id.
   */
  const [kept, setKept] = useState<QueryDrag[]>(rememberedKept)
  useEffect(() => {
    try {
      window.localStorage.setItem(KEPT, JSON.stringify(kept))
    } catch {
      // Kept for this visit only, then.
    }
  }, [kept])
  const openKept = useCallback((q: QueryDrag) => {
    listQueries().then(
      shelf => {
        const now = shelf.queries.find(found => found.id === q.id)
        const at = now ?? q
        openInCypher(at.statement, at.parameters, { id: at.id, name: at.name, folder: at.folder })
      },
      () => openInCypher(q.statement, q.parameters, { id: q.id, name: q.name, folder: q.folder }),
    )
  }, [openInCypher])
  const dock = useMemo(() => [
    ...DOCK.filter(it => !('id' in it) || offers(it.id)),
    ...(kept.length ? [dockSeparator('kept')] : []),
    ...kept.map(q => dockItem({
      id: `query:${q.id}`,
      label: q.name,
      description: q.folder ? `${q.folder} · saved query` : 'Saved query',
      icon: <QueryIcon />,
      onSelect: () => openKept(q),
      movable: true,
      contextMenu: () => [
        menuAction('Open in Cypher', () => openKept(q)),
        menuSeparator(),
        menuAction('Remove from Dock', () => setKept(all => all.filter(k => k.id !== q.id))),
      ],
    })),
  ], [kept, openKept])
  const images = useDockImages(DOCK_ICONS, hosted)
  // Desk's gear stands in the dock for the studio's Settings, on its own as when hosted.
  const shownDock = useMemo(() => (hosted ? withImages(dockWithDesksSettings(dock), images) : dockWithDesksSettings(dock)), [hosted, dock, images])
  const shownMenus = useMemo(() => menusLessAboutAndSettings(menus, { about: 'About Drivine Studio', settings: 'Settings…' }), [menus])

  const pins = useMemo(() => ({
    accepts: QUERY_DRAG,
    onPin: (drag: Drag, before: string | null) => {
      const q = drag.payload as QueryDrag
      setKept(all => {
        const rest = all.filter(k => k.id !== q.id)
        const at = before ? rest.findIndex(k => `query:${k.id}` === before) : -1
        return at < 0 ? [...rest, q] : [...rest.slice(0, at), q, ...rest.slice(at)]
      })
    },
    onMove: (id: string, before: string | null) => {
      setKept(all => {
        const moving = all.find(k => `query:${k.id}` === id)
        if (!moving) return all
        const rest = all.filter(k => k !== moving)
        const at = before ? rest.findIndex(k => `query:${k.id}` === before) : -1
        return at < 0 ? [...rest, moving] : [...rest.slice(0, at), moving, ...rest.slice(at)]
      })
    },
  }), [])

  return (
    <DeskShell desk={desk} app={app}>
      <StudioContext.Provider value={studio}>
        <div className="studio">
          {!nativeBar && <MenuBar menus={shownMenus} status={status} leading={<span className="studio-mark" role="img" aria-label="Drivine" />} />}
          {/* In the desktop app on a Mac, where the window has no title bar: room for its traffic lights, to drag it by. */}
          {onMac(native) && <div className="studio-window-bar" aria-hidden="true" />}
          {/* There before what it says, as a screen reader reads out only what changes in one it knows: of the page's graph. */}
          {native?.takeFiles && <HandedFiles takeFiles={native.takeFiles} reloadConnections={reloadConnections} chooseConnection={chooseConnection} openInCypher={openInCypher} />}
          {page() && (
            <div className={notice ? 'studio-notice' : undefined} role="status">
              {notice && <>{notice} <Button onClick={() => setNotice(null)}>OK</Button></>}
            </div>
          )}
          <main className="studio-screen">
            <Desktop
              title={title}
              renderWindow={renderWindow}
              // What each window is looking at: Explore only reads; Cypher on a connection that allows writes changes it.
              note={id => noteOf(id, connection)}
              info={id => infoOf(id, connection, hosted)}
              limits={id => LIMITS[id] ?? null}
              // The studio opens on nothing: one person came to explore the model, another to run a statement.
              empty={<Welcome hosted={hosted} />}
            />
            <Dock entries={shownDock} label="Studio dock" pins={pins} />
          </main>
        </div>
      </StudioContext.Provider>
    </DeskShell>
  )
}
