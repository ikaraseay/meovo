#!/usr/bin/env node
/**
 * 把后台文章从 markdown 换到 Typst —— 一次性迁移。
 * ---------------------------------------------------------
 * 换格式不丢稿：markdown 原文留在 body 里，Typst 源码写进 body_typst，
 * format 记下这篇现在算哪一份。迁移完老稿还在库里，随时能翻回去。
 *
 *   node backend/scripts/convert-docs-to-typst.mjs            # 真改
 *   node backend/scripts/convert-docs-to-typst.mjs --dry-run  # 只看会改什么
 *   node backend/scripts/convert-docs-to-typst.mjs --force     # 已经转过也重转
 *   node backend/scripts/convert-docs-to-typst.mjs --references # 就地转换编号引文与小注
 *   node backend/scripts/convert-docs-to-typst.mjs --native-content # 就地转换编号图表、Mermaid 图与数学记号
 *
 * 凭证与环境变量跟导出脚本一样：config.env 或进程里的
 * CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID。
 */

import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { markdownToTypst } from '../../frontend/lib/typst/from-markdown.ts'
import { compileTypst, disposeTypstCompiler } from '../../frontend/lib/typst/compile.ts'
import { upgradeNativeContent } from '../../frontend/lib/typst/native-content.ts'
import { linkNumberedReferences, moveAsideNotesToFootnotes } from '../../frontend/lib/typst/references.ts'
import { createQuery, readD1Config, sqlText } from './d1-query.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const WRANGLER_CONFIG = join(ROOT, 'cloudflare/wrangler.jsonc')
const dryRun = process.argv.includes('--dry-run')
/** 已经转过的也重转（转换规则改了之后用） */
const force = process.argv.includes('--force')
const referencesOnly = process.argv.includes('--references')
const nativeContentOnly = process.argv.includes('--native-content')
const inPlace = referencesOnly || nativeContentOnly
if (force && inPlace || referencesOnly && nativeContentOnly) {
  throw new Error('--force、--references 和 --native-content 只能选择一种')
}

try {
  process.loadEnvFile(join(ROOT, 'config.env'))
} catch {
  // 没有 config.env —— 走进程里的环境变量
}

const token = process.env.CLOUDFLARE_API_TOKEN
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
const databaseId = process.env.D1_DATABASE_ID || readD1Config(WRANGLER_CONFIG).id

if (!token || !accountId || !databaseId) {
  console.error('缺凭证（CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID / D1_DATABASE_ID）')
  process.exit(1)
}

const query = createQuery({
  root: ROOT,
  wranglerConfig: WRANGLER_CONFIG,
  token,
  accountId,
  databaseId,
})

const rows = await query(
  'SELECT id, slug, locale, body, body_typst, format, updated_at FROM documents ORDER BY locale, slug',
)

const updates = []
try {
  for (const row of rows) {
    if (inPlace ? row.format !== 'typst' : !force && row.format === 'typst') continue
    let typst = row.body_typst ?? ''
    if (referencesOnly) typst = moveAsideNotesToFootnotes(linkNumberedReferences(typst))
    else if (nativeContentOnly) typst = upgradeNativeContent(typst)
    else typst = markdownToTypst(row.body ?? '')
    if (!typst.trim() || (row.format === 'typst' && typst === row.body_typst)) continue
    await compileTypst(typst, { mainFileName: `${row.locale}/${row.slug}.typ` })
    updates.push({ row, typst })
  }
} finally {
  await disposeTypstCompiler()
}

for (const { row, typst } of updates) {
  if (!dryRun) {
    const updated = await query(
      `UPDATE documents SET body_typst = ${sqlText(typst)}, format = 'typst', ` +
        `updated_at = ${sqlText(new Date().toISOString())} WHERE id = ${sqlText(row.id)} ` +
        `AND updated_at = ${sqlText(row.updated_at)} RETURNING id`,
    )
    if (updated.length !== 1) throw new Error(`文档有并发更新：${row.locale}/${row.slug}`)
  }
  console.log(
    `${dryRun ? '将改' : '已改'} ${row.locale}/${row.slug}：${typst.length} 字符`,
  )
}

console.log(`\n共 ${rows.length} 个版本，${dryRun ? '将更新' : '已更新'} ${updates.length} 个`)
