/*
 * The page's side of hosted mode: the studio as one workspace of a Desk host, whose preload lends the page
 * `window.deskHost`. Run on its own, there is none, and nothing here is used.
 */

/** What the host's preload lends the page. */
export interface DeskHost {
  /** The one-time token for the studio's session: given once per page load, then null. */
  token(): Promise<string | null>
}

/** The host's bridge, where the studio is hosted. */
export const deskHost = (): DeskHost | undefined => (globalThis as { deskHost?: DeskHost }).deskHost

let signedIn: Promise<void> | undefined

/**
 * Has the host's token taken for the studio's session cookie, once per page load: every /api request needs the
 * cookie. The token is given only once, so a failure stays failed until the page is loaded again.
 */
export function signIn(host: DeskHost): Promise<void> {
  return (signedIn ??= (async () => {
    const token = await host.token()
    if (token === null) throw new Error('The host gave no sign-in token. Reload Drivine Studio from the host.')
    const answer = await fetch('/desk/session', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
    })
    if (!answer.ok) {
      const said = (await answer.json().catch(() => undefined)) as { error?: string } | undefined
      throw new Error(`The studio turned down the host's sign-in: ${said?.error ?? answer.status}`)
    }
  })())
}

/** When the page last reloaded itself for a new session, so that it never does so in a loop. */
const RELOADED = 'drivine-studio-reloaded'

/**
 * A request of the page's, hosted: once signed in. A 401 after that is a session the server no longer knows, as
 * the host restarted it with a new secret; the page is loaded again, which asks the host for a new token. Not twice
 * within a minute: then the 401 is the answer.
 */
export async function hostedFetch(host: DeskHost, path: string, init?: RequestInit): Promise<Response> {
  await signIn(host)
  const answer = await fetch(path, init)
  if (answer.status === 401 && reloadable()) location.reload()
  return answer
}

const reloadable = (): boolean => {
  try {
    const last = Number(sessionStorage.getItem(RELOADED) ?? 0)
    if (Date.now() - last < 60_000) return false
    sessionStorage.setItem(RELOADED, String(Date.now()))
    return true
  } catch {
    return false
  }
}

/** The lifecycle states the shell moves a workspace through. */
export type Lifecycle = 'visible' | 'hidden' | 'suspended' | 'discarded'

/** What the page answers the shell with: `desk.lifecycle.done`, and for `suspended` whether the host may stop the server. */
export interface LifecycleDone {
  readonly to: Lifecycle
  readonly stoppable?: boolean
}

/**
 * Answers the shell's `desk.lifecycle` message: `done` is called with each `desk.lifecycle.done` to send. Suspended,
 * the server lets go of its databases and says whether the host may stop it. Where it may not, as a write is under
 * way, a second `done` follows once the write has ended, saying it may.
 */
export async function onLifecycle(to: Lifecycle, done: (answer: LifecycleDone) => void, ask: typeof fetch = fetch): Promise<void> {
  const asked = async (untilWritten: boolean): Promise<LifecycleDone> => {
    const answer = await ask('/api/desk/lifecycle', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to, untilWritten }),
    })
    if (!answer.ok) throw new Error(`The studio's server didn't take the lifecycle change to ${to}: ${answer.status}`)
    return (await answer.json()) as LifecycleDone
  }
  const first = await asked(false)
  done(first)
  if (to === 'suspended' && first.stoppable === false) done(await asked(true))
}
