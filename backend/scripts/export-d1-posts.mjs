#!/usr/bin/env node
/**
 * 构建期导出 —— 把后台已发布的文档导成 markdown。
 * ---------------------------------------------------------
 * 后台写 D1，站点是静态的：这一段是两者之间唯一的桥。
 * 导出的文件落在 frontend/content/generated/<locale>/<slug>.typ，
 * 内容集合照常收 —— 于是 sitemap / RSS / 搜索索引 / SEO 校验一行都不用改。
 *
 * 凭证走环境变量：本地读仓库根的 config.env，CI 用 secret 注入
 *   CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID / D1_DATABASE_ID
 * 进程里已有的环境变量优先于 config.env（loadEnvFile 不覆盖已有值）。
 *
 * 拿不到 token 时**退回 wrangler 的登录态**（`wrangler d1 execute --remote`）——
 * 本机 `wrangler login` 过就能拉，不需要额外配 token。
 *
 * 缺凭证时：默认只警告跳过（本地与检查流水线都没凭证）；
 * 但**部署构建必须导出成功** —— Workers Builds 里（`WORKERS_CI=1`）或显式
 * `D1_EXPORT_REQUIRED=1` 时，拉不到 D1 直接失败，拦住「文章集体消失」的上线。
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { summarizeAll } from './ai-summary.mjs'
import { fileNameFor, renderTypstFile, typstSourceFor } from '../lib/admin/post-export.ts'
import { createQuery, readD1Config, sqlText } from './d1-query.mjs'
import { compileTypst, disposeTypstCompiler } from '../../frontend/lib/typst/compile.ts'
import siteConfig from '../../config/site.json' with { type: 'json' }
import { obfuscateContact } from './obfuscate-contact.mjs'

/** 仓库根 —— 脚本在 backend/scripts/ 下，根要往上两级 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const OUT_DIR = join(ROOT, 'frontend/content/generated')
const HANDWRITTEN_DIR = join(ROOT, 'frontend/content/blog')
const WRANGLER_CONFIG = join(ROOT, 'cloudflare/wrangler.jsonc')
const MANIFEST = join(OUT_DIR, '.manifest.json')
/** 后台改过的文案（语言包覆盖）—— 写进 frontend/i18n/overrides.ts */
const OVERRIDES = join(ROOT, 'frontend/i18n/overrides.ts')
/** 项目数据文件 —— 前台是纯静态的，关于页那张卡从这里读（构建期就写好，运行时不查 D1） */
const PROJECTS_FILE = join(ROOT, 'frontend/data/projects.ts')
/** AI 要点 + 理由 —— 折叠阅读的「要点」档读这份（构建期生成，运行时不调 AI） */
const SUMMARIES_FILE = join(ROOT, 'frontend/data/article-summaries.ts')
/** 友链 —— 关于页那张卡片（内容在 D1，构建期导出成静态数据） */
const LINKS_FILE = join(ROOT, 'frontend/data/links.ts')
const CONTACT_FILE = join(ROOT, 'frontend/data/contact-email.ts')

/**
 * 生成的数据目录不在 git 里（projects.ts / links.ts / article-summaries.ts 都 gitignored）——
 * 干净克隆、CI、构建机上压根没有这个目录。写之前自己建。
 */
mkdirSync(join(ROOT, 'frontend/data'), { recursive: true })

/** 环境在 config.env（从 config.env.example 复制，不入库）—— 没有就只用进程里的变量 */
try {
  process.loadEnvFile(join(ROOT, 'config.env'))
} catch {
  // 没有 config.env —— 走进程里的环境变量
}

/**
 * 本地演练：--local 走 wrangler 的本地 D1（Miniflare 状态），不需要任何凭证。
 * 没有 Cloudflare 账号也能把「后台发布 → 导出 → 站点出现」整条链跑一遍。
 */
const useLocal = process.argv.includes('--local')
/** --ensure：只保证生成物存在（缺了就写空壳），不查库 —— 给 dev / test / check 用 */
const ensureOnly = process.argv.includes('--ensure')
const protectContact = process.argv.includes('--protect-contact')

const token = process.env.CLOUDFLARE_API_TOKEN
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID

/**
 * 这次构建能不能「跳过导出」？
 * 本地与 GitHub Actions 的检查流水线（ci.yml）没有 D1 凭证，跳过是正常的；
 * 部署构建（Workers Builds 注入了 WORKERS_CI=1，或显式 D1_EXPORT_REQUIRED=1）
 * 跳过就等于静默上线一个空站 —— 必须失败。
 */
const exportRequired =
  process.env.D1_EXPORT_REQUIRED === '1' || process.env.WORKERS_CI === '1'

/** database_id：环境变量优先，没有就从 wrangler.jsonc 里挖（那边是唯一事实来源） */
function resolveDatabaseId() {
  if (process.env.D1_DATABASE_ID) return process.env.D1_DATABASE_ID
  return readD1Config(WRANGLER_CONFIG).id
}

const databaseId = resolveDatabaseId()

if (!useLocal && (!token || !accountId || !databaseId)) {
  // 没有 token 就走 wrangler 的登录态（见 d1-query.mjs）——
  // 本机登录过 wrangler 就能拉，Cloudflare Workers Builds 里 wrangler 也有构建 token。
  // ⚠️ 这里不要因为缺 token 就提前 exit —— 登录态那条路还在，真假凭证
  //    交给下面真正的查询去判断（失败且必须导出时才拦）。
  console.warn(
    '[export] 没走 REST 凭证（CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID / D1_DATABASE_ID 不全）' +
      ' —— 改走 wrangler 的登录态',
  )
}

/** 查库 —— 远端走 token 或 wrangler 登录态，本地走 wrangler --local */
const query = createQuery({
  root: ROOT,
  wranglerConfig: WRANGLER_CONFIG,
  useLocal,
  token,
  accountId,
  databaseId,
})

const COLUMNS =
  'slug, locale, title, description, body, pub_date, updated_date, category, tags, ' +
  'series_id, series_title, series_order, license, created_at, updated_at'

if (ensureOnly) {
  // 只补空壳：新克隆的仓库没有这几个文件，check / test 会找不到模块
  if (!existsSync(OVERRIDES)) writeOverrides({})
  if (!existsSync(PROJECTS_FILE)) writeProjects([])
  if (!existsSync(SUMMARIES_FILE)) writeSummariesFile({})
  if (!existsSync(LINKS_FILE)) writeLinksFile([])
  if (!existsSync(CONTACT_FILE)) writeContactFile({ links: {}, decoder: null })
  process.exit(0)
}

let rows = []
try {
  const published = " FROM documents WHERE status = 'published' ORDER BY pub_date DESC"
  try {
    rows = await query("SELECT " + COLUMNS + ", body_typst, format" + published)
  } catch (error) {
    if (!/no such column:\s*(body_typst|format)\b/i.test(error.message)) throw error
    rows = await query("SELECT " + COLUMNS + published)
  }
} catch (error) {
  // 既没 token、wrangler 也没登录（检查流水线就是这样）—— 别崩，按「没有后台文章」处理
  const message = '拉不到 D1：' + error.message
  if (exportRequired) {
    console.error('[export] ' + message + ' —— 部署构建必须有内容，拦住这次上线')
    process.exit(1)
  }
  console.warn('[export] ' + message + ' —— 跳过导出，站点里没有后台发布的文章')
  writeOverrides({})
  writeProjects([])
  if (!existsSync(LINKS_FILE)) writeLinksFile([])
  if (protectContact) {
    writeContactFile({ links: {}, decoder: null })
    if (process.env.SITE_URL) throw new Error('[contact] D1 settings are required for the deployment build')
  }
  process.exit(0)
}

/**
 * 完整性闸门 —— 上次导出有文章、这次一篇都没有，多半是库 id 填错了。
 *
 * 但「作者把最后一篇撤回了」也是一篇都没有：这时库里还有稿子（只是没发布），
 * 属于正常下线，不该拦住构建。库里一篇都没有才可疑。
 *
 * 真要清空就设 D1_EXPORT_ALLOW_EMPTY=1。
 */
let previousCount = 0
try {
  previousCount = JSON.parse(readFileSync(MANIFEST, 'utf8')).count ?? 0
} catch {
  previousCount = 0
}
if (rows.length === 0 && previousCount > 0 && process.env.D1_EXPORT_ALLOW_EMPTY !== '1') {
  const total = await query('SELECT COUNT(*) AS n FROM documents')
  const drafts = Number(total[0]?.n ?? 0)
  if (drafts === 0) {
    console.error(
      '[export] 上次导出 ' +
        previousCount +
        ' 篇，这次一篇都没有 —— 多数是 database_id 填错了。确认要清空就设 D1_EXPORT_ALLOW_EMPTY=1',
    )
    process.exit(1)
  }
  console.warn('[export] 库里还有 ' + drafts + ' 篇稿子，但一篇都没发布 —— 按「已撤回」处理')
}

/** 清掉上次的导出物 —— 撤回 / 删除的文档自然下线（.gitkeep 与清单留着） */
function cleanOutput() {
  if (!existsSync(OUT_DIR)) return
  for (const entry of readdirSync(OUT_DIR, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      rmSync(join(OUT_DIR, entry.name), { recursive: true, force: true })
    } else if (
      entry.name.endsWith('.md') ||
      entry.name.endsWith('.mdx') ||
      entry.name.endsWith('.typ')
    ) {
      rmSync(join(OUT_DIR, entry.name), { force: true })
    }
  }
}

/** 手写目录里已有的文章 id —— 同名以手写为准，不覆盖作者写的东西 */
function handwrittenIds() {
  const ids = new Set()
  if (!existsSync(HANDWRITTEN_DIR)) return ids
  for (const locale of readdirSync(HANDWRITTEN_DIR, { withFileTypes: true })) {
    if (!locale.isDirectory()) continue
    for (const file of readdirSync(join(HANDWRITTEN_DIR, locale.name), { withFileTypes: true })) {
      if (!file.isFile()) continue
      if (!file.name.endsWith('.md') && !file.name.endsWith('.mdx') && !file.name.endsWith('.typ')) {
        continue
      }
      ids.add(locale.name + '/' + file.name.replace(/\.(mdx?|typ)$/, ''))
    }
  }
  return ids
}

cleanOutput()
const handwritten = handwrittenIds()
const written = []
const skipped = []
/** 清单用的条目快照（slug + updated_at） */
const entries = []

for (const row of rows) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.slug)) {
    skipped.push(row.slug + '（slug 不合法）')
    continue
  }
  if (!/^(zh|en)$/.test(row.locale)) {
    skipped.push(row.slug + '（语言不认识）')
    continue
  }
  const dir = join(OUT_DIR, row.locale)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, fileNameFor(row)), renderTypstFile(row), 'utf8')
  if (row.body && row.license !== 'all-rights') {
    writeFileSync(join(dir, row.slug + '.md'), row.body, 'utf8')
  }
  written.push(row.locale + '/' + row.slug)
  entries.push({ slug: row.slug, locale: row.locale, updated_at: row.updated_at })
}

// 同名冲突：手写的优先（生成目录与手写目录本来就分开，这里只是提醒）
for (const item of written) {
  if (handwritten.has(item)) skipped.push(item + '（仓库里已有同名文章，以手写为准）')
}

/* ---- 生成物 ---- */

/**
 * 后台改过的默认文字 —— 覆盖值（与默认值一样的条目不落库）。
 * 任何路径都会写（哪怕这次没导到数据）：新克隆的仓库没有这两个文件，
 * check / test 会找不到模块。
 */
function writeOverrides(entries) {
  const publicEntries = Object.fromEntries(Object.entries(entries).filter(([key]) => key !== 'site.email'))
  writeFileSync(
    OVERRIDES,
    `/**
 * 后台改过的文案 —— **生成的，别手改**。
 *
 * 由 backend/scripts/export-d1-posts.mjs 在构建前写入（内容 = D1 的 settings 表）。
 * 空表 = 全站用语言包里的默认值。
 */
export const overrides: Record<string, { zh?: string; en?: string }> = ${JSON.stringify(publicEntries, null, 2)}
`,
    'utf8',
  )
}

function writeContactFile({ links, decoder }) {
  writeFileSync(
    CONTACT_FILE,
    `export const contactLinks: Record<string, { href: string; text: string } | undefined> = ${JSON.stringify(links)}\n` +
      `export const contactDecoder: string | null = ${JSON.stringify(decoder)}\n`,
    'utf8',
  )
}

/** 项目数据 —— 前台纯静态，关于页那张卡在构建期就渲染好 */
function writeProjects(rows) {
  writeFileSync(
    PROJECTS_FILE,
    `/**
 * 项目数据 —— **生成的，别手改**。
 *
 * 由 backend/scripts/export-d1-posts.mjs 在构建前写入（内容 = D1 的 projects 表）。
 *
 * 为什么要生成而不是运行时查：前台是纯静态的 —— 页面在构建期就渲染好了，
 * 运行时不碰 D1（后台改完项目，要等下一次构建才出现在页面上）。
 */
export interface Project {
  id: string
  name: string
  description: string
  url: string
}

export const projects: Project[] = ${JSON.stringify(
      rows.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        url: row.url,
      })),
      null,
      2,
    )}
`,
    'utf8',
  )
}

/* ---- 后台改过的默认文字 ---- */

/**
 * 语言包的覆盖值 —— 与默认值相同的条目不落库，
 * 所以这里写出来的就是「真正被改过的那几条」。
 */
let settingRows = []
try {
  settingRows = await query('SELECT key, value FROM settings')
} catch {
  if (protectContact && (exportRequired || process.env.SITE_URL)) {
    throw new Error('[contact] Could not read D1 settings')
  }
  // settings 表还没有（迁移没跑）—— 不该因此拦住整次导出
  console.warn('[export] settings 表不存在，跳过文案覆盖（跑一次 d1 migrations apply）')
}
const overrides = {}
for (const row of settingRows) {
  let parsed
  try {
    parsed = JSON.parse(row.value)
  } catch {
    continue
  }
  if (!parsed || typeof parsed !== 'object') continue
  overrides[row.key] = {
    zh: typeof parsed.zh === 'string' ? parsed.zh : '',
    en: typeof parsed.en === 'string' ? parsed.en : '',
  }
}
writeOverrides(overrides)

if (protectContact) {
  writeContactFile({ links: {}, decoder: null })
  const settings = overrides['site.email'] ?? siteConfig['site.email']
  const addresses = Object.fromEntries(
    ['zh', 'en'].map((locale) => [locale, (settings[locale] || settings.zh || '').trim()])
      .filter(([, address]) => address),
  )
  const { EMAIL_OBFUSCATION_ORIGIN: origin, EMAIL_OBFUSCATION_BUCKET: bucket, EMAIL_OBFUSCATION_KEY: key } = process.env
  if (Object.keys(addresses).length && (origin || bucket || key || exportRequired || process.env.SITE_URL)) {
    if (!origin || !bucket || !key || !token || !accountId) {
      throw new Error('[contact] Configure the protected Cloudflare R2 origin and build credentials')
    }
    writeContactFile(await obfuscateContact(addresses, { accountId, token, bucket, origin, key }))
  }
}

/* ---- 项目与友链：先拉数据，本地再同步进本地 D1 ---- */

/**
 * 项目 —— 拉得到就写，拉不到就**保留原来的文件**：
 * 表还没建的时候别把站上的项目清空。
 */
let projectRows = null
try {
  projectRows = await query(
    'SELECT id, name, description, url, sort_order, created_at FROM projects ' +
      'ORDER BY sort_order ASC, created_at ASC',
  )
} catch (error) {
  console.warn('[export] 项目拉不到（表还没建？）—— 保留原来的：' + error.message)
}

/**
 * 友链 —— 拉得到就写，拉不到就**保留原来的文件**：
 * 表还没建的时候别把站上的友链清空。
 */
let linkRows = null
try {
  linkRows = await query(
    'SELECT id, name, url, avatar, description, sort_order, created_at FROM friend_links ' +
      'ORDER BY sort_order ASC, created_at ASC',
  )
} catch (error) {
  console.warn('[export] 友链拉不到（表还没建？）—— 保留原来的：' + error.message)
}

/** 在本地 D1 上跑一条命令 —— 项目与友链共用 */
function runLocalD1(commands) {
  execFileSync(
    join(ROOT, 'node_modules/.bin/wrangler'),
    [
      'd1',
      'execute',
      readD1Config(WRANGLER_CONFIG).name || 'meovo-content',
      '--local',
      '--config',
      WRANGLER_CONFIG,
      '--command',
      commands.join('; '),
    ],
    { encoding: 'utf8', cwd: ROOT },
  )
}

/**
 * 把远端的项目同步进**本地 D1**。
 * 本地开发时后台页面读的是本地库，不同步就看不到线上那份。
 */
function syncProjects(rows) {
  const now = new Date().toISOString()
  const values = rows.map((row) =>
    '(' +
    [row.id, row.name, row.description, row.url, row.sort_order, row.created_at ?? now]
      .map(sqlText)
      .join(', ') +
    ')',
  )

  const commands = []
  if (rows.length > 0) {
    // 本地多余的（远端已删的）先清掉
    commands.push('DELETE FROM projects WHERE id NOT IN (' + rows.map((row) => sqlText(row.id)).join(', ') + ')')
    commands.push('INSERT OR REPLACE INTO projects (id, name, description, url, sort_order, created_at) VALUES ' + values.join(', '))
  } else {
    commands.push('DELETE FROM projects')
  }

  try {
    runLocalD1(commands)
    console.log('[export] 项目已同步进本地 D1：' + rows.length + ' 条')
  } catch (error) {
    // 本地库还没建表之类 —— 不该因此拦住整次导出
    console.warn('[export] 项目同步失败（不影响文章导出）：' + error.message)
  }
}

/**
 * 把远端的友链同步进**本地 D1** —— 与项目同理：
 * 本地开发时后台页面读的是本地库，不同步就看不到线上那份。
 */
function syncFriendLinks(rows) {
  const now = new Date().toISOString()
  const values = rows.map((row) =>
    '(' +
    [row.id, row.name, row.url, row.avatar, row.description, row.sort_order, row.created_at ?? now]
      .map(sqlText)
      .join(', ') +
    ')',
  )

  const commands = []
  if (rows.length > 0) {
    commands.push(
      'DELETE FROM friend_links WHERE id NOT IN (' +
        rows.map((row) => sqlText(row.id)).join(', ') +
        ')',
    )
    commands.push(
      'INSERT OR REPLACE INTO friend_links (id, name, url, avatar, description, sort_order, created_at) VALUES ' +
        values.join(', '),
    )
  } else {
    commands.push('DELETE FROM friend_links')
  }

  try {
    runLocalD1(commands)
    console.log('[export] 友链已同步进本地 D1：' + rows.length + ' 条')
  } catch (error) {
    console.warn('[export] 友链同步失败（不影响文章导出）：' + error.message)
  }
}

/**
 * CI / 部署构建里没有「本地库」可言 —— 那一步只为本地 dev 准备数据。
 * 构建机上既没人读那个库，库也还没建表（跑起来只会报 no such table）—— 直接跳过。
 */
const isBuildEnv =
  process.env.WORKERS_CI === '1' || /^(1|true)$/i.test(process.env.CI ?? '')

// 远端导出时顺手把项目与友链同步进本地库 —— 本地开发才能看到后台的改动
if (!useLocal && !isBuildEnv) {
  if (projectRows) syncProjects(projectRows)
  if (linkRows) syncFriendLinks(linkRows)
}

/**
 * 清单 —— 除了统计，还记三份**本地快照**：
 * 文章（slug + updated_at）、文案（settings）、项目。
 * 提交前的守卫（backend/scripts/check-remote-updates.mjs）拿它跟线上比对，
 * 看「本地这份是不是落后了」。
 */
const manifest = {
  count: written.length,
  slugs: written,
  skipped,
  entries: entries.map((row) => ({
    slug: row.locale + '/' + row.slug,
    updated_at: row.updated_at ?? '',
  })),
  settings: overrides,
  projects: (projectRows ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    url: row.url,
  })),
}

writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2), 'utf8')

/**
 * 项目数据 —— 写成源码（跟 overrides.ts 一个道理）：
 * 静态页在构建期 import 它，运行时**完全不碰 D1**。
 */
if (projectRows) writeProjects(projectRows)
else if (!existsSync(PROJECTS_FILE)) writeProjects([])

if (linkRows) writeLinksFile(linkRows)
else if (!existsSync(LINKS_FILE)) writeLinksFile([])

/**
 * 友链 —— 写成源码（跟 projects 一个道理）。
 * 站上是静态的：关于页那张卡片在构建期就渲染好了，运行时完全不碰 D1。
 */
function writeLinksFile(rows) {
  const links = rows.map((row) => ({
    name: row.name,
    url: row.url,
    description: row.description || undefined,
    avatar: row.avatar || undefined,
  }))
  writeFileSync(
    LINKS_FILE,
    `/**
 * 友链数据 —— **生成的，别手改**。
 *
 * 由 backend/scripts/export-d1-posts.mjs 在构建前写入（内容 = D1 的 friend_links 表）。
 * 空表 = 关于页那张卡片显示「还没有友链」。
 */
export interface FriendLink {
  /** 站点名 */
  name: string
  /** 站点地址 */
  url: string
  /** 一句话介绍 */
  description?: string
  /** 头像地址（留空则用站点 favicon） */
  avatar?: string
  /** 手动标注状态：'ok' | 'down' | 'unknown'（留空 = 运行时探测） */
  status?: 'ok' | 'down' | 'unknown'
}

export const friendLinks: FriendLink[] = ${JSON.stringify(links, null, 2)}
`,
    'utf8',
  )
}

/* ---- AI 摘要：TextFold 用 ---- */

/**
 * 生成 AI 摘要（只在新文章或文章更新时）
 */
async function generateSummaries() {
  if (rows.length === 0) {
    writeSummariesFile({})
    return
  }

  // Typst 文章的段落要从**编译产物**里取（口径与运行时一致）——
  // 这里编一遍，构建期内容集合还会再编一次（各编各的，互不依赖）
  const compiled = new Map()
  try {
    for (const row of rows) {
      const { html } = await compileTypst(typstSourceFor(row), { mainFileName: row.slug + '.typ' })
      compiled.set(row.locale + '/' + row.slug, html)
    }
  } finally {
    await disposeTypstCompiler()
  }

  const summaries = await summarizeAll(
    rows.map((row) => ({
      slug: row.slug,
      locale: row.locale,
      body: row.body,
      updated_at: row.updated_at,
      typstHtml: compiled.get(row.locale + '/' + row.slug),
    })),
    { token, accountId, query },
  )

  // 写成 TS 模块供前端 import
  const obj = Object.fromEntries(summaries)
  writeSummariesFile(obj)
  console.log(`[export] AI 摘要：生成 ${summaries.size} 篇`)
}

function writeSummariesFile(data) {
  writeFileSync(
    SUMMARIES_FILE,
    `/**
 * 文章段落摘要 —— **生成的，别手改**。
 *
 * 由 backend/scripts/export-d1-posts.mjs 在构建前调用 Cloudflare Workers AI
 * （Llama 3.3 70B 模型）生成。折叠阅读的「要点」档读这份数据。
 *
 * 结构：{ "locale/slug": { 段落键: { takeaway, reason }, ... } }
 * 段落键由 frontend/lib/text-fold-key.ts 的 foldKey 算出来 ——
 * 键对不上就是那段没有要点（回退规则折叠），不会张冠李戴。
 */
export const articleSummaries: Record<string, Record<string, { takeaway: string; reason: string }>> = ${JSON.stringify(data, null, 2)}
`,
    'utf8',
  )
}

await generateSummaries()

console.log(
  '[export] 导出 ' + written.length + ' 篇' + (skipped.length > 0 ? '，跳过 ' + skipped.length + ' 篇' : ''),
)
for (const item of skipped) console.warn('[export] 跳过：' + item)
