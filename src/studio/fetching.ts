/** A refusal for a graph that isn't there, in a database the studio can make it in when asked to (Create the Graph). */
export class NoGraph extends Error {}

/** The answer's JSON, or an Error saying why there is none: the server answers a refusal as { error }. */
export async function read<T>(response: Response): Promise<T> {
  if (response.ok) return (await response.json()) as T
  // Anything without an error of its own is the server or the network.
  const problem = (await response.json().catch(() => null)) as { error?: string; noGraph?: boolean } | null
  const why = problem?.error ?? `The studio answered ${response.status}`
  throw problem?.noGraph ? new NoGraph(why) : new Error(why)
}

/** A request with a JSON body, if any. */
export const json = (method: string, body?: unknown, signal?: AbortSignal): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  ...(signal ? { signal } : {}),
})
