/**
 * 文章的纯文本 —— 给搜索索引与 llms.txt 用。
 * ---------------------------------------------------------
 * 正文现在是 Typst 源码：`*强调*`、`#link("url")[文字]` 这些标记对读者没用，
 * 对搜索也没用（读者搜的是「强调」，不是「*强调*」）。
 *
 * 所以这里取**渲染之后**的正文再剥掉标签 —— 读者看到的什么样，索引里就是什么样。
 */

import { fromHtml } from 'hast-util-from-html'
import { toText } from 'hast-util-to-text'
import type { Locale } from '../i18n/index.ts'
import type { Post } from './post-identity.ts'
import { typstAbstractText } from './typst/abstract.ts'

/** 渲染后的正文 → 纯文本 */
/**
 * 一篇文章的纯文本。
 * @param post - 文章
 */
export function postText(post: Post, { excludeCode = false } = {}): string {
  const rendered = post.rendered?.html
  if (rendered) {
    const html = excludeCode ? rendered.replace(/<(pre|code)\b[^>]*>[\s\S]*?<\/\1>/g, ' ') : rendered
    return toText(fromHtml(html, { fragment: true })).replace(/\s+/g, ' ').trim()
  }
  return (post.body ?? '').replace(/\s+/g, ' ').trim()
}

export function postDescription(post: Post, locale: Locale): string {
  const description = post.data.description.trim()
  if (description) return description

  const html = post.rendered?.html
  const abstract = html ? typstAbstractText(fromHtml(html, { fragment: true }), locale) : ''
  return Array.from(abstract || postText(post, { excludeCode: true }))
    .slice(0, 160).join('').trim() || post.data.title
}
