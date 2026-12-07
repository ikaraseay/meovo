const REFERENCE_HEADING = /^=+ (?:参考文献|References|Bibliography)[ \t]*$/im
const REFERENCE_ENTRY = /^\\\[(\d+)\\\] (?=\S)/
const REFERENCE_PREFIX = 'meovo-bib-'

export function linkNumberedReferences(source: string): string {
  const heading = REFERENCE_HEADING.exec(source)
  if (!heading) return source

  const end = heading.index + heading[0].length
  const entries = source.slice(end).split(/\n{2,}/).map((part) => part.trim()).filter(Boolean)
  const numbers = entries.map((entry) => REFERENCE_ENTRY.exec(entry)?.[1])
  if (!numbers.length || numbers.some((number, index) => number !== String(index + 1))) return source

  const citations = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|"(?:[^"\\]|\\.)*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*|\\\[(\d+)\\\]|\\./g
  const body = source.slice(0, heading.index).replace(citations, (match, _raw, number?: string) =>
    number && numbers.includes(number) ? `#link(<${REFERENCE_PREFIX}${number}>)[${match}]` : match,
  )
  if (body === source.slice(0, heading.index)) return source

  const references = entries.map((entry, index) =>
    `#par[${entry}] <${REFERENCE_PREFIX}${index + 1}>`,
  )
  return `${body}${heading[0]}\n\n${references.join('\n\n')}\n`
}

export function moveAsideNotesToFootnotes(source: string): string {
  const blocks = source.split(/(\n{2,})/)
  let fence: string | undefined
  for (let index = 2; index < blocks.length; index += 2) {
    const previous = blocks[index - 2]
    for (const line of previous.split('\n')) {
      const marker = /^(`{3,})(?!`)/.exec(line)?.[1]
      if (marker === fence && marker) fence = undefined
      else if (!fence && marker) fence = marker
    }
    if (fence) continue
    const note = /^#quote\(block: true\)\[(\*小注[：:]\* .+)\]$/.exec(blocks[index])
    if (!note || !previous || /^(?:[=#>+\-]|```)/.test(previous)) continue
    blocks[index - 2] = `${previous}#footnote[${note[1]}]`
    blocks[index - 1] = ''
    blocks[index] = ''
  }
  return blocks.join('')
}
