import { env, pipeline } from '@huggingface/transformers'

// The hub answers any path with the UI, so a model file looked for there would come back as its index.html.
env.allowLocalModels = false
// The build ships onnxruntime's wasm; without this, transformers.js fetches it from a CDN instead.
if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = undefined

let asr: ReturnType<typeof load> | undefined
const load = () =>
  // The tiny model, 8-bit: about 28 MB to download, and fast enough on the CPU for a spoken message.
  pipeline('automatic-speech-recognition', 'onnx-community/moonshine-tiny-ONNX', { device: 'wasm', dtype: 'q8' })

/** Transcribes 16 kHz mono audio on this computer, loading the model (from Hugging Face the first time) on first use. */
self.onmessage = async ({ data }: MessageEvent<Float32Array>) => {
  try {
    if (!asr) {
      if (!(await caches.has(env.cacheKey))) postMessage({ download: true })
      asr = load()
    }
    const out = await (await asr)(data)
    postMessage({ text: (Array.isArray(out) ? out[0] : out).text })
  } catch (e) {
    asr = undefined
    postMessage({ error: e instanceof Error ? e.message : String(e) })
  }
}
