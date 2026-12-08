import type { Element, Root } from 'hast'
import { toText } from 'hast-util-to-text'
import { CLASS } from '../dom-contract.ts'

const TITLES = { zh: '摘要', en: 'Abstract' } as const
const KEYWORDS = { zh: /^关键词\s*[：:]/, en: /^keywords?\s*[：:]/i }
const HEADING = /^h[1-6]$/

function abstractStart(node: Element) {
  const heading = HEADING.test(node.tagName)
  const [label, rest] = node.children
  const inline = node.tagName === 'p'
    && label?.type === 'element' && /^(strong|em)$/.test(label.tagName)
    && rest?.type === 'text' && /^\s*[：:]/.test(rest.value)
  if (!heading && !inline) return

  const title = toText(heading ? node : label).trim().toLowerCase()
  const locale: keyof typeof TITLES | undefined = title === '摘要' ? 'zh' : title === 'abstract' ? 'en' : undefined
  if (locale) return { locale, heading, inline }
}

export function groupTypstAbstracts(root: Root): void {
  const blocks = root.children.flatMap((node, index) => node.type === 'element' ? [{ node, index }] : [])
  let cursor = 0
  let subtitle: Element | undefined
  while (blocks[cursor] && !abstractStart(blocks[cursor].node)) {
    const { node } = blocks[cursor]
    const [text] = node.children
    if (!subtitle && HEADING.test(node.tagName)) subtitle = node
    else if (node.tagName !== 'hr' && !(node.tagName === 'p' && node.children.length === 1
      && text?.type === 'element' && /^(strong|em)$/.test(text.tagName))) return
    cursor++
  }

  const sections: { start: number; end: number; section: Element }[] = []
  const firstTag = blocks[cursor]?.node.tagName
  if (!firstTag) return
  if (subtitle && firstTag !== 'p' && firstTag !== subtitle.tagName) return
  const headingTag = firstTag !== 'p' ? firstTag : subtitle?.tagName ?? 'h2'
  while (blocks[cursor]) {
    const block = blocks[cursor]
    const start = abstractStart(block.node)
    if (!start || sections.some(({ section }) => section.properties.lang === start.locale)) break

    const { node, index } = block
    const { locale, heading, inline } = start
    const paragraphs: Element[] = []
    if (inline) {
      const [, separator, ...children] = node.children
      if (separator.type !== 'text') break
      paragraphs.push({
        ...node,
        children: [{ ...separator, value: separator.value.replace(/^\s*[：:]\s*/, '') }, ...children],
      })
    }

    let end = index
    cursor++
    while (blocks[cursor]?.node.tagName === 'p' && !abstractStart(blocks[cursor].node)) {
      const paragraph = blocks[cursor++]
      const keywords = KEYWORDS[locale].test(toText(paragraph.node).trim())
      if (keywords && !paragraphs.some((node) => toText(node).trim())) break
      end = paragraph.index
      if (keywords) paragraph.node.properties.className = [CLASS.typstAbstractKeywords]
      paragraphs.push(paragraph.node)
      if (keywords) break
    }
    if (!paragraphs.some((node) => toText(node).trim())) break

    const title: Element = heading ? { ...node, tagName: headingTag } : {
      type: 'element',
      tagName: headingTag,
      properties: {},
      children: [{ type: 'text', value: TITLES[locale] }],
    }
    sections.push({
      start: index,
      end,
      section: {
        type: 'element',
        tagName: 'section',
        properties: { className: [CLASS.typstAbstract], lang: locale, ariaLabel: toText(title).trim() },
        children: [title, ...paragraphs],
      },
    })
  }

  for (const { start, end, section } of sections.reverse()) {
    root.children.splice(start, end - start + 1, section)
  }
}

export function typstAbstractText(root: Root, locale: keyof typeof TITLES): string {
  const section = root.children.find((node): node is Element => node.type === 'element'
    && node.tagName === 'section' && node.properties.lang === locale
    && Array.isArray(node.properties.className) && node.properties.className.includes(CLASS.typstAbstract))
  if (!section) return ''

  return section.children
    .filter((node): node is Element => node.type === 'element' && node.tagName === 'p'
      && !(Array.isArray(node.properties.className) && node.properties.className.includes(CLASS.typstAbstractKeywords)))
    .map((node) => toText(node))
    .join(' ').replace(/\s+/g, ' ').trim()
}
