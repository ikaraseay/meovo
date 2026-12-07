import type { TypstCompiler } from 'typst-wasm'
import { PLACEHOLDER_PNG, postProcessTypstHtml, rewriteRemoteImages } from './postprocess.ts'

/**
 * 题注前缀 —— 手写的 `#figure(...)` 默认是英文的 `Table 1: …`，
 * 跟站内转换过的图表（`表 1　…`）不是一套写法。给一份中文默认值，
 * 正文里自己 `#set figure(...)` 的照旧覆盖（set 规则后写的赢）。
 *
 * 只认元素种类（`table` / `image`）—— 站内转换出来的图表用的是自定义 kind
 * （`"table"` / `"diagram"` / `"listing"`）并自带 supplement，不受影响。
 */
const PREAMBLE = `#show figure.where(kind: table): set figure(supplement: [表])
#show figure.where(kind: image): set figure(supplement: [图])
#set figure.caption(position: top, separator: [　])
`
/** 前缀占的行数与字节数 —— 诊断里的位置要减回去，才对得上作者写的源码 */
const PREAMBLE_LINES = PREAMBLE.split('\n').length - 1
const PREAMBLE_BYTES = new TextEncoder().encode(PREAMBLE).length

interface TypstDiagnostic {
  formatted?: string
  message?: string
  severity?: string
  file?: string
  line?: number
  column?: number
  start?: number
  end?: number
}

/** 诊断位置搬回作者源码的坐标系（只有主文件里的才需要搬） */
function relocate(diagnostic: TypstDiagnostic, mainFileName: string): TypstDiagnostic {
  if (diagnostic.file !== mainFileName) return diagnostic
  return {
    ...diagnostic,
    ...(typeof diagnostic.line === 'number' ? { line: diagnostic.line - PREAMBLE_LINES } : {}),
    ...(typeof diagnostic.start === 'number' ? { start: diagnostic.start - PREAMBLE_BYTES } : {}),
    ...(typeof diagnostic.end === 'number' ? { end: diagnostic.end - PREAMBLE_BYTES } : {}),
  }
}

/** 诊断写成一行 —— 带上位置，作者才知道该改哪一行 */
function describe(diagnostic: TypstDiagnostic): string {
  const text = diagnostic.formatted || diagnostic.message || ''
  if (typeof diagnostic.line !== 'number') return text
  const column = typeof diagnostic.column === 'number' ? `:${diagnostic.column}` : ''
  return `${diagnostic.file ?? ''}:${diagnostic.line}${column} ${text}`
}

export async function renderTypst(compiler: TypstCompiler, source: string, mainFileName = 'main.typ') {
  const { source: prepared, placeholders } = rewriteRemoteImages(source)
  await compiler.clearFiles()
  await compiler.setMain(mainFileName)
  await compiler.addSource(mainFileName, PREAMBLE + prepared)
  for (const name of placeholders) await compiler.addFile(name, PLACEHOLDER_PNG)
  try {
    const result = await compiler.compile({ format: 'html' })
    const rendered = await postProcessTypstHtml(result.output)
    const warnings = result.diagnostics
      .filter((diagnostic) => diagnostic.severity === 'warning')
      .map((diagnostic) => relocate(diagnostic, mainFileName))
      .map(describe)
    return { ...rendered, warnings }
  } catch (error) {
    const diagnostics = (error as { diagnostics?: TypstDiagnostic[] }).diagnostics
    throw new Error(
      diagnostics?.filter((diagnostic) => diagnostic.severity !== 'warning')
        .map((diagnostic) => relocate(diagnostic, mainFileName))
        .map(describe).filter(Boolean).join('\n') ||
        (error instanceof Error ? error.message : String(error)),
    )
  }
}
