import type { APIRoute } from 'astro'
import { getVisiblePosts } from '../../../lib/content-queries'
import { getPostLocale, getPostSlug } from '../../../lib/post-identity'

export async function getStaticPaths() {
  const posts = await getVisiblePosts()
  return posts.flatMap((post) => {
    const metadata = post.rendered?.metadata?.frontmatter as { legacyMarkdown?: unknown } | undefined
    const body = metadata?.legacyMarkdown
    if (post.data.license === 'all-rights' || typeof body !== 'string') return []
    const lang = getPostLocale(post)
    const slug = getPostSlug(post)
    return [{ params: { lang, slug }, props: { body } }]
  })
}

export const GET: APIRoute = ({ props }) =>
  new Response('\uFEFF' + props.body, { headers: { 'content-type': 'text/plain; charset=utf-8' } })
