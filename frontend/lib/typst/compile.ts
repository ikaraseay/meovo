/**
 * Typst → HTML 编译（构建期）。
 * ---------------------------------------------------------
 * Typst 是文章的排版引擎：源文件是 .typ，编译出来是一段 HTML 片段，
 * 塞进文章页的 .prose 容器里。站点的样式（prose.css）继续管排版，
 * 编译器只管结构。
 *
 * 后处理（标题锚点 / Shiki 代码块 / 图片地址）与后台预览共用同一份
 * —— 见 frontend/lib/typst/postprocess.ts。
 *
 * ⚠️ **不注册字体**：Typst 的 HTML 导出交出的是文本（不是字形轮廓），
 *    排版由浏览器的字体与站点的 prose.css 负责。注册字体只会多背一份字库，
 *    还会把中文字形锁死在某个字库上。
 */

import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createTypstCompiler } from 'typst-wasm'
import { createWorkerThread } from 'typst-wasm/worker/node'
import type { TypstHeading } from './postprocess.ts'
import { renderTypst } from './render.ts'

export type { TypstHeading }

export interface TypstCompileResult {
  /** 文章正文片段（可直接塞进 .prose） */
  html: string
  /** 标题目录 —— 深度沿用 HTML 的 h1..h6 */
  headings: TypstHeading[]
  /** 编译器的警告（错误会直接抛错） */
  warnings: string[]
}

export interface TypstCompileOptions {
  /** 主文件在虚拟工程里的名字 —— 报错的文件名就是它 */
  mainFileName?: string
}

const require = createRequire(import.meta.url)

/** typst-wasm 的引擎文件在哪儿（pnpm 的软链路径不固定，从 worker 入口反推） */
function enginePaths() {
  const workerEntry = require.resolve('typst-wasm/worker/node')
  const distDir = join(dirname(workerEntry), '..')
  return {
    engineDir: join(distDir, 'engine'),
    workerUrl: pathToFileURL(join(distDir, 'worker', 'worker-thread.js')),
  }
}

/** 编译器 —— 建一次，编译很多次（wasm 有 22MB，别重复初始化） */
let compilerPromise: Promise<Awaited<ReturnType<typeof createTypstCompiler>>> | null = null
let queue = Promise.resolve()

async function getCompiler() {
  compilerPromise ??= (async () => {
    const { engineDir, workerUrl } = enginePaths()
    const module = async (name: string) =>
      WebAssembly.compile(await readFile(join(engineDir, name)))
    const [core, core2, core3] = await Promise.all(
      ['engine.core.wasm', 'engine.core2.wasm', 'engine.core3.wasm'].map(module),
    )
    return createTypstCompiler({
      coreModules: {
        'engine.core.wasm': core,
        'engine.core2.wasm': core2,
        'engine.core3.wasm': core3,
      },
      backend: 'worker',
      worker: () => createWorkerThread(workerUrl),
    })
  })()
  return compilerPromise
}

/**
 * 收掉编译器 —— worker 线程会吊住事件循环，不收的话构建完不退出。
 * 收掉之后下一次编译会重新初始化（wasm 22MB，约半秒）。
 */
export async function disposeTypstCompiler(): Promise<void> {
  const disposal = queue.then(async () => {
    const pending = compilerPromise
    compilerPromise = null
    const compiler = await pending?.catch(() => undefined)
    await compiler?.dispose()
  })
  queue = disposal.catch(() => {})
  await disposal
}

/**
 * 编译一段 Typst 源码。
 * @param source - .typ 源码（不含 frontmatter）
 * @param options - 编译选项
 * @returns 编译结果：HTML 片段 + 标题目录 + 警告
 */
export async function compileTypst(
  source: string,
  options: TypstCompileOptions = {},
): Promise<TypstCompileResult> {
  const result = queue.then(async () => renderTypst(await getCompiler(), source, options.mainFileName))
  queue = result.then(() => {}, () => {})
  return result
}
