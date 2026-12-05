/*
 * What answers the page: the studio's server, or, where the page has none (the studio in the browser, #78), something
 * in the page that answers as it would. Every request the page makes is made here, so the rest of it can't tell which.
 */

import { deskHost, hostedFetch } from './hosted'

/** Answers the page's requests, as the studio's server does: `path` is the server's, from `/api`. */
export interface Backend {
  /**
   * The answer, refusals included, as a Response of its status. It must reject once the init's signal is aborted, as
   * `fetch` does: a caller that aborted takes any answer that still comes as the current one.
   */
  ask(path: string, init?: RequestInit): Promise<Response>
  /**
   * Where the browser may load what is at the path by itself, as an image: known at once, and safe unquoted in a CSS
   * `url()`, so with no space, quote or parenthesis in it.
   */
  url(path: string): string
  /** Given where there is no server, and the studio is what a page can be. */
  readonly page?: Page
}

/** The studio in a page: what of it there is, and its graph, which goes back as it started. */
export interface Page {
  /** The windows there are. The rest need a server: its databases, files or Docker. */
  readonly windows: readonly string[]
  /** Puts the graph back as it started. */
  reset(): Promise<void>
  /** Hears of each time the graph went back by itself, as where a statement was stopped. Returns the way to stop listening. */
  onRestart(listener: () => void): () => void
}

/** The studio's server, which served the page: hosted, through the host's sign-in (see hosted.ts). */
export const server: Backend = {
  ask: (path, init) => {
    const host = deskHost()
    return host ? hostedFetch(host, path, init) : fetch(path, init)
  },
  url: path => path,
}

let backend = server

/** Has the page's requests answered by the one given. Set once, before the page asks anything. */
export function setBackend(given: Backend): void {
  backend = given
}

/** The answer to a request of the page's, with `fetch`'s arguments and its Response. */
export const ask = (path: string, init?: RequestInit): Promise<Response> => backend.ask(path, init)

/** Where the browser may load what is at one of the server's paths by itself. */
export const urlOf = (path: string): string => backend.url(path)

/** The studio in a page, where this is it. */
export const page = (): Page | undefined => backend.page

/** Whether there is a window, where the studio is. */
export const offers = (window: string): boolean => !backend.page || backend.page.windows.includes(window)
