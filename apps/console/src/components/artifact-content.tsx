import { type ArtifactFormat, MAX_IMAGE_LABEL, resolveImage, srcHash } from '@software-factory/contract'
import { useRouter } from '@tanstack/react-router'
import { PlusIcon } from '@phosphor-icons/react'
import {
  type ComponentProps,
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import { Markdown } from 'basalt-ui/content'
import { Prose } from 'basalt-ui/page'
import { remarkDetails } from '@/lib/markdown-details'
import {
  headingPath,
  type ImageTarget,
  linkTarget,
  normalizeQuote,
  type Occurrence,
  type PaintAnchor,
  parseFrameMessage,
  quoteOfImage,
  type SelectionRect,
  type TocItem,
} from '@/lib/artifact'
import type { ImageComment } from '@/lib/review'
import type { ChangeMark } from '@/lib/document-changes'
import { isPlainClick } from '@/lib/peek'
import { READING_PX, type ReadingSize } from '@/lib/reading'
import { keepPlace, keepStop, partOf, placeOf } from '@/lib/tabs'
import { currentTheme, onThemeChange } from '@/lib/theme'
import { cn } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { type Pin, Pins } from '@/components/marks-margin/pins'
import type { NumberedAnchor } from '@/lib/doc-marks'
import { Photo } from 'basalt-ui/ui/photo'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Table } from 'basalt-ui/ui/table'
import {
  clearHighlights,
  clearPending,
  clearChanges,
  paintActive,
  paintChanges,
  paintHighlights,
  paintPending,
  passageEnds,
  quoteAt,
  reveal,
  scrollToQuote,
  selectionIn,
  strikeBefore,
} from '@/lib/highlight'
import { collectHeadings, readingArea, scrollParentOf, scrollToId, sectionIndex } from '@/lib/toc'

/** The part of a focus the frame needs to find its passage: what it paints from, without the page's own bookkeeping. */
const hintOf = (anchor: PaintAnchor): PaintAnchor => ({
  id: anchor.id,
  quote: anchor.quote,
  path: anchor.path,
  occurrence: anchor.occurrence,
  prefix: anchor.prefix,
  suffix: anchor.suffix,
  word: anchor.word,
})

export interface Selected extends Occurrence {
  quote: string
  path: string
  /** where the passage is on screen (viewport coordinates) when it was selected */
  rect: SelectionRect
  /** the Markdown passage's range, so its position can follow the page's scroll; an HTML artifact's frame has none */
  range?: Range
  /** a comment on a picture (and a spot on it) instead of a passage: `quote` is then the words that name it */
  image?: ImageTarget
}

export interface ContentProps {
  format: ArtifactFormat
  content: string
  /** the hosts a Markdown picture may load from, as the page's `img-src` lists them */
  imageHosts: readonly string[]
  /** the factory's copies of the pictures a Markdown artifact links: the copy is shown in place of the link */
  pictures?: ReadonlyArray<{ hash: string; path: string | null }>
  /** the primary revision: its selections can be commented on and its annotations are highlighted */
  primary: boolean
  /** the passages of the anchored annotations to paint, each with the number that stands at it */
  quotes: readonly NumberedAnchor[]
  /** what is new since he last had the document open, painted green; absent where nothing is marked */
  changes?: readonly ChangeMark[] | undefined
  /** the change he stepped to, and when: its passage comes into view */
  step?: { n: number; tick: number } | null | undefined
  /** the passage to paint as the comment in focus; `tick` makes the same passage scroll twice; `scroll: false` paints without scrolling */
  focus:
    | (PaintAnchor & { tick: number; scroll?: boolean; block?: 'upper' | 'center'; image?: { spot: boolean } })
    | null
  /**
   * the height of each mark's place, from the top of the document: of its scroll area's marks column in Markdown (the
   * nearest `data-marks-origin`), of the frame's own document in HTML
   */
  onPlaces?: (places: ReadonlyMap<string, number>) => void
  /** an HTML artifact's frame scrolled or grew: what a column beside it follows */
  onView?: (view: { top: number; height: number }) => void
  /** the comments on pictures to mark: a badge on the picture, pins and a list in the HTML viewer */
  images: readonly ImageComment[]
  onSelect: (selected: Selected) => void
  /** a click on a highlighted passage: its quote, and the id of the comment it was painted for */
  onOpen: (quote: string, id?: string) => void
  /** the document's headings once it is rendered (the primary one only) */
  onHeadings: (items: TocItem[]) => void
  /** the heading of the section the reader is in, null before the first */
  onSection: (id: string | null) => void
  /** a click anywhere in the document */
  onPress?: (() => void) | undefined
  /** Esc pressed inside an HTML document; it reaches the page only here */
  onEscape?: (() => void) | undefined
  /** the document is opened at a passage: an HTML frame starts at its top, not at the kept place */
  atPassage?: boolean
  /** a heading to scroll to; `tick` makes the same one scroll twice */
  jump: { id: string; tick: number } | null
  /** rises whenever the composer closes: the frame drops its selection, so the same passage can be chosen again */
  cleared: number
  /** the content sits in a panel that scrolls as one (the peek): the frame takes its own height, not the column's */
  stacked?: boolean
  /** the reader's size for the text: Markdown takes it as a CSS variable, an HTML artifact's frame as a message */
  reading: ReadingSize
  /** the key this document's place is kept under (`lib/tabs.ts`): an HTML artifact's frame starts there and reports it */
  place?: string
}

/** A link in Markdown: an anchor scrolls the document, an external one opens a tab, a Console page opens in place, the rest is text. */
function MarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
  const router = useRouter()
  const target = linkTarget(href, window.location.origin)
  if (target.kind === 'none')
    return (
      <span className="underline decoration-dotted underline-offset-2" title={href ? `No page for ${href}` : undefined}>
        {children}
      </span>
    )
  if (target.kind === 'anchor')
    return (
      <a
        href={`#${encodeURIComponent(target.id)}`}
        onClick={(event) => {
          event.preventDefault()
          const root = event.currentTarget.closest('.artifact-prose')
          if (root) scrollToId(root, target.id)
        }}
      >
        {children}
      </a>
    )
  if (target.kind === 'route')
    return (
      <a
        href={target.path}
        onClick={(event) => {
          // in a peek the document-level handler has already taken a plain click; elsewhere the router goes there
          if (event.defaultPrevented || !isPlainClick(event.nativeEvent)) return
          event.preventDefault()
          router.history.push(target.path)
        }}
      >
        {children}
      </a>
    )
  return (
    <a href={target.url} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}

/** The host of an image link, or null where it is not a URL. */
function hostOf(src?: string): string | null {
  try {
    return src ? new URL(src).host : null
  } catch {
    return null
  }
}

/** The copies of the document's linked pictures by `srcHash` of the address as written: where the factory serves each. */
const CopiesContext = createContext<ReadonlyMap<string, string>>(new Map())

/** The alt text, shown where an image is not loaded; its tooltip names the host the page would not load from. */
function ImageAlt({ alt, src, refused }: { alt?: string; src?: string; refused: boolean }) {
  const host = hostOf(src)
  const reason = !src?.startsWith('https://')
    ? 'only https images load'
    : refused
      ? `${host} is not in FACTORY_CONSOLE_IMAGE_HOSTS`
      : 'its link has ended and the factory holds no copy'
  return (
    <span
      className="block rounded-md border border-dashed border-border px-3 py-2 text-sm text-muted-foreground"
      title={host ? `Not loaded from ${host}: ${reason}` : undefined}
    >
      <span className="italic">{alt ? `[picture not shown: ${alt}]` : '[picture not shown]'}</span>
      <span className="block text-xs">{reason}</span>
    </span>
  )
}

/**
 * An `https` image. Only the hosts the owner lists in `FACTORY_CONSOLE_IMAGE_HOSTS` load, none by default: `Markdown`
 * refuses the others and the page's CSP (`img-src`) holds the same list. A refused, expired or broken image shows its alt
 * text instead. No referrer is sent: the page's `Referrer-Policy: no-referrer` header (`api/console.ts`) holds it.
 */
function MarkdownImage({
  src,
  alt,
  refused,
  annotate,
}: {
  src?: string
  alt?: string
  refused: boolean
  annotate: boolean
}) {
  const copy = useContext(CopiesContext).get(src ? srcHash(src) : '')
  return (
    // the picture a comment hangs on: its src hash and label are what the comment records and finds it by
    <span
      data-md-image=""
      data-hash={src ? srcHash(src) : ''}
      data-label={normalizeQuote(alt ?? '').slice(0, MAX_IMAGE_LABEL)}
      className="group/image relative inline-block max-w-full py-3 align-top [&_img]:rounded-md [&_img]:border [&_img]:border-border data-focused:outline-2 data-focused:outline-offset-4 data-focused:outline-ring"
    >
      <Photo
        fit="natural"
        // a refused or non-https URL is never requested: without a src the fallback shows at once
        src={copy ?? (!refused && src?.startsWith('https://') ? src : undefined)}
        alt={alt ?? ''}
        fallback={<ImageAlt alt={alt} src={src} refused={refused} />}
      />
      {annotate ? (
        <span className="absolute top-5 right-2 hidden group-focus-within/image:flex group-hover/image:flex pointer-coarse:flex">
          <Button type="button" data-md-comment="" aria-label="Comment on this image" shape="icon" size="sm">
            <PlusIcon aria-hidden="true" />
          </Button>
        </span>
      ) : null}
    </span>
  )
}

/**
 * The elements `Markdown` renders through our own components. They are module-level and the maps are constants: a
 * component defined in the render is a new type on every render, so React would replace the whole table, link or picture
 * (new DOM nodes) each time the page re-renders, and the passages painted inside them would lose their text nodes and mark
 * nothing. `annotate` (the primary document only) is the one thing the picture needs, so there are two maps.
 */
const MARKDOWN_PARTS = {
  // plain headings and code blocks: the page finds its own sections, and the passages are painted into the text as written
  h1: 'h1' as const,
  h2: 'h2' as const,
  h3: 'h3' as const,
  h4: 'h4' as const,
  h5: 'h5' as const,
  h6: 'h6' as const,
  pre: 'pre' as const,
  table: ({ node: _node, ...props }: ComponentProps<'table'> & { node?: unknown }) => (
    <div className="py-3">
      <ScrollArea orientation="horizontal" fit="wrap">
        <Table {...props} />
      </ScrollArea>
    </div>
  ),
  a: ({ node: _node, href, children }: ComponentProps<'a'> & { node?: unknown }) => (
    <MarkdownLink href={href}>{children}</MarkdownLink>
  ),
}
const markdownImage =
  (annotate: boolean) =>
  ({
    node: _node,
    src,
    alt,
    'data-blocked-src': blocked,
  }: ComponentProps<'img'> & { node?: unknown; 'data-blocked-src'?: string }) => {
    // a refused picture arrives without its `src`; the URL still names it, in words and to its comments
    const url = typeof src === 'string' ? src : blocked
    return <MarkdownImage key={url ?? ''} src={url} alt={alt} refused={blocked !== undefined} annotate={annotate} />
  }
const REMARK_PLUGINS = [remarkDetails]
const MARKDOWN_COMPONENTS = { ...MARKDOWN_PARTS, img: markdownImage(true) }
const MARKDOWN_COMPONENTS_PLAIN = { ...MARKDOWN_PARTS, img: markdownImage(false) }

/** The pictures of a rendered Markdown document in order, each as the comments name them. */
function markdownPictures(root: HTMLElement): {
  elements: HTMLElement[]
  refs: Array<{ hash: string; label: string }>
} {
  const elements = Array.from(root.querySelectorAll<HTMLElement>('[data-md-image]'))
  return { elements, refs: elements.map((el) => ({ hash: el.dataset.hash ?? '', label: el.dataset.label ?? '' })) }
}

const NO_CHANGES: readonly ChangeMark[] = []

/** Two numbers closer than this would lie on each other. */
const PIN_ROOM = 22

/** Moves a number to the left of the ones already where it would stand, and a row down where the left edge is reached. */
function clearOf(pins: readonly Pin[], pin: Pin): Pin {
  let { left, top } = pin
  while (pins.some((other) => Math.abs(other.top - top) < PIN_ROOM && Math.abs(other.left - left) < PIN_ROOM)) {
    if (left >= PIN_ROOM) left -= PIN_ROOM
    else [left, top] = [pin.left, top + PIN_ROOM]
  }
  return { ...pin, left, top }
}

/**
 * Where the numbers of a rendered Markdown document stand, at the end of each passage and on each picture, and how far
 * down each mark's place is from the column's top.
 */
function measureMarks(
  root: HTMLElement,
  quotes: readonly NumberedAnchor[],
  images: readonly ImageComment[],
): { pins: Pin[]; places: Map<string, number> } {
  const box = root.getBoundingClientRect()
  const origin = (root.closest('[data-marks-origin]') ?? root).getBoundingClientRect()
  const places = new Map<string, number>()
  const wanted: Pin[] = []
  const numbers = new Map(quotes.map((quote) => [quote.id, quote.n]))
  for (const { id, end } of passageEnds(root, quotes)) {
    places.set(id, end.top - origin.top)
    const n = numbers.get(id)
    if (n !== undefined)
      // above the line: the number must not lie on the words
      wanted.push({ id, n, top: end.top - box.top - 17, left: Math.min(end.right - box.left - 6, box.width - 24) })
  }
  const { elements, refs } = markdownPictures(root)
  for (const image of images) {
    const picture = elements[resolveImage(refs, image)]
    if (!picture || !picture.checkVisibility()) continue
    const at = (picture.querySelector('img') ?? picture).getBoundingClientRect()
    const top = at.top + (image.y ?? 0) * at.height
    places.set(image.id, top - origin.top)
    if (image.n !== undefined)
      wanted.push({
        id: image.id,
        n: image.n,
        top: top - box.top + (image.y === null ? 4 : -12),
        left: at.left - box.left + (image.x === null ? 4 : image.x * at.width - 12),
      })
  }
  const pins: Pin[] = []
  for (const pin of wanted.toSorted((a, b) => a.n - b.n)) pins.push(clearOf(pins, pin))
  return { pins, places }
}

/**
 * Markdown through basalt's untrusted arm: raw HTML is dropped, a link keeps only `https:`, `mailto:`, `tel:` and
 * same-origin addresses, and an image loads only over `https` from a listed host; every other image shows its alt text.
 */
function MarkdownContent({
  content,
  primary,
  quotes,
  focus,
  images,
  onSelect,
  cleared,
  onOpen,
  onPress,
  onHeadings,
  onSection,
  jump,
  reading,
  imageHosts,
  pictures,
  onPlaces,
  changes = NO_CHANGES,
  step = null,
}: Omit<ContentProps, 'format'>) {
  const root = useRef<HTMLDivElement>(null)
  const hover = useRef(0)
  const [pins, setPins] = useState<readonly Pin[]>([])

  // A selection is committed when the drag ends (mouse up, touch end, key up), or after it has rested for a moment (touch
  // handles end no event); never while the button is still down, so the composer does not take focus mid-drag.
  useEffect(() => {
    if (!primary) return
    let down = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const commit = () => {
      const selected = root.current && selectionIn(root.current)
      if (!selected) return
      // the comment box takes the real selection when it gets the focus, so the passage is painted on its own
      paintPending(selected.range)
      onSelect(selected)
    }
    const soon = (ms: number) => {
      clearTimeout(timer)
      timer = setTimeout(commit, ms)
    }
    const press = () => {
      down = true
    }
    const release = () => {
      down = false
      soon(0)
    }
    const onChange = () => {
      if (!down) soon(300)
    }
    document.addEventListener('mousedown', press)
    document.addEventListener('mouseup', release)
    document.addEventListener('touchend', release)
    document.addEventListener('keyup', release)
    document.addEventListener('selectionchange', onChange)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('mousedown', press)
      document.removeEventListener('mouseup', release)
      document.removeEventListener('touchend', release)
      document.removeEventListener('keyup', release)
      document.removeEventListener('selectionchange', onChange)
    }
  }, [primary, onSelect])

  useEffect(() => clearPending, [])
  useEffect(() => {
    if (cleared > 0) clearPending()
  }, [cleared])

  // the old words go in first: the passages painted after stand in the split text as before
  useEffect(() => {
    if (!primary || !root.current) return
    return strikeBefore(root.current, changes)
  }, [primary, changes, content])
  useEffect(() => {
    const element = root.current
    if (!primary || !element) return
    paintChanges(
      element,
      changes.filter((change) => change.kind !== 'removed' && change.kind !== 'picture'),
      step?.n ?? changes[0]?.n ?? null,
    )
    const { elements } = markdownPictures(element)
    const marked = changes.flatMap((change) => (change.picture === null ? [] : (elements[change.picture] ?? [])))
    for (const picture of marked) picture.dataset.change = ''
    return () => {
      clearChanges()
      for (const picture of marked) delete picture.dataset.change
    }
  }, [primary, changes, content, step])
  const reachStep = useEffectEvent((n: number) => {
    const element = root.current
    const change = changes.find((candidate) => candidate.n === n)
    if (!element || !change) return
    if (change.picture !== null) {
      const picture = markdownPictures(element).elements[change.picture]
      if (picture) reveal(picture)
      return
    }
    for (const folded of element.querySelectorAll<HTMLDetailsElement>('details:not([open])')) {
      if (normalizeQuote(folded.textContent ?? '').includes(change.quote)) folded.open = true
    }
    scrollToQuote(element, change)
  })
  useEffect(() => {
    if (primary && step) reachStep(step.n)
  }, [primary, step])

  useEffect(() => {
    if (!primary || !root.current) return
    paintHighlights(root.current, quotes)
    return clearHighlights
    // taking the struck words out rejoins a text node, which collapses the ranges in it
  }, [primary, quotes, content, changes])

  useEffect(() => {
    if (!primary || !focus || focus.image || focus.scroll === false || !root.current) return
    // a passage inside a closed details block is opened to, or it could not be shown
    const wanted = normalizeQuote(focus.quote)
    for (const folded of root.current.querySelectorAll<HTMLDetailsElement>('details:not([open])')) {
      if (normalizeQuote(folded.textContent ?? '').includes(wanted)) folded.open = true
    }
    scrollToQuote(root.current, focus, focus.block)
  }, [primary, focus])
  // the passage in focus is painted again whenever the text or the comments change under it, without scrolling to it
  useEffect(() => {
    if (primary && root.current) paintActive(root.current, focus?.image ? null : focus)
  }, [primary, focus, content, quotes, changes])

  // The numbers follow the text: measured again whenever it or the column around it changes its size.
  const report = useEffectEvent((places: ReadonlyMap<string, number>) => onPlaces?.(places))
  useEffect(() => {
    const element = root.current
    if (!primary || !element) return
    let frame = 0
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const next = measureMarks(element, quotes, images)
        // a web font still on its way will move the text: a place said now is one the card would have to leave
        if (document.fonts.status === 'loading') {
          void document.fonts.ready.then(() => {
            if (element.isConnected) measure()
          })
          return
        }
        setPins(next.pins)
        report(next.places)
      })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    const origin = element.closest('[data-marks-origin]')
    if (origin) observer.observe(origin)
    measure()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [primary, quotes, images, content, reading])
  // the comments on pictures are read when the focus moves, not followed: a new comment does not scroll the page back
  const pictureOf = useEffectEvent((id: string | undefined, within: HTMLElement) => {
    const image = images.find((candidate) => candidate.id === id)
    const { elements, refs } = markdownPictures(within)
    return image ? elements[resolveImage(refs, image)] : undefined
  })
  useEffect(() => {
    if (!primary || !focus?.image || focus.scroll === false || !root.current) return
    const picture = pictureOf(focus.id, root.current)
    if (!picture) return
    reveal(picture, focus.block)
    picture.setAttribute('data-focused', '')
    const timer = setTimeout(() => picture.removeAttribute('data-focused'), 2400)
    return () => {
      clearTimeout(timer)
      picture.removeAttribute('data-focused')
    }
  }, [primary, focus])

  /** The comment box for a picture: which one, where its button is, and the headings above it. */
  const commentOnPicture = (button: Element) => {
    const picture = button.closest<HTMLElement>('[data-md-image]')
    if (!picture || !root.current) return
    const { elements } = markdownPictures(root.current)
    const before = Array.from(root.current.querySelectorAll('h1,h2,h3,h4,h5,h6'))
      .filter((h) => h.compareDocumentPosition(picture) & Node.DOCUMENT_POSITION_FOLLOWING)
      .map((h) => ({ level: Number(h.tagName.charAt(1)), text: h.textContent ?? '' }))
    const image: ImageTarget = {
      occurrence: elements.indexOf(picture),
      srcHash: picture.dataset.hash ?? '',
      label: picture.dataset.label ?? '',
    }
    const { top, bottom, left } = button.getBoundingClientRect()
    onSelect({ quote: quoteOfImage(image), path: headingPath(before), image, rect: { top, bottom, left } })
  }
  useEffect(() => () => paintActive(document.body, null), [])

  // The table of contents: the headings get their anchors once the text is in, and the section in view follows the scroll.
  useEffect(() => {
    if (!primary || !root.current) return
    const { items, elements } = collectHeadings(root.current)
    onHeadings(items)
    const area = scrollParentOf(root.current)
    let frame = 0
    let last: string | null | undefined
    const follow = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const at = sectionIndex(elements, readingArea(area))
        const id = items[at]?.id ?? null
        if (id === last) return
        last = id
        onSection(id)
      })
    }
    follow()
    window.addEventListener('scroll', follow, { passive: true, capture: true })
    window.addEventListener('resize', follow)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', follow, { capture: true })
      window.removeEventListener('resize', follow)
    }
  }, [primary, content, onHeadings, onSection])

  useEffect(() => {
    if (jump && root.current) scrollToId(root.current, jump.id)
  }, [jump])

  const passageAt = (event: React.MouseEvent) =>
    primary && root.current && !(event.target as Element).closest('a')
      ? quoteAt(root.current, quotes, event.clientX, event.clientY)
      : null

  return (
    <div className="relative">
      {/* the click on a painted passage is a pointer shortcut; the keyboard opens the same comment from its number */}
      <div
        ref={root}
        role="presentation"
        style={{ '--reading-size': `${READING_PX[reading]}px` } as React.CSSProperties}
        onClick={(event) => {
          // a link does its own thing: dropping the address's passage too would undo where it leads
          // (an anchor within the document leads nowhere else)
          if (!(event.target as Element).closest('a:not([href^="#"])')) onPress?.()
          const add = primary ? (event.target as Element).closest('[data-md-comment]') : null
          if (add) {
            commentOnPicture(add)
            return
          }
          // a drag that ends on a highlight selects text; only a plain click opens the comment
          if (window.getSelection()?.isCollapsed === false) return
          const found = passageAt(event)
          if (found) onOpen(found.quote, found.id)
        }}
        onMouseMove={(event) => {
          const { clientX, clientY, target } = event
          cancelAnimationFrame(hover.current)
          hover.current = requestAnimationFrame(() => {
            if (!root.current) return
            const over =
              primary && !(target as Element).closest('a') && quoteAt(root.current, quotes, clientX, clientY) !== null
            root.current.style.cursor = over ? 'pointer' : ''
          })
        }}
      >
        {/* basalt's reading typography; `artifact-prose` adds the reader's size and the line length */}
        <Prose measure={false} className="artifact-prose">
          <CopiesContext value={new Map(pictures?.flatMap(({ hash, path }) => (path ? [[hash, path]] : [])))}>
            <Markdown
              contentTrust="untrusted"
              images={{ hosts: imageHosts }}
              remarkPlugins={REMARK_PLUGINS}
              components={primary ? MARKDOWN_COMPONENTS : MARKDOWN_COMPONENTS_PLAIN}
            >
              {content}
            </Markdown>
          </CopiesContext>
        </Prose>
      </div>
      {primary ? <Pins pins={pins} onOpen={(id) => onOpen('', id)} /> : null}
    </div>
  )
}

/** Scripts only: no same origin, forms, popups or top navigation. The frame's own response policy does the rest. */
const FRAME_SANDBOX = 'allow-scripts'

/**
 * An HTML artifact in a sandboxed frame loaded from `/frame.html`, which the listener serves under its own policy (no
 * request can leave it). The page sends the artifact once the frame has loaded; the frame's messages arrive here, and only
 * those from this frame's own window, in exactly the expected shape, are believed. A message never writes anything: a
 * write follows only the owner's submit in the Console's own UI. The parent keys this component on the revision, so a new
 * revision is a new frame.
 */
function HtmlContent({
  content,
  primary,
  quotes,
  focus,
  images,
  onSelect,
  cleared,
  stacked,
  onOpen,
  onHeadings,
  onSection,
  jump,
  reading,
  place,
  onPlaces,
  onView,
  onPress,
  onEscape,
  atPassage,
  changes = NO_CHANGES,
  step = null,
}: Omit<ContentProps, 'format'>) {
  const frame = useRef<HTMLIFrameElement>(null)
  const size = useRef(reading)
  const router = useRouter()
  const ready = useRef(false)
  const latest = useRef(quotes)
  const latestChanges = useRef(changes)
  const latestImages = useRef(images)
  const latestCurrent = useRef<number | null>(null)
  /** the frame names a heading by its index; the page's table of contents by an id */
  const headings = useRef<TocItem[]>([])
  const handlers = useRef({ onOpen, onHeadings, onSection, onPlaces, onView, onPress, onEscape })
  /** the frame's two scripts each report their own places: the passages' and the pictures' */
  const places = useRef({ text: new Map<string, number>(), picture: new Map<string, number>() })
  /** the passage in focus: a frame that was not ready when it was set gets it once it is */
  const passage = useRef(focus)
  // the frame's messages and its load read the latest values, which change without building the listener anew
  useLayoutEffect(() => {
    size.current = reading
    latest.current = quotes
    latestChanges.current = changes
    latestImages.current = images
    latestCurrent.current = step?.n ?? changes[0]?.n ?? null
    handlers.current = { onOpen, onHeadings, onSection, onPlaces, onView, onPress, onEscape }
    passage.current = focus
  })

  const send = (message: unknown) => frame.current?.contentWindow?.postMessage(message, '*')

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source === null || event.source !== frame.current?.contentWindow) return
      const message = parseFrameMessage(event.data)
      if (message?.type === 'ready') {
        ready.current = true
        send({ type: 'factory.highlight', quotes: latest.current })
        if (primary) send({ type: 'factory.changes', items: latestChanges.current, current: latestCurrent.current })
        if (primary) send({ type: 'factory.images', items: latestImages.current })
        const at = passage.current
        if (primary && at && !at.image)
          send({ type: 'factory.scroll', quote: at.quote, anchor: hintOf(at), center: at.scroll !== false })
      }
      if (message?.type === 'click' && primary) handlers.current.onPress?.()
      if (message?.type === 'escape' && primary) handlers.current.onEscape?.()
      if (message?.type === 'scrolled' && primary && place) {
        keepPlace(place, message.top)
        if (message.most !== undefined) keepStop(place, { part: partOf(message.top, message.most) })
      }
      if (message?.type === 'places' && primary) {
        places.current[message.of] = new Map(message.places.map(({ id, top }) => [id, top]))
        handlers.current.onPlaces?.(new Map([...places.current.text, ...places.current.picture]))
      }
      if (message?.type === 'view' && primary) handlers.current.onView?.({ top: message.top, height: message.height })
      if (message?.type === 'image' && primary) {
        // the frame's rect is relative to its own viewport
        const origin = frame.current?.getBoundingClientRect()
        const { top, bottom, left } = message.rect
        onSelect({
          quote: quoteOfImage(message.image),
          path: message.path,
          image: message.image,
          rect: {
            top: top + (origin?.top ?? 0),
            bottom: bottom + (origin?.top ?? 0),
            left: left + (origin?.left ?? 0),
          },
        })
      }
      if (message?.type === 'image-open' && primary) handlers.current.onOpen('', message.id)
      if (message?.type === 'select' && primary) {
        // the frame's rect is relative to its own viewport
        const origin = frame.current?.getBoundingClientRect()
        const { top, bottom, left } = message.rect
        onSelect({
          quote: message.quote,
          path: message.path,
          ...(message.occurrence === undefined
            ? {}
            : { occurrence: message.occurrence, prefix: message.prefix, suffix: message.suffix }),
          rect: {
            top: top + (origin?.top ?? 0),
            bottom: bottom + (origin?.top ?? 0),
            left: left + (origin?.left ?? 0),
          },
        })
      }
      if (message?.type === 'open' && primary) handlers.current.onOpen(message.quote, message.id)
      if (message?.type === 'headings' && primary) {
        headings.current = message.items.map((item, i) => ({ ...item, id: `frame-${i}` }))
        handlers.current.onHeadings(headings.current)
      }
      if (message?.type === 'section' && primary)
        handlers.current.onSection(headings.current[message.index]?.id ?? null)
      if (message?.type === 'link') {
        // The artifact's own script runs in the frame and can post any message: only a link the owner has just clicked is
        // followed. A click in the frame gives this window a transient user activation; a posted message does not.
        if (!navigator.userActivation?.isActive) return
        // the frame has no network and no way out: the page opens what it is asked to, in a tab that cannot reach back
        const target = linkTarget(message.href, window.location.origin)
        if (target.kind === 'external') window.open(target.url, '_blank', 'noopener,noreferrer')
        if (target.kind === 'route') router.history.push(target.path)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [primary, onSelect, router, place])

  useEffect(() => {
    if (primary && ready.current) send({ type: 'factory.highlight', quotes })
  }, [primary, quotes])

  useEffect(() => {
    if (primary && ready.current)
      send({
        type: 'factory.changes',
        items: changes,
        current: step?.n ?? changes[0]?.n ?? null,
        scroll: step !== null,
      })
  }, [primary, changes, step])

  useEffect(() => {
    if (primary && ready.current) send({ type: 'factory.images', items: images })
  }, [primary, images])

  useEffect(() => {
    if (!primary || !ready.current) return
    if (focus?.image) {
      // a card's click goes to its picture (into the viewer when the comment marks a spot); a click on the picture's own marker is already there
      // a narrow document keeps the picture in view above the card, not in the frame's viewer
      if (focus.scroll !== false)
        send({ type: 'factory.image-focus', id: focus.id, open: focus.image.spot && focus.block !== 'upper' })
      send({ type: 'factory.deactivate' })
      return
    }
    send(
      focus
        ? {
            type: 'factory.scroll',
            quote: focus.quote,
            anchor: hintOf(focus),
            center: focus.scroll !== false,
            upper: focus.block === 'upper',
          }
        : { type: 'factory.deactivate' },
    )
  }, [primary, focus])

  useEffect(() => {
    if (primary && cleared > 0) send({ type: 'factory.clear' })
  }, [primary, cleared])

  // the Console's theme changes under a frame that is already rendered; the first paint carries it in the render message
  useEffect(() => onThemeChange((theme) => send({ type: 'factory.theme', theme })), [])

  // the reading size changes under a frame that is already rendered; the first paint carries it in the render message
  useEffect(() => {
    send({ type: 'factory.reading', px: READING_PX[reading] })
  }, [reading])

  useEffect(() => {
    const index = jump ? headings.current.findIndex((item) => item.id === jump.id) : -1
    if (index !== -1) send({ type: 'factory.goto', index })
  }, [jump])

  return (
    <iframe
      ref={frame}
      title="Artifact"
      sandbox={FRAME_SANDBOX}
      src="/frame.html"
      onLoad={() =>
        send({
          type: 'factory.render',
          html: content,
          annotate: primary,
          px: READING_PX[size.current],
          top: place && !atPassage ? placeOf(place) : 0,
          theme: currentTheme(),
        })
      }
      className={cn('w-full bg-background', stacked ? 'h-dvh min-h-96' : 'min-h-0 flex-1')}
    />
  )
}

/** The spec as one code block: a fence longer than any run of backticks in it, so a template that holds some cannot close it early. */
function fenced(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}json\n${text}\n${fence}`
}

export function ArtifactContent({ format, ...props }: ContentProps) {
  if (format === 'html') return <HtmlContent {...props} />
  // a view is drawn by `components/view` from its resolved figures; here it is its spec, for an older revision and a comparison
  if (format === 'view') return <MarkdownContent {...props} content={fenced(props.content)} />
  return <MarkdownContent {...props} />
}
