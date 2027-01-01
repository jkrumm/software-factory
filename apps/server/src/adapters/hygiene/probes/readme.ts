import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, posix } from 'node:path'
import { type AboutLicence, licenceOf } from '@software-factory/contract'
import { gitOut, gitTry, type Tools } from '../git.ts'
import { type Outcome, clean, finding, found, skipped, unjudging } from './finding.ts'
import { type AboutLookup, githubAbout, hasAboutRecord } from './about-lookup.ts'
import { githubRepoOf } from './github-repo.ts'

// Indent-aware: a fence under a list item sits past three spaces; a closer sits at most three past its opener (CommonMark).
const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)(.*)$/
const CLOSE_INDENT = 3
const SHELL_LANGS = new Set(['sh', 'bash', 'console', 'shell', 'zsh'])
const INLINE_CODE = /(`+)([^`]+?)\1/g
const BUN_BUILTINS = new Set([
  'install',
  'i',
  'add',
  'a',
  'remove',
  'rm',
  'update',
  'upgrade',
  'link',
  'unlink',
  'pm',
  'build',
  'test',
  'run',
  'x',
  'init',
  'create',
  'repl',
  'outdated',
  'audit',
  'publish',
  'patch',
  'exec',
  'completions',
  'help',
  'info',
  'why',
  'ci',
  'pack',
  'check',
  'lint',
  'fmt',
])
const FILE_EXTENSIONS = /\.(?:ts|tsx|js|jsx|mjs|cjs|md|sh|json|ya?ml|sql|toml|css|html|plist|swift|py|rs)$/
const SKIP_ROOTS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'tmp',
  'var',
  'etc',
  'usr',
  'opt',
  'home',
  'dev',
  'proc',
])

export type Claim = { kind: 'make' | 'script' | 'file' | 'path'; line: number; value: string }

/** Frozen records: a README under one of these directories describes a past state on purpose. */
const FROZEN_DIRS = new Set(['evidence', 'archive', 'archives', 'history'])
/** A paragraph that talks about another repository (a phrase, or the name of a directory beside this repo): what it names is not expected in this checkout. */
const FOREIGN = /\b(?:not in this repo|other repos?|another repo(?:sitory)?|elsewhere|lives in)\b/i

/** The words of one command: a leading `$ ` prompt and `VAR=x` assignments dropped. */
function words(segment: string): string[] {
  const parts = segment
    .trim()
    .replace(/^\$\s+/, '')
    .split(/\s+/)
  while (parts.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(parts[0] ?? '')) parts.shift()
  return parts
}

const isTarget = (word: string): boolean => /^[a-z][\w.-]*$/.test(word)

/** What a shell command (`&&`, `;`, `|` separated) claims exists: Make targets, package scripts, script files. */
export function commandClaims(command: string, line: number): Claim[] {
  const claims: Claim[] = []
  for (const segment of command.split(/&&|\|\||;|\|/)) {
    const [cmd, ...args] = words(segment)
    if (cmd === 'make') {
      if (args.some((a) => a === '-C' || a === '-f' || a.startsWith('--directory') || a.startsWith('--file'))) continue
      const target = args.find((a) => !a.startsWith('-'))
      if (target && isTarget(target)) claims.push({ kind: 'make', line, value: target })
      continue
    }
    if (cmd !== 'bun' && cmd !== 'npm' && cmd !== 'pnpm' && cmd !== 'yarn') continue
    const explicitRun = args[0] === 'run' || args[0] === 'run-script'
    const first = explicitRun ? args[1] : cmd === 'bun' ? args[0] : undefined
    if (!first || first.startsWith('-') || /[<$*{]/.test(first)) continue
    if (args.some((a) => a.startsWith('--filter') || a.startsWith('--cwd') || a === '-w' || a === '--workspace'))
      continue
    if (!explicitRun && BUN_BUILTINS.has(first)) continue
    if (first.includes('/') || /\.[cm]?[jt]sx?$/.test(first)) {
      if (!first.startsWith('/') && !first.startsWith('~'))
        claims.push({ kind: 'file', line, value: first.replace(/^\.\//, '') })
    } else if (/^[A-Za-z][\w:.-]*$/.test(first)) claims.push({ kind: 'script', line, value: first })
  }
  return claims
}

/** A code span that is exactly one repo path: has a `/`, no glob, placeholder, variable, URL, `~` or absolute start. */
export function pathClaim(span: string): string | undefined {
  const token = span.trim().replace(/:\d+(?::\d+)?$/, '')
  if (!token || /\s/.test(token) || !token.includes('/')) return undefined
  if (
    /[*?[\]{}<>$~\\|=,;'"()@#%!]/.test(token) ||
    token.includes('://') ||
    token.startsWith('/') ||
    token.includes('..')
  )
    return undefined
  const normal = token.replace(/^\.\//, '')
  const segments = normal.split('/').filter(Boolean)
  const [root = ''] = segments
  if (SKIP_ROOTS.has(root) || /^[\w-]+\.[a-z]{2,}$/i.test(root)) return undefined
  if (segments.some((s) => !/^[\w.@+-]+$/.test(s))) return undefined
  if (!normal.endsWith('/') && !FILE_EXTENSIONS.test(segments.at(-1) ?? '')) return undefined
  return normal
}

const escape = (name: string): string => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A name of a directory beside the repo, as a whole word (hyphen and path characters do not end it); names under 4 characters are too common to mean a repo. */
function siblingPattern(siblings: string[]): RegExp | undefined {
  const names = siblings.filter((n) => n.length >= 4 && /^[\w.-]+$/.test(n)).map(escape)
  return names.length ? new RegExp(`(?<![\\w./-])(?:${names.join('|')})(?![\\w-])`) : undefined
}

/** The main checkout of the repo `path` belongs to (a throwaway worktree's is the project's own directory). */
export async function mainCheckoutOf(tools: Tools, path: string): Promise<string | undefined> {
  const common = (await gitTry(tools, path, ['rev-parse', '--path-format=absolute', '--git-common-dir']))?.trim()
  if (!common) return undefined
  return basename(common) === '.git' ? dirname(common) : common
}

/** The names of the directories next to the main checkout of the repo (the checkout itself excluded). */
export async function siblingNames(tools: Tools, path: string): Promise<string[]> {
  const main = await mainCheckoutOf(tools, path)
  if (!main) return []
  try {
    return readdirSync(dirname(main)).filter((n) => !n.startsWith('.') && n !== basename(main))
  } catch {
    return []
  }
}

/** The lines of paragraphs (blank-line separated, outside fences) that talk about another repository. */
function foreignLines(lines: string[], siblings: RegExp | undefined): Set<number> {
  const out = new Set<number>()
  let paragraph: number[] = []
  let fence: { mark: string; indent: number } | undefined
  const flush = () => {
    if (paragraph.some((n) => FOREIGN.test(lines[n - 1] ?? '') || siblings?.test(lines[n - 1] ?? '')))
      for (const n of paragraph) out.add(n)
    paragraph = []
  }
  lines.forEach((raw, index) => {
    const opening = FENCE.exec(raw)
    if (opening) {
      flush()
      const mark = opening[2] ?? '```'
      const indent = (opening[1] ?? '').length
      if (!fence) fence = { mark, indent }
      else if (
        mark[0] === fence.mark[0] &&
        mark.length >= fence.mark.length &&
        !opening[3] &&
        !opening[4] &&
        indent - fence.indent <= CLOSE_INDENT
      )
        fence = undefined
      return
    }
    if (fence) return
    if (!raw.trim()) flush()
    else paragraph.push(index + 1)
  })
  flush()
  return out
}

/** The claims of a README: code spans and `sh`/`bash`/`console` fences, outside blocks marked as examples or output. */
export function readmeClaims(text: string, siblings: string[] = []): Claim[] {
  const claims: Claim[] = []
  const lines = text.split('\n')
  const foreign = foreignLines(lines, siblingPattern(siblings))
  let fence: { mark: string; shell: boolean; indent: number } | undefined
  lines.forEach((raw, index) => {
    const line = index + 1
    if (foreign.has(line)) return
    const opening = FENCE.exec(raw)
    if (opening) {
      const mark = opening[2] ?? '```'
      const indent = (opening[1] ?? '').length
      if (!fence) {
        const lang = (opening[3] ?? '').toLowerCase()
        const marked = /example|output/i.test(opening[4] ?? '')
        fence = { mark, indent, shell: SHELL_LANGS.has(lang) && !marked }
      } else if (
        mark[0] === fence.mark[0] &&
        mark.length >= fence.mark.length &&
        !opening[3] &&
        !opening[4] &&
        indent - fence.indent <= CLOSE_INDENT
      )
        fence = undefined
      return
    }
    if (fence) {
      const command = raw.trim()
      if (!fence.shell || !command || command.startsWith('#')) return
      claims.push(...commandClaims(command, line))
      return
    }
    for (const match of raw.matchAll(INLINE_CODE)) {
      const span = (match[2] ?? '').trim()
      if (/^(?:make|bun|npm|pnpm|yarn)\s/.test(span)) {
        claims.push(...commandClaims(span, line))
        continue
      }
      // `Other's `docs/x.md``: a path of somebody else's project.
      if (/['\u2019]s\s*$/.test(`${lines[index - 1] ?? ''} ${raw.slice(0, match.index)}`)) continue
      const path = pathClaim(span)
      if (path) claims.push({ kind: 'path', line, value: path })
    }
  })
  return claims
}

/** The words of a prerequisite list, an order-only `|` apart; a `$(...)` or `${...}` group is one word, whatever spaces it holds. */
function prerequisiteWords(list: string): string[] {
  const out: string[] = []
  let word = ''
  let depth = 0
  for (const char of list) {
    if (char === '(' || char === '{') depth++
    else if ((char === ')' || char === '}') && depth > 0) depth--
    if (depth === 0 && /[\s|]/.test(char)) {
      if (word) out.push(word)
      word = ''
    } else word += char
  }
  if (word) out.push(word)
  return out
}

/** A target's rules together: what it lists as prerequisites (order-only ones too) and whether any of them has a recipe. */
export interface MakeRule {
  prerequisites: string[]
  recipe: boolean
}

/**
 * The targets a Makefile defines as rules, each with its `rules` entry. `.PHONY` and other special targets, assignments,
 * recipes and patterns do not count. A prerequisite written as a variable is kept as written (it holds `$`).
 */
export function makeTargets(makefile: string): {
  targets: Set<string>
  includes: boolean
  rules: Map<string, MakeRule>
} {
  const rules = new Map<string, MakeRule>()
  let includes = false
  const lines = makefile.replace(/\\\r?\n/g, ' ').split('\n')
  for (const [index, raw] of lines.entries()) {
    if (/^[-s]?include\s/.test(raw)) includes = true
    if (!raw || /^[\t #]/.test(raw) || /^[\w.-]+\s*[:+?!]?=/.test(raw)) continue
    const rule = /^([^\s:=#][^:=#]*?)\s*::?(?!=)([^#]*)/.exec(raw)
    if (!rule) continue
    const [deps = '', ...inline] = (rule[2] ?? '').split(';')
    const prerequisites = prerequisiteWords(deps)
    const next = lines.slice(index + 1).find((later) => later.trim() !== '' && !later.startsWith('#'))
    const recipe = inline.length > 0 || next?.startsWith('\t') === true
    for (const name of (rule[1] ?? '').split(/\s+/)) {
      if (!name || name.startsWith('.') || /[%$()]/.test(name)) continue
      const known = rules.get(name)
      rules.set(name, {
        prerequisites: [...(known?.prerequisites ?? []), ...prerequisites],
        recipe: recipe || known?.recipe === true,
      })
    }
  }
  return { targets: new Set(rules.keys()), includes, rules }
}

const readText = (root: string, file: string): string | undefined => {
  try {
    return readFileSync(join(root, file), 'utf8')
  } catch {
    return undefined
  }
}

/** `dir` and each parent up to the root (`''`). */
function ancestors(dir: string): string[] {
  const out: string[] = []
  for (let d = dir; d && d !== '.'; d = posix.dirname(d)) out.push(d)
  out.push('')
  return out
}

function packageScripts(root: string, file: string): Set<string> | undefined {
  const text = readText(root, file)
  if (text === undefined) return undefined
  try {
    return new Set(Object.keys((JSON.parse(text) as { scripts?: Record<string, unknown> } | null)?.scripts ?? {}))
  } catch {
    return undefined
  }
}

/** The Makefile a generator copies into every project it makes from a `templates/` directory. */
const SHARED_TEMPLATE_MAKEFILE = /(?:^|\/)templates\/shared\/Makefile$/

/** The lines of each heading's section, as one text per line; a `#` inside a fence is no heading. */
function sections(text: string): string[] {
  const lines = text.split('\n')
  const out: string[] = []
  let start = 0
  let mark: string | undefined
  const close = (end: number) => {
    const section = lines.slice(start, end).join('\n')
    for (let i = start; i < end; i++) out[i] = section
    start = end
  }
  lines.forEach((raw, index) => {
    const fence = FENCE.exec(raw)?.[2]
    if (fence) {
      if (!mark) mark = fence
      else if (fence[0] === mark[0] && fence.length >= mark.length) mark = undefined
    } else if (!mark && /^#{1,6}\s/.test(raw)) close(index)
  })
  close(lines.length)
  return out
}

/**
 * The generator Makefiles a README speaks of in one `section`, besides its own: a README inside the templates directory
 * always, one above it only where the section names the templates or a tracked script beside them (the generator).
 */
function templateMakefiles(tracked: string[], readme: string, section: string): string[] {
  const above = posix.dirname(readme) === '.' ? '' : `${posix.dirname(readme)}/`
  return tracked.filter((makefile) => {
    if (!SHARED_TEMPLATE_MAKEFILE.test(makefile)) return false
    const templates = posix.dirname(posix.dirname(makefile))
    if (readme.startsWith(`${templates}/`)) return true
    const parent = posix.dirname(templates)
    const beside = parent === '.' ? '' : `${parent}/`
    if (!beside.startsWith(above)) return false
    const generators = tracked.filter((f) => posix.dirname(f) === parent && /\.(?:ts|js|mjs|sh|py)$/.test(f))
    // Both ways to write each: from the README's directory and from the root.
    const names = [`${templates}/`, ...generators].flatMap((name) => [name, name.slice(above.length)])
    // A directory name is followed by anything under it; a script name ends there.
    const patterns = names.map((name) => (name.endsWith('/') ? escape(name) : `${escape(name)}(?![\\w-])`))
    return new RegExp(`(?<![\\w./-])(?:${patterns.join('|')})`).test(section)
  })
}

/** The README's claims the repo contradicts, as `line: what`. Looks in the README's directory and each parent. */
async function missing(
  tools: Tools,
  root: string,
  readme: string,
  text: string,
  siblings: string[],
  tracked: string[],
): Promise<string[]> {
  const inSection = sections(text)
  const dirs = ancestors(posix.dirname(readme) === '.' ? '' : posix.dirname(readme))
  const out: string[] = []
  const seen = new Set<string>()
  for (const claim of readmeClaims(text, siblings)) {
    const mark = `${claim.kind}:${claim.value}`
    if (seen.has(mark)) continue
    // A make target is judged per section, so only a reported one is done with.
    if (claim.kind !== 'make') seen.add(mark)
    if (claim.kind === 'make') {
      const own = dirs.map((d) => readText(root, posix.join(d, 'Makefile'))).filter((m) => m !== undefined)
      const copied = templateMakefiles(tracked, readme, inSection[claim.line - 1] ?? '')
        .map((file) => readText(root, file))
        .filter((m) => m !== undefined)
      const makefiles = [...own, ...copied]
      if (!makefiles.length) continue
      if (
        own.map(makeTargets).some((m) => m.includes) ||
        makefiles.map(makeTargets).some((m) => m.targets.has(claim.value))
      )
        continue
      seen.add(mark)
      out.push(`${claim.line}: make ${claim.value} (no such target)`)
    } else if (claim.kind === 'script') {
      const scripts = dirs
        .map((d) => packageScripts(root, posix.join(d, 'package.json')))
        .filter((s) => s !== undefined)
      if (!scripts.length || scripts.some((s) => s.has(claim.value))) continue
      out.push(`${claim.line}: script ${claim.value} (not in package.json)`)
    } else {
      const [top = ''] = claim.value.split('/')
      if (!dirs.some((d) => existsSync(join(root, d, top)))) continue
      const candidates = dirs.map((d) => posix.join(d, claim.value))
      if (candidates.some((c) => existsSync(join(root, c)))) continue
      if ((await gitTry(tools, root, ['check-ignore', '-q', '--', ...candidates])) !== undefined) continue
      out.push(`${claim.line}: ${claim.value} (not in the repo)`)
    }
  }
  return out
}

const FRONT_DOOR_FILES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'COPYING']
const IMAGE = /!\[[^\]]*\]\(([^)\s]*)|<img\b[^>]*?\bsrc\s*=\s*["']([^"']*)|<picture\b/gi
const COMMAND_SPAN = /^(?:make|bun)\s/
/** An image that is a badge (shields, a status badge), not a picture of the product. */
const BADGE = /img\.shields\.io|badgen\.net|badge\.svg|\/badges?\/|badge\.fury\.io|codecov\.io\/.*graph\/badge/i

export type Licence = Exclude<AboutLicence, 'AGPL-3.0'>

/** The licence a badge's text names (its alt text and its address, decoded), if it is one of the three judged. */
export function badgeLicence(text: string): Licence | undefined {
  let decoded = text
  try {
    decoded = decodeURIComponent(text)
  } catch {
    // a stray % stays as written
  }
  const words = decoded.toLowerCase().replace(/[^a-z0-9.]+/g, ' ')
  if (/\bapache\b/.test(words)) return 'Apache-2.0'
  if (/\bgpl(?:v?3(?:\.0)?\b| 3\b)/.test(words) || /\bgnu gpl 3\b/.test(words)) return 'GPL-3.0'
  if (/\bmit\b/.test(words)) return 'MIT'
  return undefined
}

/** The words the author put in a shields address: a `/badge/<label>-<message>` path, or the `label` and `message` of `/static/v1`; any other badge shows what a service says. */
function writtenOf(target: string): string {
  const path = /shields\.io\/badge\/([^?]*)/i.exec(target)?.[1]
  if (path !== undefined) return path
  if (!/shields\.io\/static\/v1\b/i.test(target)) return ''
  const query = new URLSearchParams(target.split('?')[1] ?? '')
  return `${query.get('label') ?? ''} ${query.get('message') ?? ''}`
}

interface Shape {
  /** the line of each image outside fences, badges apart */
  pictures: number[]
  /** the line of the first shell command: a line of a shell fence or an inline `make`/`bun` span */
  command?: number
  /** the licence badges: the line, and the licence each names */
  badges: { line: number; names: Licence }[]
  /** the words outside code */
  words: number
}

/** What the front door of a README shows: images, its first command, licence badges and its length. */
export function readmeShape(text: string): Shape {
  const shape: Shape = { pictures: [], badges: [], words: 0 }
  let fence: { mark: string; shell: boolean; indent: number } | undefined
  const prose: string[] = []
  text.split('\n').forEach((raw, index) => {
    const line = index + 1
    const opening = FENCE.exec(raw)
    if (opening) {
      const mark = opening[2] ?? '```'
      const indent = (opening[1] ?? '').length
      if (!fence) fence = { mark, indent, shell: SHELL_LANGS.has((opening[3] ?? '').toLowerCase()) }
      else if (
        mark[0] === fence.mark[0] &&
        mark.length >= fence.mark.length &&
        !opening[3] &&
        !opening[4] &&
        indent - fence.indent <= CLOSE_INDENT
      )
        fence = undefined
      return
    }
    if (fence) {
      const command = raw.trim()
      if (fence.shell && command && !command.startsWith('#') && shape.command === undefined) shape.command = line
      return
    }
    for (const match of raw.matchAll(IMAGE)) {
      const target = match[1] ?? match[2] ?? ''
      const alt =
        /^!\[([^\]]*)\]/.exec(match[0])?.[1] ?? /\balt\s*=\s*["']([^"']*)/i.exec(raw.slice(match.index))?.[1] ?? ''
      if (BADGE.test(target)) {
        // Only text the author wrote is judged: the alt text and a static `/badge/<label>` address. A `/github/license/<owner>/<repo>` badge shows what GitHub says, whatever the repo is called.
        const label = `${alt} ${writtenOf(target)}`
        const names =
          /licen[sc]e/i.test(`${alt} ${target}`) || /^\s*(?:MIT|GPL|Apache)\b/i.test(alt)
            ? badgeLicence(label)
            : undefined
        if (names && /shields\.io/i.test(target)) shape.badges.push({ line, names })
      } else shape.pictures.push(line)
    }
    for (const span of raw.matchAll(INLINE_CODE)) {
      if (shape.command === undefined && COMMAND_SPAN.test((span[2] ?? '').trim())) shape.command = line
    }
    prose.push(raw)
  })
  const bare = prose
    .join('\n')
    .replace(INLINE_CODE, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, ' $1 ')
    .replace(/https?:\/\/\S+/g, ' ')
  shape.words = bare.match(/[\p{L}\p{N}][\p{L}\p{N}'\u2019-]*/gu)?.length ?? 0
  return shape
}

export type { AboutLookup } from './about-lookup.ts'

export interface ReadmeOptions {
  /** `project.yaml` `hygiene.readme: sells`: the repo's README opens with a picture */
  sells?: boolean
  about?: AboutLookup
}

const LICENCE_FILE = (file: string): boolean => FRONT_DOOR_FILES.includes(file)

/** The lines a root README breaks on its front door: a licence badge against LICENSE, and, where the repo sells, no picture before the first command. */
function frontDoor(shape: Shape, licence: AboutLicence | undefined, sells: boolean): string[] {
  const lines: string[] = []
  for (const badge of shape.badges) {
    if (licence && badge.names !== licence)
      lines.push(`${badge.line}: the licence badge says ${badge.names}, LICENSE says ${licence}: change the badge`)
  }
  if (!sells) return lines
  const first = shape.pictures[0]
  if (first === undefined) {
    lines.push(
      shape.command === undefined
        ? '1: no image: add a screenshot or diagram of the product'
        : `${shape.command}: no image before the first command: add a screenshot or diagram above line ${shape.command}`,
    )
  } else if (shape.command !== undefined && first > shape.command) {
    lines.push(`${first}: the first image comes after the first command (line ${shape.command}): move it above`)
  }
  return lines
}

/**
 * Every command and path a tracked `README.md` names exists: Makefile targets, package scripts, script files, repo paths. The
 * root README is also read for its front door: a licence badge that contradicts LICENSE, an empty About line on a public GitHub
 * repo, and, with `sells`, a picture before the first command. The detail line gives the words outside code of each README.
 */
export async function readmeProbe(tools: Tools, path: string, options: ReadmeOptions = {}): Promise<Outcome> {
  const tracked = (await gitOut(tools, path, ['ls-files', '-z'])).split('\0')
  const readmes = tracked.filter(
    (f) => basename(f) === 'README.md' && !f.split('/').some((s) => s === 'node_modules' || FROZEN_DIRS.has(s)),
  )
  if (!readmes.length) return skipped('no README.md')
  const siblings = await siblingNames(tools, path)
  const findings = []
  const sizes: string[] = []
  let aboutUnjudged = false
  for (const readme of readmes) {
    const text = readText(path, readme)
    if (text === undefined) continue
    const lines = await missing(tools, path, readme, text, siblings, tracked)
    const shape = readmeShape(text)
    sizes.push(`${readme}: ${shape.words} words`)
    const front: string[] = []
    if (readme === 'README.md') {
      const licenceFile = tracked.find(LICENCE_FILE)
      const licence = licenceFile ? (licenceOf(readText(path, licenceFile) ?? '') ?? undefined) : undefined
      front.push(...frontDoor(shape, licence, options.sells === true))
      const remote = (await gitOut(tools, path, ['remote', 'get-url', 'origin']).catch(() => '')).trim()
      const repo = githubRepoOf(remote)
      // a repo with an about record has its About line judged by the `about` probe
      if (repo && !hasAboutRecord(path)) {
        const about = await (options.about ?? githubAbout)({ tools, path, slug: `${repo.owner}/${repo.repo}` }).catch(
          () => undefined,
        )
        if (!about) aboutUnjudged = true
        else if (!about.isPrivate && !about.description.trim())
          front.push('1: the GitHub About line is empty: set the repo description (gh repo edit --description)')
      }
    }
    const all = [...lines, ...front]
    if (!all.length) continue
    findings.push(
      finding(
        'readme',
        `readme:${readme}`,
        !front.length
          ? `Hygiene: README names things that do not exist in ${readme}`
          : lines.length
            ? `Hygiene: ${readme} names things that do not exist and breaks the README rules`
            : `Hygiene: ${readme} breaks the README rules`,
        all,
        all.length,
      ),
    )
  }
  const shown = sizes.length > 6 ? [...sizes.slice(0, 6), `${sizes.length - 6} more`] : sizes
  const notes = aboutUnjudged ? ' (About line not judged: GitHub did not answer)' : ''
  const detail = `${readmes.length} README files: ${shown.join(', ')}${notes}`
  const outcome = findings.length ? found(detail, findings) : clean(detail)
  return aboutUnjudged ? unjudging({ ...outcome, partlyRun: true }, ['readme:README.md']) : outcome
}
