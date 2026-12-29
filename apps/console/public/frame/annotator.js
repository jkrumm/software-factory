/*
 * The annotator, loaded into an HTML artifact's frame after the artifact is written. Plain JavaScript, no dependencies.
 * It posts the owner's selection out ({type:'factory.select', quote, path, rect:{top,bottom,left}} with the rect relative to the frame's viewport, to `parent`, target origin '*' because the
 * frame's origin is opaque), tells the parent it is ready ({type:'factory.ready'}), and paints what the page sends in
 * ({type:'factory.highlight', quotes:[...]} with the CSS Custom Highlight API; {type:'factory.scroll', quote} brings one
 * into view (unless `center` is false) and paints it as the active one; {type:'factory.deactivate'} drops that; {type:'factory.clear'} drops the selection, so the same passage can be chosen again; {type:'factory.goto', index} scrolls to the index-th heading), from `parent` only. It also posts a click on a painted passage ({type:'factory.open', quote}), a click on a link that
 * leaves the frame ({type:'factory.link', href}: the frame has no network and no way out, the page opens it), the headings in
 * order ({type:'factory.headings', items:[{level,text}]}) and the one the reader is in ({type:'factory.section', index}).
 * A `#anchor` link scrolls here. It writes nothing and starts nothing: the Console writes only after the owner submits a
 * comment in its own UI.
 *
 * The text index and the heading path mirror src/lib/artifact.ts (indexText, locateQuote, headingPath); keep them alike.
 * So does the occurrence resolver between "anchor:begin" and "anchor:end" (test/anchor.test.ts runs both on one table).
 * A comment hangs on one occurrence of its quote: a selection posts which one it is (its number among the quote's matches
 * in the text, and the text just before and after it), and a passage is painted from the same three, the heading path
 * and the comment's id ({type:'factory.highlight', quotes:[{id, quote, path, occurrence, prefix, suffix}]}; a plain
 * string is a quote with no hint, which resolves to its first match).
 */

;(() => {
  const MAX_QUOTE = 2000
  const MAX_PATH = 500
  const BLOCK =
    /^(P|LI|H[1-6]|TD|TH|PRE|BLOCKQUOTE|DIV|SECTION|ARTICLE|FIGCAPTION|FIGURE|DD|DT|TR|UL|OL|TABLE|HEADER|FOOTER|MAIN|ASIDE|DETAILS|SUMMARY|BODY)$/
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/

  const style = document.createElement('style')
  style.textContent =
    '::highlight(factory){background-color:var(--factory-highlight,Mark);color:var(--factory-highlight-ink,MarkText)}' +
    '::highlight(factory-pending){background-color:var(--factory-highlight-active,color-mix(in srgb,var(--basalt-brand,Mark) 40%,transparent));color:var(--factory-highlight-ink,MarkText)}' +
    '::highlight(factory-active){background-color:var(--factory-highlight-active,color-mix(in srgb,var(--basalt-brand,Mark) 48%,transparent));color:var(--factory-highlight-ink,MarkText);text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:3px}'
  document.head.appendChild(style)

  // anchor:begin
  const CONTEXT = 32

  function occurrencesOf(flat, wanted) {
    const found = []
    if (wanted === '') return found
    for (let at = flat.indexOf(wanted); at !== -1; at = flat.indexOf(wanted, at + 1)) found.push(at)
    return found
  }

  function anchorAround(flat, wanted, near) {
    const found = occurrencesOf(flat, wanted)
    if (near === null || found.length === 0) return null
    let occurrence = 0
    found.forEach((at, i) => {
      if (Math.abs(at - near) < Math.abs(found[occurrence] - near)) occurrence = i
    })
    const from = found[occurrence]
    return {
      occurrence,
      prefix: flat.slice(Math.max(0, from - CONTEXT), from),
      suffix: flat.slice(from + wanted.length, from + wanted.length + CONTEXT),
    }
  }

  function resolveQuote(flat, wanted, hint, pathAt) {
    const all = occurrencesOf(flat, wanted)
    const inWord = (at) => /[\p{L}\p{N}]/u.test(flat.charAt(at))
    const whole = hint?.word ? all.filter((at) => !inWord(at - 1) && !inWord(at + wanted.length)) : []
    const found = whole.length > 0 ? whole : all
    const first = found[0]
    if (first === undefined) return -1
    if (!hint || found.length === 1) return first
    const prefix = hint.prefix || ''
    const suffix = hint.suffix || ''
    const numbered = typeof hint.occurrence === 'number' ? found[hint.occurrence] : undefined
    if (prefix !== '' || suffix !== '') {
      const same = found.filter(
        (at) =>
          flat.slice(Math.max(0, at - prefix.length), at) === prefix && flat.startsWith(suffix, at + wanted.length),
      )
      if (same.length > 0) return numbered !== undefined && same.includes(numbered) ? numbered : same[0]
    }
    if (numbered !== undefined) return numbered
    if (hint.path && pathAt) {
      const under = found.find((at) => pathAt(at) === hint.path)
      if (under !== undefined) return under
    }
    return first
  }
  // anchor:end

  const norm = (s) => String(s).replace(/\s+/g, ' ').trim()
  const elementOf = (node) => (node.nodeType === 1 ? node : node.parentElement)

  function blockOf(node) {
    let e = elementOf(node)
    while (e && !BLOCK.test(e.tagName)) e = e.parentElement
    return e
  }

  function headingPath(node) {
    const stack = []
    for (const h of document.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      if (!(h === node || h.contains(node) || h.compareDocumentPosition(node) & 4)) continue
      const level = Number(h.tagName.charAt(1))
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
      stack.push({ level, text: norm(h.textContent || '') })
    }
    const path = stack
      .map((h) => h.text)
      .filter(Boolean)
      .join(' > ')
    if (path) return path.slice(0, MAX_PATH)
    for (let e = elementOf(node); e; e = e.parentElement) {
      if (e.id) return `#${e.id}`.slice(0, MAX_PATH)
    }
    return ''
  }

  function index() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        n.parentElement && !SKIP.test(n.parentElement.tagName) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
    })
    let flat = ''
    const at = []
    let previous = null
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const block = blockOf(n)
      if (block !== previous && flat !== '' && !flat.endsWith(' ')) {
        flat += ' '
        at.push([n, 0])
      }
      previous = block
      for (let i = 0; i < n.data.length; i++) {
        const char = n.data.charAt(i)
        if (/\s/.test(char)) {
          if (flat === '' || flat.endsWith(' ')) continue
          flat += ' '
        } else {
          flat += char
        }
        at.push([n, i])
      }
    }
    return { flat, at }
  }

  /** a painted or scrolled-to passage as the page sends it: a string is a quote alone, an object has the hint too */
  function anchorOfMessage(item) {
    if (typeof item === 'string') return { quote: item }
    if (!item || typeof item !== 'object' || typeof item.quote !== 'string') return null
    return {
      id: typeof item.id === 'string' ? item.id.slice(0, 200) : undefined,
      quote: item.quote,
      path: typeof item.path === 'string' ? item.path : undefined,
      occurrence: Number.isInteger(item.occurrence) ? item.occurrence : undefined,
      prefix: typeof item.prefix === 'string' ? item.prefix : undefined,
      suffix: typeof item.suffix === 'string' ? item.suffix : undefined,
      n: Number.isInteger(item.n) ? item.n : undefined,
      word: item.word === true,
    }
  }

  function rangeOf(idx, anchor) {
    const wanted = norm(anchor.quote).slice(0, MAX_QUOTE)
    if (!wanted) return null
    const from = resolveQuote(idx.flat, wanted, anchor, (at) => (idx.at[at] ? headingPath(idx.at[at][0]) : ''))
    if (from === -1) return null
    const first = idx.at[from]
    const last = idx.at[from + wanted.length - 1]
    if (!first || !last) return null
    const range = document.createRange()
    range.setStart(first[0], first[1])
    range.setEnd(last[0], last[1] + 1)
    return range
  }

  /** the passages that are painted, to tell which one a click is on */
  let painted = []
  function paint(items) {
    if (!window.CSS || !CSS.highlights || typeof Highlight === 'undefined') return
    const idx = index()
    painted = items.flatMap((item) => {
      const anchor = anchorOfMessage(item)
      const range = anchor ? rangeOf(idx, anchor) : null
      return range ? [{ id: anchor.id, n: anchor.n, quote: norm(anchor.quote).slice(0, MAX_QUOTE), range }] : []
    })
    CSS.highlights.set('factory', new Highlight(...painted.map((found) => found.range)))
    placeNumbers()
  }

  /** The numbers at the ends of the passages, drawn outside <body> (the text index never sees them), and where they stand. */
  let numberLayer = null
  let numberTimer = 0
  let reported = ''
  function placeNumbers() {
    // a timer, not an animation frame: Chromium runs none in this frame while it is off screen (below the fold on a phone),
    // and the page needs the places at once
    clearTimeout(numberTimer)
    numberTimer = setTimeout(() => {
      if (!numberLayer) {
        const sheet = document.createElement('style')
        sheet.textContent =
          '#factory-number-layer{position:absolute;top:0;left:0;width:0;height:0;z-index:2147482000}' +
          '#factory-number-layer button{position:absolute;appearance:none;display:flex;align-items:center;justify-content:center;min-width:17px;height:17px;padding:0 4px;border:0;border-radius:9px;background:var(--basalt-brand,#3b82f6);color:#fff;font:600 11px/1 system-ui,sans-serif;cursor:pointer}' +
          // small on the eye, so it clips no letter; the finger still has its room
          '#factory-number-layer button::after{content:"";position:absolute;inset:-6px}' +
          '@media (pointer:coarse){#factory-number-layer button::after{inset:-13px}}'
        document.head.appendChild(sheet)
        numberLayer = document.createElement('div')
        numberLayer.id = 'factory-number-layer'
        document.documentElement.appendChild(numberLayer)
        for (const type of ['click', 'mousemove', 'mouseup', 'touchend'])
          numberLayer.addEventListener(type, (event) => event.stopPropagation())
      }
      const places = []
      const taken = []
      const buttons = []
      for (const found of painted) {
        const rects = found.range.getClientRects()
        const end = rects[rects.length - 1]
        // text in a closed block still has a box in Chromium: a number there would stand on nothing
        if (!end || !found.id || found.range.startContainer.parentElement?.checkVisibility?.() === false) continue
        places.push({ id: found.id, top: end.top + window.scrollY })
        if (found.n === undefined) continue
        // above the line: the number must not lie on the words
        let top = end.top + window.scrollY - 13
        const at = Math.min(end.right + window.scrollX - 6, document.documentElement.clientWidth - 30)
        let left = at
        // left of the numbers already there, and a row down where the left edge is reached
        while (taken.some((pin) => Math.abs(pin.top - top) < 22 && Math.abs(pin.left - left) < 22)) {
          if (left >= 22) left -= 22
          else [left, top] = [at, top + 22]
        }
        taken.push({ top, left })
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = String(found.n)
        button.setAttribute('aria-label', `Comment ${found.n}`)
        button.style.top = `${top}px`
        button.style.left = `${left}px`
        button.addEventListener('click', () =>
          parent.postMessage({ type: 'factory.open', quote: found.quote, id: found.id }, '*'),
        )
        buttons.push(button)
      }
      numberLayer.replaceChildren(...buttons)
      const key = JSON.stringify(places)
      if (key !== reported) {
        reported = key
        parent.postMessage({ type: 'factory.places', of: 'text', places }, '*')
      }
      reportView()
    }, 16)
  }

  let lastView = ''
  function reportView() {
    const view = { top: Math.max(0, window.scrollY), height: document.documentElement.scrollHeight }
    const key = `${view.top} ${view.height}`
    if (key === lastView) return
    lastView = key
    parent.postMessage({ type: 'factory.view', ...view }, '*')
  }
  window.addEventListener('scroll', reportView, { passive: true })
  window.addEventListener('resize', placeNumbers)
  // the text moves under its numbers when a picture loads, a block opens or the size changes
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(placeNumbers).observe(document.body)

  function caretAt(x, y) {
    if (document.caretPositionFromPoint) {
      const at = document.caretPositionFromPoint(x, y)
      return at ? { node: at.offsetNode, offset: at.offset } : null
    }
    const range = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null
    return range ? { node: range.startContainer, offset: range.startOffset } : null
  }

  /** the narrowest painted passage under a point ({quote, id}): the caret snaps to the nearest character, so the point must be on the text */
  function quoteAt(x, y) {
    const caret = painted.length ? caretAt(x, y) : null
    if (!caret) return null
    let best = null
    for (const found of painted) {
      const on = Array.from(found.range.getClientRects()).some(
        (r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom,
      )
      if (!on || !found.range.isPointInRange(caret.node, caret.offset)) continue
      const size = found.range.toString().length
      if (!best || size < best.size) best = { quote: found.quote, id: found.id, size }
    }
    return best ? { quote: best.quote, id: best.id } : null
  }

  const headingElements = () => Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6'))
  const SECTION_OFFSET = 48
  let lastSection = -2
  function section() {
    let at = -1
    // at the very end of the document the last headings can never reach the top: the last one on screen is the section
    const atEnd = window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2
    // the offset grows with the reader's size (the root font is 16, 18 or 20 px), so a first heading under a margin still counts
    const offset = SECTION_OFFSET * (parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 || 1)
    headingElements().forEach((h, i) => {
      const top = h.getBoundingClientRect().top
      if (top <= offset || (atEnd && top < window.innerHeight)) at = i
    })
    if (at === lastSection) return
    lastSection = at
    parent.postMessage({ type: 'factory.section', index: at }, '*')
  }
  let sectionFrame = 0
  window.addEventListener(
    'scroll',
    () => {
      cancelAnimationFrame(sectionFrame)
      sectionFrame = requestAnimationFrame(section)
    },
    { passive: true },
  )

  // Esc in a page that fills the window brings the Console's page back
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented) parent.postMessage({ type: 'factory.escape' }, '*')
  })

  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null
    // a link does its own thing: telling the page of this click too would undo where it leads
    // (an anchor within the document leads nowhere else)
    if (!link || link.getAttribute('href')?.startsWith('#')) parent.postMessage({ type: 'factory.click' }, '*')
    if (link) {
      // nothing navigates inside the frame: an anchor scrolls, a web link is the page's to open
      event.preventDefault()
      const raw = link.getAttribute('href') || ''
      if (raw.startsWith('#')) {
        let id = raw.slice(1)
        try {
          id = decodeURIComponent(id)
        } catch {
          // an id that is not valid percent-encoding is used as written
        }
        const target = id ? document.getElementById(id) || document.getElementsByName(id)[0] : null
        if (target) target.scrollIntoView({ block: 'start', behavior: 'smooth' })
        else if (!id) window.scrollTo({ top: 0, behavior: 'smooth' })
      } else if (/^https?:\/\//i.test(link.href)) {
        parent.postMessage({ type: 'factory.link', href: link.href.slice(0, 2048) }, '*')
      }
      return
    }
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    const found = quoteAt(event.clientX, event.clientY)
    if (found) parent.postMessage({ type: 'factory.open', quote: found.quote, id: found.id }, '*')
  })

  let hoverFrame = 0
  document.addEventListener('mousemove', (event) => {
    const { clientX, clientY, target } = event
    cancelAnimationFrame(hoverFrame)
    hoverFrame = requestAnimationFrame(() => {
      const over = !(target instanceof Element && target.closest('a[href]')) && quoteAt(clientX, clientY) !== null
      document.documentElement.style.cursor = over ? 'pointer' : ''
    })
  })

  /** the first index of the text index at or after the selection's start, or null: its characters are in document order */
  function startOf(idx, range) {
    let low = 0
    let high = idx.at.length
    while (low < high) {
      const mid = (low + high) >> 1
      // comparePoint: the point is before the range (-1), in it (0) or after it (1)
      if (range.comparePoint(idx.at[mid][0], idx.at[mid][1]) < 0) low = mid + 1
      else high = mid
    }
    return low < idx.at.length ? low : null
  }

  let lastKey = ''
  function post() {
    const sel = window.getSelection()
    const quote = sel && sel.rangeCount > 0 && !sel.isCollapsed ? norm(sel.toString()).slice(0, MAX_QUOTE) : ''
    if (!quote) {
      lastKey = ''
      return
    }
    const range = sel.getRangeAt(0)
    // text of the picture viewer lives outside <body> and is no passage of the document
    if (!document.body.contains(range.startContainer)) return
    const path = headingPath(range.startContainer)
    const idx = index()
    const around = anchorAround(idx.flat, quote, startOf(idx, range))
    const key = `${quote}\n${path}\n${around ? around.occurrence : ''}`
    if (key === lastKey) return
    lastKey = key
    // the comment box is open in the parent and has the focus: keep the passage painted without the real selection
    if (window.CSS && CSS.highlights && typeof Highlight !== 'undefined')
      CSS.highlights.set('factory-pending', new Highlight(range.cloneRange()))
    const { top, bottom, left } = range.getBoundingClientRect()
    parent.postMessage({ type: 'factory.select', quote, path, ...around, rect: { top, bottom, left } }, '*')
  }
  let timer
  const soon = () => {
    clearTimeout(timer)
    timer = setTimeout(post, 150)
  }
  document.addEventListener('mouseup', soon)
  document.addEventListener('touchend', soon)
  document.addEventListener('selectionchange', soon)

  window.addEventListener('message', (event) => {
    if (event.source !== parent) return
    const data = event.data
    if (!data || typeof data !== 'object') return
    if (data.type === 'factory.highlight' && Array.isArray(data.quotes)) paint(data.quotes)
    if (data.type === 'factory.clear') {
      window.getSelection()?.removeAllRanges()
      if (window.CSS && CSS.highlights) CSS.highlights.delete('factory-pending')
      lastKey = ''
    }
    if (data.type === 'factory.deactivate' && window.CSS && CSS.highlights) CSS.highlights.delete('factory-active')
    if (data.type === 'factory.scroll' && typeof data.quote === 'string') {
      const range = rangeOf(index(), anchorOfMessage(data.anchor) || { quote: data.quote })
      if (data.center !== false) {
        const passage = range?.startContainer.parentElement
        if (passage && data.upper) {
          // measured again after the first scroll: at the document's end it stops short, and a fixed step back would
          // push the passage under the card
          passage.scrollIntoView({ block: 'start', behavior: 'instant' })
          window.scrollBy({ top: passage.getBoundingClientRect().top - window.innerHeight * 0.2, behavior: 'instant' })
        } else passage?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      }
      if (window.CSS && CSS.highlights && typeof Highlight !== 'undefined') {
        if (range) CSS.highlights.set('factory-active', new Highlight(range))
        else CSS.highlights.delete('factory-active')
      }
    }
  })

  /** What is new since the owner last had the document open: painted green, the step he is on stronger. */
  let changeStyle = null
  let outlined = []
  window.addEventListener('message', (event) => {
    if (event.source !== parent) return
    const data = event.data
    if (data?.type !== 'factory.changes' || !Array.isArray(data.items)) return
    if (!changeStyle) {
      changeStyle = document.createElement('style')
      changeStyle.textContent =
        '::highlight(factory-change){background-color:color-mix(in srgb,var(--basalt-good,#2f9e62) 24%,transparent)}' +
        '::highlight(factory-change-current){background-color:color-mix(in srgb,var(--basalt-good,#2f9e62) 42%,transparent);text-decoration:underline dashed;text-decoration-thickness:2px;text-underline-offset:3px}' +
        'img[data-factory-change]{outline:3px dashed var(--basalt-good,#2f9e62);outline-offset:3px}'
      document.head.appendChild(changeStyle)
    }
    for (const picture of outlined) picture.removeAttribute('data-factory-change')
    outlined = []
    const idx = index()
    const passages = []
    const current = []
    let reach = null
    for (const item of data.items) {
      const picture = Number.isInteger(item?.picture) ? document.body.querySelectorAll('img')[item.picture] : null
      if (picture) {
        picture.setAttribute('data-factory-change', '')
        outlined.push(picture)
      }
      const anchor = anchorOfMessage(item)
      const range = anchor ? rangeOf(idx, anchor) : null
      if (range && !picture && item.kind !== 'removed') (item.n === data.current ? current : passages).push(range)
      if (item.n === data.current) reach = picture || range?.startContainer.parentElement
    }
    if (window.CSS && CSS.highlights && typeof Highlight !== 'undefined') {
      CSS.highlights.set('factory-change', new Highlight(...passages))
      CSS.highlights.set('factory-change-current', new Highlight(...current))
    }
    if (data.scroll && reach) reach.scrollIntoView({ block: 'center', behavior: 'smooth' })
  })

  window.addEventListener('message', (event) => {
    if (event.source !== parent) return
    const data = event.data
    if (data?.type !== 'factory.goto' || !Number.isInteger(data.index)) return
    const heading = headingElements()[data.index]
    if (heading) heading.scrollIntoView({ block: 'start', behavior: 'smooth' })
  })

  parent.postMessage({ type: 'factory.ready' }, '*')
  parent.postMessage(
    {
      type: 'factory.headings',
      items: headingElements()
        .slice(0, 500)
        .map((h) => ({ level: Number(h.tagName.charAt(1)), text: norm(h.textContent || '').slice(0, 300) })),
    },
    '*',
  )
  section()
})()
