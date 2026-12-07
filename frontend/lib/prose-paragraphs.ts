/**
 * 正文段落 —— 从编译好的正文 HTML 里取「.prose 的直系 p」。
 * ---------------------------------------------------------
 * 折叠阅读（TextFold）折的是正文里那些**直接**的段落：
 * 标题、列表项、引用块、表格单元格都不是段落 —— 折起来会把结构藏没。
 *
 * 构建期（AI 要点）与运行时（折叠阅读）必须取到**同一批**段落，
 * 否则摘要会贴到别的段上。这里从编译产物里取，口径与运行时一致：
 *   · 只取根节点下的 <p>（运行时的 `:scope > p`）
 *   · 含媒体的段落跳过（图片折起来就看不见了）
 */

import { fromHtml } from 'hast-util-from-html'
import { toText } from 'hast-util-to-text'

export interface ProseParagraph {
  /** 段落纯文本（空白压成单空格） */
  text: string
  /** 段落键 —— 与运行时的 foldKey 同一套算法 */
  key: string
}

/** 含媒体的段落运行时不会折 */
const MEDIA_TAGS = new Set(['img', 'video', 'iframe', 'audio', 'canvas', 'svg', 'object', 'embed', 'math'])

/** 段落里有没有媒体 */
function hasMedia(node: { children?: unknown[] }): boolean {
  for (const child of node.children ?? []) {
    const element = child as { type?: string; tagName?: string; children?: unknown[] }
    if (element.type !== 'element') continue
    if (element.tagName && MEDIA_TAGS.has(element.tagName)) return true
    if (element.children && hasMedia(element)) return true
  }
  return false
}

/**
 * 取正文里可折叠的段落。
 * @param html - 编译好的正文 HTML 片段
 * @param foldKeyOf - 段落文本 → 段落键（同一个算法，见 frontend/lib/text-fold-key.ts）
 */
export function extractProseParagraphs(
  html: string,
  foldKeyOf: (text: string) => string,
): ProseParagraph[] {
  if (!html) return []
  // fragment: true —— 只要片段，不要 hast-util-from-html 给的 html/head/body 外壳
  const tree = fromHtml(html, { fragment: true })
  const paragraphs: ProseParagraph[] = []
  for (const node of tree.children) {
    if (node.type !== 'element' || node.tagName !== 'p') continue
    if (hasMedia(node)) continue
    const text = toText(node).replace(/\s+/g, ' ').trim()
    if (!text) continue
    paragraphs.push({ text, key: foldKeyOf(text) })
  }
  return paragraphs
}
