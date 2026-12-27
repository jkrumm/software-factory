import {
  anchorAround,
  headingPath,
  indexText,
  locateQuote,
  normalizeQuote,
  type Heading,
  type Occurrence,
  type PaintAnchor,
  type SelectionRect,
} from './artifact.ts'
import { scrollParentOf } from './toc.ts'

/** The DOM side of marking in the Console's own page (Markdown): selection to quote and path, quotes to highlights. */

const HIGHLIGHT = 'annotation'
const BLOCK = 'p,li,h1,h2,h3,h4,h5,h6,td,th,pre,blockquote,div,section,figcaption,tr,ul,ol,table'

function textNodes(root: Element): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text)
  return nodes
}

function textIndex(root: Element) {
  const nodes = textNodes(root)
  const index = indexText(nodes.map((node) => ({ text: node.data, block: node.parentElement?.closest(BLOCK) ?? root })))
  return { nodes, index }
}

/** The heading path of a node: the headings before it in document order, the way a selection names its place. */
function pathBefore(headings: readonly Element[], node: Node): string {
  const before: Heading[] = []
  for (const heading of headings) {
    const precedes = heading.contains(node) || heading.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING
    if (precedes) before.push({ level: Number(heading.tagName.charAt(1)), text: heading.textContent ?? '' })
  }
  return headingPath(before)
}

function rangesOf(root: Element, anchors: readonly PaintAnchor[]): { id?: string; quote: string; range: Range }[] {
  const { nodes, index } = textIndex(root)
  const headings = [...root.querySelectorAll('h1,h2,h3,h4,h5,h6')]
  const pathAt = (at: number) => {
    const node = nodes[index.at[at]?.[0] ?? -1]
    return node ? pathBefore(headings, node) : ''
  }
  return anchors.flatMap((anchor) => {
    const span = locateQuote(index, anchor.quote, anchor, pathAt)
    const from = span && nodes[span.start[0]]
    const to = span && nodes[span.end[0]]
    if (!span || !from || !to) return []
    const range = document.createRange()
    range.setStart(from, span.start[1])
    range.setEnd(to, span.end[1])
    return [{ ...(anchor.id === undefined ? {} : { id: anchor.id }), quote: anchor.quote, range }]
  })
}

/** Paints the quotes that are in `root` (no DOM change: the CSS Custom Highlight API). */
export function paintHighlights(root: Element, anchors: readonly PaintAnchor[]): void {
  if (typeof Highlight === 'undefined') return
  CSS.highlights.set(HIGHLIGHT, new Highlight(...rangesOf(root, anchors).map((found) => found.range)))
}

export function clearHighlights(): void {
  if (typeof Highlight !== 'undefined') CSS.highlights.delete(HIGHLIGHT)
}

/** Where each passage that is shown ends on screen: its last line's box, which a number stands at. */
export function passageEnds(root: Element, anchors: readonly PaintAnchor[]): { id: string; end: DOMRect }[] {
  return rangesOf(root, anchors).flatMap(({ id, range }) => {
    const end = [...range.getClientRects()].at(-1)
    // text in a closed block still has a box in Chromium: a number there would stand on nothing
    return id === undefined || !end || range.startContainer.parentElement?.checkVisibility?.() === false
      ? []
      : [{ id, end }]
  })
}

/** How far down its scroll area an `upper` passage comes: the rest is for the card that opens from below. */
const UPPER = 0.2

/** Brings an element into view: to the middle of the screen, or near the top of what scrolls it. */
export function reveal(element: Element, block: 'upper' | 'center' = 'center'): void {
  if (block === 'center') {
    element.scrollIntoView({ block: 'center', behavior: 'smooth' })
    return
  }
  // every area that scrolls the element brings it to its top first, then the nearest one gives it some room above
  element.scrollIntoView({ block: 'start', behavior: 'instant' })
  const area = scrollParentOf(element)
  // measured again, not a fixed step back: at the document's end the first scroll stops short, and stepping back from
  // there would push the element under the card
  const [top, height] = area ? [area.getBoundingClientRect().top, area.clientHeight] : [0, window.innerHeight]
  ;(area ?? window).scrollBy({ top: element.getBoundingClientRect().top - top - height * UPPER })
}

/** Brings the place a comment's passage is shown in `root` into view. */
export function scrollToQuote(root: Element, anchor: PaintAnchor, block?: 'upper' | 'center'): void {
  const found = rangesOf(root, [anchor])[0]
  const element = found?.range.startContainer.parentElement
  if (element) reveal(element, block)
}

/** The caret position under a point, in whichever form the browser offers it. */
function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  if (doc.caretPositionFromPoint) {
    const at = doc.caretPositionFromPoint(x, y)
    return at ? { node: at.offsetNode, offset: at.offset } : null
  }
  const range = document.caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}

/** The quote, and the comment's id, of the highlighted passage under a point (the narrowest when passages overlap), or null. */
export function quoteAt(
  root: Element,
  anchors: readonly PaintAnchor[],
  x: number,
  y: number,
): { quote: string; id?: string } | null {
  const caret = caretAt(x, y)
  if (!caret || !root.contains(caret.node)) return null
  let best: { quote: string; id?: string; size: number } | null = null
  for (const { quote, id, range } of rangesOf(root, anchors)) {
    // the caret snaps to the nearest character, so a click past the end of a line must not count: the point must be on the text
    const on = [...range.getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)
    if (!on || !range.isPointInRange(caret.node, caret.offset)) continue
    const size = range.toString().length
    if (!best || size < best.size) best = { quote, ...(id === undefined ? {} : { id }), size }
  }
  return best ? { quote: best.quote, ...(best.id === undefined ? {} : { id: best.id }) } : null
}

const ACTIVE = 'annotation-active'

/** The passage of the comment the owner is on, painted stronger than the others (null drops it). */
export function paintActive(root: Element, anchor: PaintAnchor | null): void {
  if (typeof Highlight === 'undefined') return
  const found = anchor === null ? undefined : rangesOf(root, [anchor])[0]
  if (found) CSS.highlights.set(ACTIVE, new Highlight(found.range))
  else CSS.highlights.delete(ACTIVE)
}

const PENDING = 'annotation-pending'

/** Keeps a selection painted while the comment box has the focus (a focused field takes the real selection away). */
export function paintPending(range: Range): void {
  if (typeof Highlight !== 'undefined') CSS.highlights.set(PENDING, new Highlight(range))
}

export function clearPending(): void {
  if (typeof Highlight !== 'undefined') CSS.highlights.delete(PENDING)
}

const rectOf = (range: Range): SelectionRect => {
  const { top, bottom, left } = range.getBoundingClientRect()
  return { top, bottom, left }
}

/** The first index of `index` at or after the start of `range`, or null: the characters are in document order. */
function startOf(nodes: readonly Text[], index: ReturnType<typeof textIndex>['index'], range: Range): number | null {
  let low = 0
  let high = index.at.length
  while (low < high) {
    const mid = (low + high) >> 1
    const [part, offset] = index.at[mid] ?? [0, 0]
    const node = nodes[part]
    // comparePoint: the point is before the range (-1), in it (0) or after it (1)
    if (node && range.comparePoint(node, offset) < 0) low = mid + 1
    else high = mid
  }
  return low < index.at.length ? low : null
}

/** The part of a selection that lies in `root`, or null. A triple-click on the last block runs its end past the root. */
function insideRoot(root: Element, range: Range): Range | null {
  if (!range.intersectsNode(root)) return null
  const part = range.cloneRange()
  if (!root.contains(part.startContainer)) part.setStart(root, 0)
  if (!root.contains(part.endContainer)) {
    const nodes = textNodes(root)
    const last = nodes[nodes.length - 1]
    if (!last) return null
    part.setEnd(last, last.length)
  }
  return part.collapsed ? null : part
}

/** The owner's current selection inside `root`: its quote, heading path, which occurrence it is, position and range, or null. */
export function selectionIn(
  root: Element,
): ({ quote: string; path: string; rect: SelectionRect; range: Range } & Occurrence) | null {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
  const range = insideRoot(root, selection.getRangeAt(0))
  if (!range) return null
  const quote = normalizeQuote(selection.toString())
  if (quote === '') return null
  const path = pathBefore([...root.querySelectorAll('h1,h2,h3,h4,h5,h6')], range.startContainer)
  const { nodes, index } = textIndex(root)
  const around = anchorAround(index.flat, quote, startOf(nodes, index, range))
  return { quote, path, ...around, rect: rectOf(range), range }
}

const CHANGE = 'change'
const CHANGE_CURRENT = 'change-current'

/** Paints the new words, the step he is on stronger. */
export function paintChanges(root: Element, anchors: readonly (PaintAnchor & { n: number })[], current: number | null) {
  if (typeof Highlight === 'undefined') return
  const ranges = (wanted: readonly PaintAnchor[]) =>
    new Highlight(...rangesOf(root, wanted).map((found) => found.range))
  CSS.highlights.set(CHANGE, ranges(anchors.filter((anchor) => anchor.n !== current)))
  CSS.highlights.set(CHANGE_CURRENT, ranges(anchors.filter((anchor) => anchor.n === current)))
}

export function clearChanges(): void {
  if (typeof Highlight === 'undefined') return
  CSS.highlights.delete(CHANGE)
  CSS.highlights.delete(CHANGE_CURRENT)
}

/**
 * Puts the old words before each passage, as an empty element whose words the stylesheet shows: they are no part of the
 * text, so a selection, a comment and the index never see them. Returns what takes them out again.
 */
export function strikeBefore(root: Element, anchors: readonly (PaintAnchor & { struck: string | null })[]): () => void {
  const undo: (() => void)[] = []
  // from the last to the first, so a split does not move the places still to come
  const found = anchors
    .flatMap((anchor) => {
      const range = anchor.struck === null ? undefined : rangesOf(root, [anchor])[0]?.range
      return range ? [{ range, was: anchor.struck ?? '' }] : []
    })
    .toSorted((a, b) => b.range.compareBoundaryPoints(Range.START_TO_START, a.range))
  for (const { range, was } of found) {
    const node = range.startContainer as Text
    const rest = range.startOffset > 0 ? node.splitText(range.startOffset) : null
    const struck = document.createElement('del')
    struck.dataset.was = `${was} `
    const after = rest ?? node
    after.parentNode?.insertBefore(struck, after)
    undo.unshift(() => {
      struck.remove()
      // the node React knows gets its words back
      if (rest) {
        node.data += rest.data
        rest.remove()
      }
    })
  }
  return () => {
    for (const step of undo) step()
  }
}

/** The words of a search: lower-cased, split on spaces, a leading `#` dropped ("#534" is the number 534). */
export function queryWords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/^#/, ''))
    .filter((word) => word !== '')
}
