import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fromHtml } from 'hast-util-from-html'
import { toText } from 'hast-util-to-text'
import { postDescription } from '../frontend/lib/post-text.ts'
import type { Post } from '../frontend/lib/post-identity.ts'
import { extractProseParagraphs } from '../frontend/lib/prose-paragraphs.ts'
import { foldKey } from '../frontend/lib/text-fold-key.ts'
import { compileTypst, disposeTypstCompiler } from '../frontend/lib/typst/compile.ts'
import { markdownToTypst } from '../frontend/lib/typst/from-markdown.ts'
import { parseTypstFrontmatter } from '../frontend/lib/typst/frontmatter.ts'
import { upgradeNativeContent } from '../frontend/lib/typst/native-content.ts'
import { moveAsideNotesToFootnotes } from '../frontend/lib/typst/references.ts'

test('双语摘要保留原文与目录锚点，分享描述按内容语言选择', async () => {
  const source = [
    '= 副标题',
    '*Subtitle*',
    '#html.elem("hr")',
    '= 摘要 <摘要>',
    '研究保留 _行内格式_。',
    '*关键词*：排版',
    '*Abstract*: This keeps #link("https://example.com")[links].',
    'This is the second paragraph.',
    '*Keywords*: typography',
    '正文第一句。正文第二句。',
    '= 引言',
    '章节正文。',
  ].join('\n\n')
  try {
    const { html, headings } = await compileTypst(source)
    assert.deepEqual(headings.map(({ slug, depth }) => [slug, depth]), [
      ['副标题', 2], ['摘要', 2], ['abstract', 2], ['引言', 2],
    ])
    assert.match(html, /<section class="typst-abstract" lang="zh" aria-label="摘要"><h2 id="摘要">摘要<\/h2><p>研究保留 <em>行内格式<\/em>。<\/p><p class="typst-abstract-keywords"><strong>关键词<\/strong>：排版<\/p><\/section>/)
    assert.match(html, /<section class="typst-abstract" lang="en" aria-label="Abstract"><h2 id="abstract">Abstract<\/h2><p>This keeps <a href="https:\/\/example\.com">links<\/a>\.<\/p><p>This is the second paragraph\.<\/p><p class="typst-abstract-keywords"><strong>Keywords<\/strong>: typography<\/p><\/section>/)
    assert.deepEqual(extractProseParagraphs(html, foldKey).map(({ text }) => text), [
      'Subtitle', '正文第一句。正文第二句。', '章节正文。',
    ])

    const post = { data: { description: '', title: '文章' }, rendered: { html } } as Post
    assert.equal(postDescription(post, 'zh'), '研究保留 行内格式。')
    assert.equal(postDescription(post, 'en'), 'This keeps links. This is the second paragraph.')
    assert.equal(postDescription({ ...post, data: { ...post.data, description: ' 手填描述 ' } }, 'zh'), '手填描述')
    assert.equal(postDescription({ ...post, rendered: { html: '<p>正文回退。</p>' } }, 'zh'), '正文回退。')
  } finally {
    await disposeTypstCompiler()
  }
})

test('正式章节里的小结仍留在普通正文中', async () => {
  try {
    const { html, headings } = await compileTypst('= 第一节\n\n正文。\n\n== 摘要\n\n这一节的小结。')
    assert.doesNotMatch(html, /typst-abstract/)
    assert.deepEqual(headings.map(({ slug }) => slug), ['第一节', '摘要'])
    assert.match(html, /<p>这一节的小结。<\/p>/)
  } finally {
    await disposeTypstCompiler()
  }
})

test('Typst 保留目录、代码、表头、数学和站内图片', async () => {
  const source = [
    markdownToTypst('## 第一节\n\n## 第一节\n\n| 名称 | 值 |\n| --- | --- |\n| A | B |\n\n---'),
    '$ frac(a, b) $',
    '#image("/media/test.png?a=1&b=2", alt: "示例", width: 50%)',
    '```typ\n#image("/media/code.png")\n```',
    '#html.elem("script")[unsafe]',
  ].join('\n\n')
  try {
    const { html, headings } = await compileTypst(source, { mainFileName: 'zh/example.typ' })
    assert.deepEqual(headings.map(({ slug }) => slug), ['第一节', '第一节-1'])
    assert.match(html, /<hr>/)
    assert.match(html, /class="prose-table-scroll"[^>]*><table><thead><tr><th scope="col">名称<\/th>/)
    assert.match(html, /<math display="block"><mfrac>/)
    assert.match(html, /<img src="\/media\/test\.png\?a=1&#x26;b=2" alt="示例"[^>]*style="width:50%"/)
    assert.match(html, /class="astro-code /)
    assert.match(toText(fromHtml(html, { fragment: true })), /#image\("\/media\/code\.png"\)/)
    assert.doesNotMatch(html, /unsafe|data:image/)
  } finally {
    await disposeTypstCompiler()
  }
})

test('Typst 导入保留引号、反斜杠及元信息', () => {
  const title = '文章 "标题" \\ 示例'
  const raw = `---\ntitle: ${JSON.stringify(title)}\ntags: ["中文", "typst"]\nseries:\n  order: 2\n---\n\n= 正文\n`
  assert.deepEqual(parseTypstFrontmatter(raw), {
    fields: { title, tags: ['中文', 'typst'], series: { order: 2 } },
    body: '= 正文',
  })
})

test('脚注复用编号，返回链接有效，代码中的标记不转换', async () => {
  const markdown = [
    '正文[^note]再次引用[^note]，保留 `[^note]`。',
    '[^note]: *首段*。',
    '    继续阅读。',
    '',
    '    第二段。',
  ].join('\n')
  try {
    const { html } = await compileTypst(markdownToTypst(markdown))
    assert.equal((html.match(/role="doc-noteref"/g) ?? []).length, 2)
    const target = /<a href="#([^"]+)" role="doc-noteref">1<\/a>/.exec(html)?.[1]
    assert.ok(target)
    assert.ok(html.includes(`<li id="${target}">`))
    assert.match(html, /<a href="#meovo-note-1" role="doc-backlink">1<\/a>/)
    assert.match(html, /<em>首段<\/em>。 继续阅读。/)
    assert.match(html, /第二段。/)
    assert.match(html, /<code>\[\^note\]<\/code>/)
  } finally {
    await disposeTypstCompiler()
  }
})

test('数字引文链接到同编号的参考文献，小注转换保留内容', async () => {
  const source = markdownToTypst([
    '正文[1]再引\\[2\\]。`[1]`。',
    '',
    '> **小注：** 保留 `说明`。',
    '',
    '## 参考文献',
    '',
    '[1] 第一来源。',
    '',
    '[2] 第二来源。',
  ].join('\n'))
  try {
    const { html } = await compileTypst(moveAsideNotesToFootnotes(source))
    for (const number of [1, 2]) {
      assert.ok(html.includes(`href="#meovo-bib-${number}" role="doc-biblioref">[${number}]</a>`))
      assert.ok(html.includes(`id="meovo-bib-${number}">[${number}]`))
    }
    assert.match(html, /<code>\[1\]<\/code>/)
    assert.match(html, /role="doc-endnotes".*<strong>小注：<\/strong> 保留 <code>说明<\/code>/s)
  } finally {
    await disposeTypstCompiler()
  }
})

/** 一张最小表格 —— `#table(…)` 的形状跟 from-markdown 吐出来的一致 */
const table = (cell: string) => `#table(\n  columns: 1,\n  [${cell}],\n)`

test('编号图表交给 Typst：题注、交叉引用、附录系列与 Mermaid 图', async () => {
  const source = [
    '*表 1　第一张表*',
    '',
    table('A'),
    '',
    '正文见表 1，行内 `表 1` 不动，可靠性看 pass^k。',
    '',
    '*图 1　四层职责*',
    '',
    '```mermaid',
    'graph BT',
    '    BASE["基座<br/>能力从何而来？"]',
    '    RT["运行时层<br/>执行、状态"]',
    '    BASE --> RT',
    '```',
    '',
    '见图 1。',
    '',
    '*表 A1　附录表*',
    '',
    table('B'),
    '',
    '#figure(table(columns: 2, table.header(table.cell(colspan: 2)[引脚分组]), [GPIO4], [SDA]), caption: [引脚图])',
  ].join('\n')
  const upgraded = upgradeNativeContent(source)
  // 可重复跑：已经是原生写法的正文原样返回
  assert.equal(upgradeNativeContent(upgraded), upgraded)
  try {
    const { html } = await compileTypst(upgraded)
    // 编号与题注归 Typst 算，交叉引用变成链接
    assert.match(html, /<figure id="meovo-table-1"><figcaption><strong>表\u00a01<\/strong>\u3000第一张表<\/figcaption>/)
    assert.match(html, /<a href="#meovo-table-1">表\u00a01<\/a>/)
    assert.match(html, /<a href="#meovo-diagram-1">图\u00a01<\/a>/)
    // 附录另起序号系列
    assert.match(html, /<figcaption><strong>表\u00a0A1<\/strong>\u3000附录表<\/figcaption>/)
    assert.match(html, /<figure><figcaption><strong>表\u00a01<\/strong>\u3000引脚图<\/figcaption><div class="prose-table-scroll"[^>]+aria-label="[^"]+引脚图"><table><thead><tr><th colspan="2">引脚分组<\/th>/)
    // Mermaid 变成语义列表：视觉自上而下（运行时层在上，基座在下）
    assert.match(
      html,
      /<ol class="typst-flow" role="list"><li><strong>运行时层<\/strong><br>执行、状态<\/li><li><strong>基座<\/strong><br>能力从何而来？<\/li><\/ol>/,
    )
    assert.doesNotMatch(html, /```mermaid/)
    // pass^k 进数学模式（Typst 标记里 `^` 原样印出来）
    assert.match(html, /<math><msup><mtext>pass<\/mtext><mi>𝑘<\/mi><\/msup><\/math>/)
    // 行内代码里的编号不碰
    assert.match(html, /<code>表 1<\/code>/)
  } finally {
    await disposeTypstCompiler()
  }
})

test('序号不连续或 Mermaid 形状认不出时，原样不动', () => {
  const gapped = [
    '*表 1　一*',
    '',
    table('A'),
    '',
    '*表 3　三*',
    '',
    table('B'),
  ].join('\n')
  assert.equal(upgradeNativeContent(gapped), gapped)

  const unknown = [
    '*图 1　流程*',
    '',
    '```mermaid',
    'graph LR',
    '    A --> B',
    '```',
  ].join('\n')
  assert.equal(upgradeNativeContent(unknown), unknown)
})

test('手写的 figure 也用中文题注，交叉引用跟着本地化', async () => {
  const source = [
    '= 标题',
    '',
    '见表 #ref(<tab>)。',
    '',
    '#figure(table(columns: 2, table.header([引脚], [信号]), [GPIO4], [SDA]), caption: [引脚映射表]) <tab>',
  ].join('\n')
  try {
    const { html } = await compileTypst(source)
    assert.match(html, /<figcaption><strong>表\u00a01<\/strong>\u3000引脚映射表<\/figcaption>/)
    assert.match(html, /<a href="#tab">表\u00a01<\/a>/)
  } finally {
    await disposeTypstCompiler()
  }
})

test('编译错误报的是作者源码里的行列，不是加了前缀之后的', async () => {
  const source = ['= 标题', '', '正文。', '', '错在这行 #unknown-func()。'].join('\n')
  try {
    await assert.rejects(compileTypst(source), (error: Error) => {
      assert.match(error.message, /main\.typ:5:7 unknown variable: unknown-func/)
      return true
    })
  } finally {
    await disposeTypstCompiler()
  }
})
