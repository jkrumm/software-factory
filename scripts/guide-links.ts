#!/usr/bin/env bun
/**
 * The guide (`docs/guide/`) is one Markdown source for two renderings, github.com and the VitePress site. A page names a
 * file and never a line or a quoted block of code, so a code change does not force an edit of a chapter. This check holds
 * what ties a page to the tree, offline, against the tree it runs in (HEAD in CI):
 *
 * - every page opens with its `# H1` and uses no frontmatter, no `:::` container and no component tag (GitHub shows
 *   them as raw text);
 * - a relative link or image resolves to a file inside `docs/guide/`; a root-absolute link (`/x`) is refused, it
 *   breaks on GitHub;
 * - the `src` and `srcset` of a `<picture>` resolve to a file inside `docs/guide/` or `docs/pictures/`;
 * - a link into this repo on GitHub (`blob/` or `tree/`) points at `master`, never a commit, and the path exists;
 * - no link carries a line anchor (`#L12`, `#L3-L9`): it names the file.
 *
 * Run by `make check` and the guide workflow; exits 1 on a finding.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

export const REPO_URL = 'https://github.com/jkrumm/software-factory'
const GUIDE = 'docs/guide'
/** The pictures the README shows too: a page may show them, a link may not lead there. */
const PICTURES = 'docs/pictures'
const SKIP_DIRS = new Set(['node_modules', '.vitepress'])

export interface Finding {
  file: string
  line: number
  message: string
}

const LINK = /(!?)\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g
const LINE_ANCHOR = /#L\d+/
const IMAGE_SOURCE = /<(?:img|source)\b[^>]*?\bsrc(?:set)?="([^"]+)"/g

/** A code span: a backtick run, the text up to the same run. */
const CODE_SPAN = /(`+)[\s\S]*?\1/g

/** The text of a line outside inline code spans, so a link written as code is not a link. */
function stripInlineCode(line: string): string {
  return line.replace(CODE_SPAN, '')
}

/** What a link into this repo on GitHub names: its path at master, or 'unpinned' for a ref other than master. */
export function repoPath(url: string): { path: string } | 'unpinned' | null {
  const base = [`${REPO_URL}/blob/`, `${REPO_URL}/tree/`].find((prefix) => url.startsWith(prefix))
  if (base === undefined) return null
  const [pathPart = ''] = url.slice(base.length).split('#')
  const slash = pathPart.indexOf('/')
  const ref = slash === -1 ? pathPart : pathPart.slice(0, slash)
  if (ref !== 'master') return 'unpinned'
  return { path: slash === -1 ? '' : decodeURIComponent(pathPart.slice(slash + 1)) }
}

/** Every finding of one page. `file` is relative to the repo root; `exists` answers for a path relative to it. */
export function checkPage(file: string, text: string, exists: (path: string) => boolean): Finding[] {
  const findings: Finding[] = []
  const add = (line: number, message: string): void => {
    findings.push({ file, line, message })
  }
  const lines = text.split('\n')

  if (lines[0]?.trim() === '---') add(1, 'frontmatter: GitHub shows it as a table; the title is the # H1')
  const first = lines.findIndex((l) => l.trim() !== '')
  if (first === -1 || !lines[first]?.startsWith('# ')) add(first + 1, 'the page must open with its # H1')

  let fence: string | null = null
  lines.forEach((raw, i) => {
    const n = i + 1
    const opener = raw.match(/^\s*(```+|~~~+)/)
    if (opener?.[1]) {
      if (fence === null) fence = opener[1]
      else if (opener[1].startsWith(fence)) fence = null
      return
    }
    if (fence !== null) return
    if (/^\s*:::/.test(raw)) add(n, '`:::` container: GitHub shows it as text; use a GitHub alert (> [!NOTE])')
    if (/^\s*<[A-Z][\w.]*[\s/>]/.test(raw) || /^\s*<script\b/.test(raw))
      add(n, 'component tag: GitHub shows it as text')

    for (const [, target = ''] of stripInlineCode(raw).matchAll(IMAGE_SOURCE)) {
      if (/^[a-z]+:/i.test(target)) continue
      const path = relative('.', resolve(dirname(file), decodeURIComponent(target)))
      if (!path.startsWith(`${GUIDE}/`) && !path.startsWith(`${PICTURES}/`))
        add(n, `${target}: a picture comes from ${GUIDE}/ or ${PICTURES}/`)
      else if (!exists(path)) add(n, `${target}: no such file (${path})`)
    }

    for (const m of stripInlineCode(raw).matchAll(LINK)) {
      const target = m[2] ?? ''
      if (LINE_ANCHOR.test(target)) {
        add(n, `${target}: a line anchor goes stale; link the file`)
        continue
      }
      if (target.startsWith('#') || target.startsWith('mailto:')) continue
      if (target.startsWith('/')) {
        add(n, `${target}: a root-absolute link breaks on GitHub; link the file relatively`)
        continue
      }
      if (/^[a-z]+:/i.test(target)) {
        if (target.startsWith(`${REPO_URL}/`)) checkRepoLink(target, n)
        continue
      }
      const path = relative('.', resolve(dirname(file), decodeURIComponent(target.split('#')[0] ?? '')))
      if (!path.startsWith(`${GUIDE}/`)) add(n, `${target}: leaves ${GUIDE}/; link code with a link into master`)
      else if (!exists(path)) add(n, `${target}: no such file (${path})`)
    }
  })
  return findings

  function checkRepoLink(url: string, n: number): void {
    const link = repoPath(url)
    if (link === null) return
    if (link === 'unpinned') return add(n, `${url}: link master, a commit goes stale`)
    if (!exists(link.path)) add(n, `${url}: ${link.path} does not exist`)
  }
}

function git(args: string[]): { ok: boolean; out: string } {
  const proc = Bun.spawnSync(['git', ...args], { stdout: 'pipe', stderr: 'pipe' })
  return { ok: proc.exitCode === 0, out: proc.stdout.toString() }
}

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return SKIP_DIRS.has(name) ? [] : pages(path)
    return name.endsWith('.md') ? [path] : []
  })
}

if (import.meta.main) {
  const root = git(['rev-parse', '--show-toplevel']).out.trim()
  process.chdir(root)
  const files = pages(GUIDE)
  const findings = files.flatMap((f) => checkPage(f, readFileSync(f, 'utf8'), (p) => existsSync(p)))
  for (const f of findings) console.error(`${f.file}:${f.line}: ${f.message}`)
  if (findings.length > 0) {
    console.error(`guide-links: ${findings.length} finding(s) in ${files.length} page(s)`)
    process.exit(1)
  }
  console.error(`guide-links: ${files.length} page(s) clean`)
}
