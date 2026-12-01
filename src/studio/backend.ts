/*
 * What answers the page: the studio's server, or, where the page has none (the studio in the browser, #78), something
 * in the page that answers as it would. Every request the page makes is made here, so the rest of it can't tell which.
 */

/** Answers the page's requests, as the studio's server does: `path` is the server's, from `/api`. */
export interface Backend {
  ask(path: string, init?: RequestInit): Promise<Response>
  /** Where the browser may load what is at the path by itself, as an image. */
  url(path: string): string
}

/** The studio's server, which served the page. */
export const server: Backend = { ask: (path, init) => fetch(path, init), url: path => path }

let backend = server

/** Has the page's requests answered by the one given. Set once, before the page asks anything. */
export function setBackend(given: Backend): void {
  backend = given
}

/** The answer to a request of the page's, with `fetch`'s arguments and its Response. */
export const ask = (path: string, init?: RequestInit): Promise<Response> => backend.ask(path, init)

/** Where the browser may load what is at one of the server's paths by itself. */
export const urlOf = (path: string): string => backend.url(path)
