import { env, pipeline } from '@huggingface/transformers'

// The hub answers any path with the UI, so a model file looked for there would come back as its index.html.
env.allowLocalModels = false
// The build ships onnxruntime's wasm; without this, transformers.js fetches it from a CDN instead.
if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = undefined

// Both 8-bit, about 140 MB together once. Moonshine's time follows the audio's length, so it keeps up while the user
// talks; Whisper pads every clip to 30 s but is the more accurate and punctuates better, so it has the last word.
const MODELS = { live: 'onnx-community/moonshine-base-ONNX', final: 'onnx-community/whisper-base.en' }
type Kind = keyof typeof MODELS
const loaded: Partial<Record<Kind, ReturnType<typeof load>>> = {}
const load = (kind: Kind) => pipeline('automatic-speech-recognition', MODELS[kind], { device: 'wasm', dtype: 'q8' })

/** Transcribes 16 kHz mono audio on this computer, loading each model (from Hugging Face the first time) on first use. */
self.onmessage = async ({ data }: MessageEvent<{ audio: Float32Array; final: boolean }>) => {
  const kind: Kind = data.final ? 'final' : 'live'
  try {
    if (!loaded[kind]) {
      const cached = await (await caches.open(env.cacheKey)).keys()
      if (!cached.some(r => r.url.includes(MODELS[kind]))) postMessage({ download: true })
      loaded[kind] = load(kind)
      // The other one too, so the last pass doesn't wait for its download.
      if (kind === 'live' && !loaded.final) {
        loaded.final = load('final')
        loaded.final.catch(() => delete loaded.final)
      }
    }
    const out = await (await (loaded[kind] as ReturnType<typeof load>))(data.audio)
    postMessage({ text: (Array.isArray(out) ? out[0] : out).text })
  } catch (e) {
    delete loaded[kind]
    postMessage({ error: e instanceof Error ? e.message : String(e) })
  }
}
