import { env, pipeline } from '@huggingface/transformers'

/**
 * The icon model, from the page's own files: the folder this Worker is in holds the model, its tokenizer and
 * onnxruntime's Wasm (scripts/build-page.mjs). Nothing is asked of any other site.
 */
export async function load(): Promise<(text: string) => Promise<number[]>> {
  const here = new URL('./', (globalThis as unknown as { location: { href: string } }).location.href)
  env.allowRemoteModels = false
  env.allowLocalModels = true
  // A path, not a URL: transformers.js looks for a local file, as the tokenizer's, only where its path isn't a URL.
  env.localModelPath = here.pathname
  // Not in the origin's Cache Storage, which the site's other pages share and which keeps each deploy's model for good:
  // the files are the browser's to cache, at a path each build names anew.
  env.useBrowserCache = false
  const wasm = env.backends.onnx.wasm!
  wasm.wasmPaths = here.href
  // One thread: more need the page isolated across origins, which a site of static files can't ask for.
  wasm.numThreads = 1
  const extract = await pipeline('feature-extraction', process.env.PAGE_MODEL_ID!, { dtype: 'q8', device: 'wasm' })
  return async text => Array.from((await extract(text, { pooling: 'mean', normalize: true })).data as Float32Array)
}
