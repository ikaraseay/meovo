/**
 * .typ 文件的 frontmatter —— 解析与拼装（纯函数）。
 * ---------------------------------------------------------
 * Typst 源文件开头可以放一段 YAML 风格的元信息，字段与 markdown 文章一样
 * （title / description / pubDate / category / tags / license / series）。
 * 内容集合的 schema 是唯一事实来源（frontend/content.config.ts），
 * 这里只负责把文本变成对象，校验交给 Astro。
 *
 * 只认站点自己那几个字段，不做通用 YAML：锚点、多行、折叠那些坑不值得背。
 */

export interface TypstFrontmatter {
  /** 解析出来的字段（还没过 schema） */
  fields: Record<string, unknown>
  /** 正文（frontmatter 之后的那部分 .typ 源码） */
  body: string
}

/** 去掉引号 */
function unquote(value: string): string {
  const trimmed = value.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return trimmed.slice(1, -1)
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'")
  }
  return trimmed
}

/** '[a, b]' → ['a', 'b']；不是数组就当字符串 */
function parseArray(raw: string): string[] {
  try {
    const values: unknown = JSON.parse(raw)
    if (Array.isArray(values)) return values.map(String)
  } catch {}
  return raw
    .slice(1, -1)
    .split(',')
    .map((item) => unquote(item))
    .filter((item) => item !== '')
}

/** 值的类型：数字、布尔、数组、字符串 */
function parseValue(raw: string): unknown {
  const value = raw.trim()
  if (value.startsWith('[') && value.endsWith(']')) return parseArray(value)
  if (value === 'true') return true
  if (value === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value)
  return unquote(value)
}

/**
 * 解析 .typ 文件：frontmatter 字段 + 正文。
 * @param text - 文件全文
 */
export function parseTypstFrontmatter(text: string): TypstFrontmatter {
  const normalized = text.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')

  if (lines[0]?.trim() !== '---') {
    return { fields: {}, body: normalized.trim() }
  }

  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
  if (end === -1) {
    return { fields: {}, body: normalized.trim() }
  }

  const fields: Record<string, unknown> = {}
  let currentKey: string | null = null
  let currentNested: Record<string, unknown> | null = null

  const closeNested = () => {
    if (currentKey && currentNested && Object.keys(currentNested).length > 0) {
      fields[currentKey] = currentNested
    }
    currentNested = null
  }

  for (const line of lines.slice(1, end)) {
    if (!line.trim()) continue

    // 缩进行属于上一个键（series 这种嵌套块）
    if (/^\s/.test(line)) {
      if (currentKey && currentNested) {
        const match = line.trim().match(/^([\w-]+):\s*(.*)$/)
        if (match) currentNested[match[1]] = parseValue(match[2])
      }
      continue
    }

    // 新键开始 —— 上一段嵌套块收尾
    closeNested()

    const match = line.match(/^([\w-]+):\s*(.*)$/)
    if (!match) continue
    const [, key, rawValue] = match

    if (rawValue.trim() === '') {
      currentKey = key
      currentNested = {}
      continue
    }

    fields[key] = parseValue(rawValue)
    currentKey = key
  }

  closeNested()

  return { fields, body: lines.slice(end + 1).join('\n').trim() }
}
