/**
 * Typst 文章集合的 loader —— 把 .typ 文件编译成内容集合的条目。
 * ---------------------------------------------------------
 * 内容集合要的不是一个「能渲染的 .md」，而是**已经编译好的 HTML**：
 * 条目里带上 rendered.html 与 headings，页面那边 render(post) 就能直接用，
 * 目录卡、关系图谱、折叠阅读读到的也跟 markdown 文章同一种形状。
 *
 * 约定：
 *   · id = 相对 base 的路径去掉 .typ（形如 zh/hello-world）—— 与 markdown 集合一致
 *   · 文件开头一段 YAML 风格 frontmatter，字段与 markdown 文章相同
 *   · 编译失败直接抛错 —— 文章编译不过就不该上线
 */

import { readFile, readdir } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Loader } from 'astro/loaders'
import { compileTypst, disposeTypstCompiler } from './compile.ts'
import { parseTypstFrontmatter } from './frontmatter.ts'

/** Typst 文件的扩展名（用正则而不是字符串：引号开头的点会被契约测试当成 class 选择器） */
const TYP_FILE = /\.typ$/
const LEGACY_EXTENSION = 'md'

/** 递归列出目录下的 .typ 文件 */
async function collectTypstFiles(base: string): Promise<string[]> {
  const found: string[] = []
  async function walk(dir: string): Promise<void> {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
        continue
      }
      if (entry.isFile() && TYP_FILE.test(entry.name)) {
        found.push(full)
      }
    }
  }
  await walk(base)
  return found.sort()
}

export interface TypstLoaderOptions {
  /** 内容目录（相对项目根，跟 astro.config 里的 base 一个写法）—— 前面的优先 */
  bases: string[]
}

/**
 * Typst 集合的 loader。
 * @param options - 内容目录（手写的在前，后台导出的在后）
 */
export function typstLoader(options: TypstLoaderOptions): Loader {
  return {
    name: 'typst-loader',
    async load({ store, logger, parseData, generateDigest, watcher, config }) {
      // config.root 是 URL —— 路径工具只吃字符串
      const root = typeof config.root === 'string' ? config.root : fileURLToPath(config.root)
      const dirs = options.bases.map((base) => resolve(root, base))
      const sync = async () => {
        const seen = new Set<string>()
        try {
          for (const dir of dirs) {
            const files = await collectTypstFiles(dir)

            for (const file of files) {
              const raw = await readFile(file, 'utf8')
              const id = relative(dir, file).replace(TYP_FILE, '').split(sep).join('/')
              if (seen.has(id)) continue
              seen.add(id)
              const legacyMarkdown = dir === dirs.at(-1)
                ? await readFile(file.replace(TYP_FILE, `.${LEGACY_EXTENSION}`), 'utf8').catch((error: NodeJS.ErrnoException) => {
                    if (error.code !== 'ENOENT') throw error
                    return undefined
                  })
                : undefined
              const digest = generateDigest({ raw, file, legacyMarkdown, renderVersion: 9 })
              if (store.get(id)?.digest === digest) continue

              const { fields, body } = parseTypstFrontmatter(raw)
              const data = await parseData({ id, data: fields, filePath: file })
              const { html, headings, warnings } = await compileTypst(body, {
                mainFileName: `${id}.typ`,
              })
              for (const warning of warnings) {
                if (warning.includes('html export is under active development')) continue
                logger.warn(`${file}：${warning}`)
              }

              store.set({
                id,
                data,
                body,
                filePath: relative(root, file).split(sep).join('/'),
                digest,
                rendered: { html, metadata: { headings, frontmatter: { legacyMarkdown } } },
              })
            }
          }
          for (const id of store.keys()) {
            if (!seen.has(id)) store.delete(id)
          }
        } finally {
          await disposeTypstCompiler()
        }
      }

      await sync()
      watcher?.add(dirs)
      let pending = Promise.resolve()
      for (const event of ['add', 'change', 'unlink'] as const) {
        watcher?.on(event, (file) => {
          if (!TYP_FILE.test(file) || !dirs.some((dir) => {
            const path = relative(dir, file)
            return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
          })) return
          pending = pending.then(sync).catch((error) => logger.error(String(error)))
        })
      }
    },
  }
}
