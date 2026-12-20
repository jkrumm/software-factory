import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { type Outcome, clean, finding, found } from './finding.ts'

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/
export const INLINE_CODE = /(`+)[^`]*?\1/g
const LINK = /!?\[[^\]]*\]\(\s*(<[^>]*>|(?:[^()\s]|\([^()\s]*\))+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g
const CONSUMER_ROOT = /^(?:\.\/)?node_modules\//
// Indent-aware: a fence inside a list item sits past three spaces. A closer sits at most three past its opener and
// carries no info string (CommonMark): a ```js line inside a fence is code, not a closer.
const FENCE = /^(\s*)(`{3,}|~{3,})(.*)/
const CLOSE_INDENT = 3

export interface BrokenLink {
  line: number
  target: string
}

/** The relative targets of the inline links in `text`, outside fenced code and inline code spans, with their line. */
function linkTargets(text: string): BrokenLink[] {
  const targets: BrokenLink[] = []
  let fence: { char: string; length: number; indent: number } | undefined
  text.split('\n').forEach((raw, index) => {
    const match = FENCE.exec(raw)
    if (match) {
      const indent = (match[1] ?? '').length
      const run = match[2] ?? ''
      const info = (match[3] ?? '').trim()
      if (!fence) fence = { char: run.charAt(0), length: run.length, indent }
      else if (
        run.charAt(0) === fence.char &&
        run.length >= fence.length &&
        indent - fence.indent <= CLOSE_INDENT &&
        !info
      )
        fence = undefined
      return
    }
    if (fence) return
    for (const match of raw.replace(INLINE_CODE, (code) => ' '.repeat(code.length)).matchAll(LINK)) {
      const target = (match[1] ?? '').replace(/^<|>$/g, '')
      if (target) targets.push({ line: index + 1, target })
    }
  })
  return targets
}

function pathOf(target: string): string | undefined {
  if (SCHEME.test(target) || target.startsWith('#') || target.startsWith('/')) return undefined
  const bare = target.split('#')[0]?.split('?')[0] ?? ''
  if (!bare) return undefined
  // A consumer-root path in a doc shipped to consumers: it resolves in their install, never in this checkout.
  if (CONSUMER_ROOT.test(bare)) return undefined
  try {
    return decodeURIComponent(bare)
  } catch {
    return bare
  }
}

/** Links in `text`, the file at `file` (relative to `root`), whose target is not in the checkout. */
export function brokenLinks(root: string, file: string, text: string): BrokenLink[] {
  return linkTargets(text).filter(({ target }) => {
    const path = pathOf(target)
    if (path === undefined) return false
    const resolved = join(root, dirname(file), path)
    return relative(root, resolved).startsWith('..') || !existsSync(resolved)
  })
}

/** Every inline link of the living documents points at something that is in the checkout. */
export async function linksProbe(path: string, docs: string[]): Promise<Outcome> {
  const findings = []
  for (const file of docs) {
    const text = await readFile(join(path, file), 'utf8').catch(() => '')
    const broken = brokenLinks(path, file, text)
    if (!broken.length) continue
    findings.push(
      finding(
        'links',
        `links:${file}`,
        `Hygiene: broken links in ${file}`,
        broken.map((b) => `${b.line}: ${b.target}`),
        broken.length,
      ),
    )
  }
  const detail = `${docs.length} documents`
  return findings.length ? found(detail, findings) : clean(detail)
}
