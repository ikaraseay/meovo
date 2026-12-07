/**
 * 文章的 Typst 原文 —— 协议卡上「查看 Typst 原文」指向的地方。
 * ---------------------------------------------------------
 * 静态输出：每篇可见文章一个 .typ 文件，内容是正文源码（不含 frontmatter）。
 * 草稿与定时未到的文章不生成（走 getVisiblePosts 的可见性判定）。
 */
import type { APIRoute } from 'astro'
import { getVisiblePosts } from '../../../lib/content-queries'
import { getPostLocale, getPostSlug } from '../../../lib/post-identity'

export async function getStaticPaths() {
  const posts = await getVisiblePosts()
  return posts.filter((post) => post.data.license !== 'all-rights').map((post) => ({
    params: { lang: getPostLocale(post), slug: getPostSlug(post) },
    props: { body: post.body ?? '' },
  }))
}

export const GET: APIRoute = ({ props }) =>
  new Response('\uFEFF' + props.body, {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
