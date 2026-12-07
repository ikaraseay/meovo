import { createTypstCompiler } from 'typst-wasm'
import { createWebWorker } from 'typst-wasm/worker/browser'
import workerUrl from 'typst-wasm/worker/web-worker?worker&url'
import coreUrl from 'typst-wasm/engine/engine.core.wasm?url&no-inline'
import core2Url from 'typst-wasm/engine/engine.core2.wasm?url&no-inline'
import core3Url from 'typst-wasm/engine/engine.core3.wasm?url&no-inline'
import { renderTypst } from './render.ts'

let compiler: ReturnType<typeof createTypstCompiler> | undefined
let queue = Promise.resolve()

async function loadModule(url: string) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
  return WebAssembly.compile(await response.arrayBuffer())
}

function getCompiler() {
  compiler ??= (async () => {
    const [core, core2, core3] = await Promise.all(
      [coreUrl, core2Url, core3Url].map(loadModule),
    )
    return createTypstCompiler({
      coreModules: {
        'engine.core.wasm': core,
        'engine.core2.wasm': core2,
        'engine.core3.wasm': core3,
      },
      worker: () => createWebWorker(workerUrl),
    })
  })().catch((error) => {
    compiler = undefined
    throw error
  })
  return compiler
}

export function previewTypst(source: string) {
  const result = queue.then(async () => renderTypst(await getCompiler(), source))
  queue = result.then(() => {}, () => {})
  return result
}
