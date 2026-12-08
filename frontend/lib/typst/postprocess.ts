import GithubSlugger from 'github-slugger'
import { fromHtml } from 'hast-util-from-html'
import { defaultSchema, sanitize, type Schema } from 'hast-util-sanitize'
import { toHtml } from 'hast-util-to-html'
import { toText } from 'hast-util-to-text'
import { codeToHast } from 'shiki'
import type { Element, Root } from 'hast'
import { CLASS } from '../dom-contract.ts'
import { groupTypstAbstracts } from './abstract.ts'

export interface TypstHeading {
  depth: number
  slug: string
  text: string
}

const MEDIA_MARK = 'meovo-media:'
const SHIKI_THEMES = { light: 'github-light', dark: 'github-dark' } as const
const MATH_TAGS = [
  'math', 'mi', 'mn', 'mo', 'mtext', 'mspace', 'mrow', 'mfrac', 'msqrt', 'mroot',
  'msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover', 'mmultiscripts',
  'mprescripts', 'none', 'mtable', 'mtr', 'mtd', 'mstyle', 'mpadded', 'mphantom', 'menclose',
]
const MATH_ATTRS = [
  'accent', 'accentunder', 'align', 'columnalign', 'columnspacing', 'depth', 'displaystyle',
  'fence', 'height', 'largeop', 'linethickness', 'lspace', 'mathvariant', 'maxsize', 'minsize',
  'movablelimits', 'notation', 'rowalign', 'rowspacing', 'rspace', 'scriptlevel', 'separator',
  'stretchy', 'symmetric', 'voffset', 'width',
]
/** `ol` 的白名单 —— 默认只放行 GitHub 任务列表的 class，原生图的层序列表要并进同一条 */
const OL_ATTRIBUTES: NonNullable<Schema['attributes']>[string] = [
  ...(defaultSchema.attributes?.ol ?? []).filter(
    (entry) => !(Array.isArray(entry) && entry[0] === 'className'),
  ),
  // 白名单里同名属性只认第一条 —— className 拆成两条写会被整条丢掉
  ['className', 'contains-task-list', CLASS.typstFlow],
  ['role', 'list'],
]

const SCHEMA: Schema = {
  ...defaultSchema,
  clobberPrefix: '',
  tagNames: [...(defaultSchema.tagNames ?? []), 'figure', 'figcaption', 'u', 's', ...MATH_TAGS],
  attributes: {
    ...defaultSchema.attributes,
    h1: ['id'], h2: ['id'], h3: ['id'], h4: ['id'], h5: ['id'], h6: ['id'],
    code: ['dataLang'],
    a: [...(defaultSchema.attributes?.a ?? []), ['role', 'doc-biblioref', 'doc-backlink', 'doc-noteref']],
    img: [...(defaultSchema.attributes?.img ?? []), 'loading', 'dataTypstWidth'],
    ol: OL_ATTRIBUTES,
    s: [],
    section: [['role', 'doc-bibliography', 'doc-endnotes']],
    sup: [['role', 'doc-noteref', 'doc-backlink']],
    span: [['className', 'spoiler']],
    math: ['display', 'ariaLabel'],
    ...Object.fromEntries(MATH_TAGS.filter((tag) => tag !== 'math').map((tag) => [
      tag, [...MATH_ATTRS, ['className', /^[a-z-]+$/]],
    ])),
  },
  strip: ['script', 'style', 'template', 'iframe', 'object', 'embed', 'form'],
}

export const PLACEHOLDER_PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='),
  (char) => char.charCodeAt(0),
)

function isWebImage(path: string): boolean {
  return /^\/(?![\\/])|^https?:\/\//i.test(path) && !/[\u0000-\u0020\\]/.test(path)
}

export function rewriteRemoteImages(source: string): { source: string; placeholders: string[] } {
  const placeholders: string[] = []
  const tokens = /(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|\\.|\/\*[\s\S]*?\*\/|\/\/[^\n]*|(#block\(width: 100%, height: 1pt\))|#image\(\s*("(?:[^"\\]|\\.)*")((?:[^()"\\]|"(?:[^"\\]|\\.)*")*)\)|"(?:[^"\\]|\\.)*"/g
  const rewritten = source.replace(tokens, (match, _raw, legacyRule, literal?: string, args?: string) => {
    if (legacyRule) return '#html.elem("hr")'
    if (!literal) return match
    try {
      const src = JSON.parse(literal) as string
      if (!isWebImage(src)) return match
      const options = args ?? ''
      const alt = options.match(/,\s*alt\s*:\s*("(?:[^"\\]|\\.)*")/)
      const name = `_meovo_media_${placeholders.length}.png`
      const width = options.match(/,\s*width\s*:\s*(\d+(?:\.\d+)?(?:%|pt|cm|mm|in|em))\s*(?=,|$)/)?.[1]
      const payload = JSON.stringify({ src, alt: alt ? JSON.parse(alt[1]) : '', width })
      placeholders.push(name)
      const remaining = alt ? options.replace(alt[0], '') : options
      return `#image("/${name}", alt: ${JSON.stringify(MEDIA_MARK + payload)}${remaining})`
    } catch {
      return match
    }
  })
  return { source: rewritten, placeholders }
}

async function highlightCode(pre: Element): Promise<void> {
  const code = pre.children[0]
  if (code?.type !== 'element' || code.tagName !== 'code') return
  const lang = String(code.properties.dataLang || 'plaintext').trim()
  const text = toText(code, { whitespace: 'pre' }).replace(/\n$/, '')
  const highlight = (language: string) =>
    codeToHast(text, { lang: language, themes: SHIKI_THEMES, defaultColor: false })
  const tree = await highlight(lang).catch(() => highlight('plaintext'))
  const styled = tree.children[0]
  if (styled?.type !== 'element') return
  const classes = styled.properties.class ?? styled.properties.className ?? ''
  Object.assign(pre, styled)
  delete pre.properties.class
  pre.properties.className = (Array.isArray(classes) ? classes.map(String) : String(classes).split(/\s+/))
    .map((className) => className === 'shiki' ? 'astro-code' : className)
  pre.properties.dataLanguage = lang
}

function prepareImages(parent: Root | Element): void {
  for (const child of parent.children) {
    if (child.type !== 'element') continue
    if (child.tagName === 'span' && /^text-decoration:\s*underline;?$/.test(String(child.properties.style ?? ''))) {
      child.tagName = 'u'
    }
    if (child.tagName === 'img') {
      const alt = String(child.properties.alt ?? '')
      if (alt.startsWith(MEDIA_MARK)) {
        try {
          const payload = JSON.parse(alt.slice(MEDIA_MARK.length))
          if (typeof payload.src === 'string' && isWebImage(payload.src)) {
            child.properties.src = payload.src
            child.properties.alt = typeof payload.alt === 'string' ? payload.alt : ''
            child.properties.loading = 'lazy'
            if (typeof payload.width === 'string') child.properties.dataTypstWidth = payload.width
            if (child.properties.width === 1) delete child.properties.width
            if (child.properties.height === 1) delete child.properties.height
          }
        } catch {}
      }
    }
    prepareImages(child)
  }
}

/** 题注里的序号与标题之间是全角空格（`表 1　标题`）—— 把序号包进 <strong>，标题保持正体 */
function emphasiseCaptionNumber(caption: Element): void {
  const first = caption.children[0]
  if (first?.type !== 'text') return
  const separator = first.value.indexOf('\u3000')
  if (separator <= 0) return
  caption.children = [
    {
      type: 'element',
      tagName: 'strong',
      properties: {},
      children: [{ type: 'text', value: first.value.slice(0, separator) }],
    },
    { type: 'text', value: first.value.slice(separator) },
    ...caption.children.slice(1),
  ]
}

export async function postProcessTypstHtml(html: string): Promise<{
  html: string
  headings: TypstHeading[]
}> {
  const tree = fromHtml(html, { fragment: true })
  prepareImages(tree)
  const body = sanitize(tree, SCHEMA)
  if (body.type !== 'root') throw new Error('Invalid Typst HTML fragment')
  groupTypstAbstracts(body)
  const slugger = new GithubSlugger()
  const headings: TypstHeading[] = []
  const codeBlocks: Element[] = []
  const headingNodes: Element[] = []
  const visit = (parent: Root | Element) => {
    const tag = parent.type === 'element' ? parent.tagName : ''
    const figureCaption = parent.type === 'element' && parent.tagName === 'figure'
      ? parent.children.find(
          (child): child is Element => child.type === 'element' && child.tagName === 'figcaption',
        )
      : undefined
    if (figureCaption && parent.children.some((node) => node.type === 'element' && node.tagName === 'table')) {
      parent.children = [figureCaption, ...parent.children.filter((node) => node !== figureCaption)]
    }
    if (figureCaption) emphasiseCaptionNumber(figureCaption)
    if (parent.type === 'element' && tag === 'sup') {
      const role = parent.properties.role
      const link = parent.children.find((node) => node.type === 'element' && node.tagName === 'a')
      if (link?.type === 'element' && (role === 'doc-noteref' || role === 'doc-backlink')) {
        link.properties.role = role
        delete parent.properties.role
      }
    }
    if (tag === 'thead') {
      for (const row of parent.children) {
        if (row.type !== 'element' || row.tagName !== 'tr') continue
        for (const cell of row.children) {
          if (cell.type === 'element' && cell.tagName === 'th' && !cell.properties.scope && !cell.properties.colSpan) {
            cell.properties.scope = 'col'
          }
        }
      }
    }
    for (const node of parent.children) {
      if (node.type !== 'element') continue
      if (node.tagName === 'a' && String(node.properties.href ?? '').startsWith('#meovo-bib-')) {
        node.properties.role = 'doc-biblioref'
      }
      if (/^h[1-6]$/.test(node.tagName)) headingNodes.push(node)
      if (node.tagName === 'pre') codeBlocks.push(node)
      if (node.tagName === 'img') {
        const width = String(node.properties.dataTypstWidth ?? '')
        delete node.properties.dataTypstWidth
        if (/^\d+(?:\.\d+)?(?:%|pt|cm|mm|in|em)$/.test(width)) node.properties.style = `width:${width}`
      }
      visit(node)
    }
    parent.children = parent.children.map((node) => {
      if (node.type !== 'element' || node.tagName !== 'table') return node
      const caption = node.children.find((child) => child.type === 'element' && child.tagName === 'caption') ?? figureCaption
      return {
        type: 'element',
        tagName: 'div',
        properties: {
          className: [CLASS.proseTableScroll],
          tabIndex: 0,
          ...(caption ? { role: 'region', ariaLabel: toText(caption) } : {}),
        },
        children: [node],
      }
    }) as typeof parent.children
  }
  visit(body)
  for (const heading of headingNodes) {
    if (typeof heading.properties.id === 'string') slugger.slug(heading.properties.id)
  }
  for (const heading of headingNodes) {
    const text = toText(heading).trim()
    const slug = String(heading.properties.id || slugger.slug(text || 'section'))
    heading.properties.id = slug
    headings.push({ depth: Number(heading.tagName[1]), slug, text })
  }
  await Promise.all(codeBlocks.map(highlightCode))
  return { html: toHtml(body), headings }
}
