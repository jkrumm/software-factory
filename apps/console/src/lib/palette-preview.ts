import type { FindHit } from '@software-factory/contract'
import { queryWords } from './highlight.ts'

/** What the preview says about the highlighted row beyond the row itself. */
export interface PreviewFacts {
  /** the document to read the lines around the word from */
  artifact?: string | undefined
  /** the Issue's number, to read what was filed */
  issue?: string | undefined
  title?: string | undefined
  product?: string | undefined
  plan?: string | undefined
  /** ISO time of its last change */
  at?: string | undefined
  /** the text shown while the document is not read, and for a row without one */
  words?: string | undefined
  /** his comment, shown above the lines of its document */
  comment?: string | undefined
}

export interface PreviewData {
  /** what the server found for the words */
  hits: readonly FindHit[]
  /** product id to the name he gave it */
  names: ReadonlyMap<string, string>
}

/** The row id of a found thing. */
export const findRowId = (hit: Pick<FindHit, 'kind' | 'ref'>): string => `find-${hit.kind}-${hit.ref}`

function foundFacts(hit: FindHit, data: PreviewData): PreviewFacts {
  const common = {
    title: hit.title,
    product: hit.product === null ? undefined : (data.names.get(hit.product) ?? hit.product),
    at: hit.at ?? undefined,
    words: hit.passage === '' ? undefined : hit.passage,
  }
  if (hit.kind === 'document')
    return { ...common, artifact: hit.ref, ...(hit.where === 'comment' ? { comment: hit.passage } : {}) }
  if (hit.kind === 'change') return { ...common, issue: hit.ref }
  return { ...common, words: common.words ?? (hit.kind === 'chat' ? undefined : hit.state) }
}

/** The facts for a row of the palette, by the id it was listed with; what the row does not say is read by the pane. */
export function previewFacts(rowId: string, data: PreviewData): PreviewFacts {
  const hit = data.hits.find((one) => findRowId(one) === rowId)
  if (hit) return foundFacts(hit, data)
  if (/^\d+$/.test(rowId)) return { issue: rowId }
  if (rowId.startsWith('issue-')) return { issue: rowId.slice('issue-'.length) }
  if (rowId.startsWith('artifact-')) return { artifact: rowId.slice('artifact-'.length) }
  return {}
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** The document as plain paragraphs: markup, scripts and table rules left out. */
function paragraphs(content: string, format: string): string[] {
  const text =
    format === 'html'
      ? content
          .replace(/<(script|style|head|svg)\b[\s\S]*?<\/\1>/gi, ' ')
          .replace(/<\/?(p|div|h[1-6]|li|tr|table|ul|ol|section|article|pre|blockquote|br)\b[^>]*>/gi, '\n\n')
          .replace(/<[^>]+>/g, '')
          .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (entity, name: string) => {
            if (!name.startsWith('#')) return ENTITIES[name.toLowerCase()] ?? entity
            const code = Number(name.startsWith('#x') ? `0${name.slice(1)}` : name.slice(1))
            return code <= 0x10ffff ? String.fromCodePoint(code) : entity
          })
      : content
          .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
          .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
          .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '\n\n')
          .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, '')
          .replace(/[*`]+|\|/g, ' ')
  return text
    .split(/\n\s*\n/)
    .map((block) => block.replace(/\s+/g, ' ').trim())
    .filter((block) => block !== '')
}

/** How long one paragraph of the preview may be. */
const PARAGRAPH = 320

/** `block` cut to `PARAGRAPH` letters with the word inside. */
function cutAround(block: string, at: number): string {
  if (block.length <= PARAGRAPH) return block
  const from = Math.max(0, Math.min(at - PARAGRAPH / 3, block.length - PARAGRAPH))
  const piece = block.slice(from, from + PARAGRAPH).trim()
  return `${from > 0 ? '…' : ''}${piece}${from + PARAGRAPH < block.length ? '…' : ''}`
}

/** The paragraph that holds the first of the words, with one before and two after it; the opening ones when none does. */
export function linesAround(content: string, format: string, query: string): string[] {
  const blocks = paragraphs(content, format)
  const words = queryWords(query)
  const at = blocks.findIndex((block) => words.some((word) => block.toLowerCase().includes(word)))
  const first = Math.max(0, at - 1)
  return blocks.slice(first, first + 4).map((block) => {
    const found = words.map((word) => block.toLowerCase().indexOf(word)).filter((index) => index !== -1)
    return cutAround(block, found.length === 0 ? 0 : Math.min(...found))
  })
}
