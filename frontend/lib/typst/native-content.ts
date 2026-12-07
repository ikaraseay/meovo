/**
 * 已转换的 Typst 正文 → 补上 Typst 原生的结构。
 * ---------------------------------------------------------
 * 第一轮转换只做了「标记换写法」（表格、链接、列表）。
 * 这一层把三样东西交给 Typst 自己排：
 *
 *   1. 编号图表 —— `*表 3　三条分类轴*` + 一个块 → `#figure(...) <meovo-table-3>`。
 *      编号、题注、交叉引用都归 Typst，正文里的「见表 3」变成 `#ref`。
 *      附录表另起序号系列（A1、B1、C1）。
 *   2. Mermaid 的单链有向图 → 原生图（见 mermaidToTypst）。
 *   3. `pass^k` → 数学上标（Typst 标记里 `^` 不是特殊字符，会原样印出来）。
 *
 * ⚠️ 序号必须从 1 起连续 —— 连续才用 Typst 的自动编号（编号归 Typst 算），
 * 不连续就整组不动：正文里手写的号一旦对不上，比不转换更糟。
 */

import { CLASS } from '../dom-contract.ts'

/** 题注：`*表 3　三条分类轴*`（markdown 的 `**` 换成了 Typst 的 `*`） */
const CAPTION = /^\*(表|图|代码清单) ([A-Z]?\d+)　(.+)\*$/
/** 图的种类 —— 也是标签与序号系列的名字 */
const KIND = { 表: 'table', 图: 'diagram', 代码清单: 'listing' } as const
type Kind = (typeof KIND)[keyof typeof KIND]
/** kind → 题注里的名字（`#ref` 渲染出来的前缀） */
const SUPPLEMENT: Record<Kind, string> = { table: '表', diagram: '图', listing: '代码清单' }

/** 一行是不是代码围栏的开头 / 结尾 */
const FENCE = /^(`{3,})(.*)$/

/** 一个块：起止行（含） */
interface Block {
  start: number
  end: number
  text: string
  /** 代码围栏（```…```）还是 `#table(…)` */
  fenced: boolean
}

/** 紧跟在题注后面的那个块 */
function nextBlock(lines: string[], from: number): Block | undefined {
  let index = from
  while (index < lines.length && lines[index].trim() === '') index++
  const start = index
  if (start >= lines.length) return

  const fence = FENCE.exec(lines[start])
  if (fence) {
    for (let end = start + 1; end < lines.length; end++) {
      const close = FENCE.exec(lines[end])
      if (close && close[1].length >= fence[1].length && close[2].trim() === '') {
        return { start, end, text: lines.slice(start, end + 1).join('\n'), fenced: true }
      }
    }
    return
  }

  if (!lines[start].startsWith('#table(')) return
  for (let end = start + 1; end < lines.length; end++) {
    if (lines[end] === ')') {
      return { start, end, text: lines.slice(start, end + 1).join('\n'), fenced: false }
    }
  }
}

/**
 * Mermaid 的单链有向图（自下而上）→ 原生 Typst 图。
 *
 * Typst 的 HTML 导出会**丢掉** `stack` / `grid` / 绘图（只留警告），
 * 所以图必须分两头写：`target() == "html"` 走语义列表（屏幕阅读器读得到层序），
 * 其余目标（PDF、Typst App）走原生 `stack` + 描边块。
 *
 * 只认得这一种形状（`graph BT` + 单链 + 带 `<br/>` 的节点标签），
 * 认不出就原样留着代码块 —— 画错的图比不转换更糟。
 */
function mermaidToTypst(block: string): string | undefined {
  const lines = block.trimEnd().split('\n')
  if (lines[0]?.trim() !== '```mermaid' || lines.at(-1)?.trim() !== '```') return
  if (lines[1]?.trim() !== 'graph BT') return

  const nodes = new Map<string, [string, string]>()
  for (const line of lines.slice(2, -2)) {
    const node = /^(\w+)\["([^"<>&]+)<br\s*\/?>([^"<>&]+)"\]$/.exec(line.trim())
    if (!node || nodes.has(node[1])) return
    nodes.set(node[1], [node[2], node[3]])
  }

  const chain = lines.at(-2)?.trim().split(/\s*-->\s*/) ?? []
  const layers = chain.map((id) => nodes.get(id))
  if (layers.length < 2 || layers.some((layer) => !layer)) return
  // 单链：每个节点恰好出现一次，层序 = 边序
  if (new Set(chain).size !== chain.length || nodes.size !== chain.length) return

  const tuples = layers
    .map((layer) => `    (${JSON.stringify(layer![0])}, ${JSON.stringify(layer![1])}),`)
    .join('\n')
  return `#let layers = (
${tuples}
)
#context if target() == "html" {
  html.elem("ol", attrs: (class: "${CLASS.typstFlow}", role: "list"), layers.rev()
    .map(layer => html.elem("li")[#strong(layer.first()) #linebreak() #layer.last()])
    .join())
} else {
  let steps = ()
  for (index, layer) in layers.enumerate() {
    if index > 0 { steps.push(align(center, sym.arrow.t)) }
    steps.push(block(
      width: 100%, inset: 6pt, stroke: 0.5pt, radius: 4pt,
      align(center)[#strong(layer.first()) #linebreak() #layer.last()],
    ))
  }
  align(center, block(width: 70%, stack(dir: btt, spacing: 4pt, ..steps)))
}`
}

/** 题注 + 它身后的块 → 一整段 `#figure(...) <标签>` */
function figure(kind: Kind, prefix: string, caption: string, body: string, label: string): string {
  return [
    '#figure(',
    `  kind: "${prefix ? `${kind}-${prefix}` : kind}",`,
    `  supplement: [${SUPPLEMENT[kind]}],`,
    // 附录表另起序号系列：`numbering` 收一个函数，才排得出「A1」而不是「A」
    ...(prefix ? [`  numbering: n => "${prefix}" + str(n),`] : []),
    `  caption: figure.caption(position: top, separator: [　])[${caption}],`,
    ')[',
    body,
    `] <${label}>`,
  ].join('\n')
}

/** 一处待转换的编号图表 */
interface Candidate {
  /** 题注所在行 */
  captionLine: number
  /** 块的末行 —— 重建时连同中间的空白一起吃掉 */
  blockEnd: number
  /** `表 3` / `表 A1` —— 正文里引用它时写的样子 */
  name: string
  /** Typst 标签 —— 正文里的 `#ref` 指的就是它 */
  label: string
  /** 序号系列：`table` / `table-a` / `diagram` / `listing` */
  series: string
  figure: string
}

/**
 * 正文里的交叉引用与数学记号 —— 文档顺序在 figures 建好之后再扫。
 * 代码围栏与行内 raw 先匹配，原样吐回（行内 raw 跨行也要保护，所以整篇一起扫）。
 */
const TOKEN =
  /(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|(?<![\w\\])pass\^(k|\d+)|(代码清单|表|图) ([A-Z]?\d+)/g

/**
 * 把已转换的 Typst 正文里的编号图表、交叉引用与数学记号换成 Typst 原生写法。
 * @param source - .typ 正文（不含 frontmatter）
 * @returns 补上原生结构的正文；已经是原生写法的原样返回（可重复跑）
 */
export function upgradeNativeContent(source: string): string {
  const lines = source.split('\n')
  const candidates = new Map<number, Candidate>()
  /** 序号系列 → 出现过的号（按文档顺序） */
  const numbers = new Map<string, string[]>()

  for (let index = 0; index < lines.length; index++) {
    const caption = CAPTION.exec(lines[index])
    if (!caption || index > 0 && lines[index - 1].trim() !== '') continue
    const block = nextBlock(lines, index + 1)
    if (!block) continue

    const [, name, number, text] = caption
    const kind = KIND[name as keyof typeof KIND]
    // 认不出形状的块（不是表格 / 不是围栏 / Mermaid 画不出来）就不动它
    if (kind === 'table' && block.fenced) continue
    if (kind !== 'table' && !block.fenced) continue
    const body = kind === 'diagram' ? mermaidToTypst(block.text) : block.text
    if (!body) continue

    const prefix = /^[A-Z]/.exec(number)?.[0] ?? ''
    const series = prefix ? `${kind}-${prefix}` : kind
    const label = `meovo-${series.toLowerCase()}-${number}`
    numbers.set(series, [...(numbers.get(series) ?? []), number.slice(prefix.length)])
    candidates.set(index, {
      captionLine: index,
      blockEnd: block.end,
      name: `${name} ${number}`,
      label,
      series,
      figure: figure(kind, prefix, text, body, label),
    })
  }

  // 序号不连续 → 这一系列整组不动（正文里手写的号不能跟 Typst 算的对不上）
  const broken = new Set(
    [...numbers].filter(([, list]) => list.some((number, index) => number !== String(index + 1)))
      .map(([key]) => key),
  )
  const usable = [...candidates.values()].filter((candidate) => !broken.has(candidate.series))
  const refs = new Map(usable.map((candidate) => [candidate.name, candidate.label]))

  /** 题注行 → `#figure(...)` 源码；块的行从题注下一行铺到块末 */
  const figures = new Map(usable.map((candidate) => [candidate.captionLine, candidate]))
  const rebuilt: string[] = []
  for (let index = 0; index < lines.length; index++) {
    const candidate = figures.get(index)
    if (!candidate) {
      rebuilt.push(lines[index])
      continue
    }
    rebuilt.push(candidate.figure)
    index = candidate.blockEnd
  }

  return rebuilt.join('\n').replace(TOKEN, (match, _ticks, exponent, name, number) => {
    if (exponent) return `$"pass"^${exponent}$`
    if (!name) return match
    const label = refs.get(`${name} ${number}`)
    return label ? `#ref(<${label}>)` : match
  })
}
