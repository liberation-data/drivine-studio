import { foreign } from '../../../../server/http'
import { embedder } from '../../../../server/icons/labels'

/**
 * Starts loading the icon model, as the Cypher window opens, so it is ready by the time a statement's labels need it
 * (#83). Answers at once: the load goes on by itself, once, and the labels' icons await it there. Hosted, it loads
 * nothing, as embedder has no model then (#265).
 */
export function POST(request: Request) {
  const refused = foreign(request)
  if (refused) return refused
  void embedder()
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
}
