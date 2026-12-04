import type { EmbedAnswered, EmbedAsked } from './nearest'

// The Worker that holds the icon model (see nearest.ts), apart from the graph's: a model that fails, or is slow to load,
// costs no statement anything, and a statement stopped costs the model nothing. Its runtime is imported once this has
// run, not by it, as a message sent before `onmessage` is set is lost.
const scope = globalThis as unknown as { onmessage: (event: { data: EmbedAsked }) => void; postMessage(message: EmbedAnswered): void }
let model: Promise<(text: string) => Promise<number[]>> | undefined
scope.onmessage = ({ data }) => {
  model ??= import('./model-engine').then(({ load }) => load())
  void model.then(embed => embed(data.text)).then(
    vector => scope.postMessage({ id: data.id, vector }),
    (e: unknown) => scope.postMessage({ id: data.id, error: e instanceof Error ? e.message : String(e) }),
  )
}
