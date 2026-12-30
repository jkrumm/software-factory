/**
 * `factory about render`: what a checkout's `about` record writes into the checkout. Pure: the CLI reads the checkout
 * (`project.yaml`, README, the workflow names, the package files) and the shown siblings' records and hands them here; this
 * returns the differences and the files as they should read. The README block sits between two marker lines; the npm
 * package files get `description`, `homepage` and `keywords` in place.
 */
import { ciWorkflowAmong } from './landing.ts'
import { type AboutCheckout, type AboutEntry, githubRepoOf, licenceOf } from './about-list.ts'
import { parseProject, type ProjectFile } from './project-file.ts'

const ABOUT_START = '<!-- about:start -->'
const ABOUT_END = '<!-- about:end -->'
/** The workflow file of the weekly dependency scan, which gets a badge beside the CI one. */
const SCAN_WORKFLOW = 'security.yml'

type About = NonNullable<ProjectFile['about']>

export interface AboutRenderInput {
  /** the checkout as `about list` reads it; `dir` is the project's name */
  checkout: AboutCheckout
  /** the file names of `.github/workflows` */
  workflows: readonly string[]
  /** the records of the shown projects, for the names `uses` gives */
  siblings: readonly AboutEntry[]
  /** README.md as it is; undefined when the checkout has none */
  readme: string | undefined
  /** every package.json of the checkout, by path from its root */
  packageFiles: readonly { path: string; text: string }[]
}

/** One place where the checkout differs from what the record writes. */
export interface AboutDifference {
  file: string
  message: string
}

export type AboutRenderResult =
  | { ok: true; differences: AboutDifference[]; files: { path: string; text: string }[] }
  | { ok: false; problems: string[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const link = (label: string, url: string): string => `[${label}](${url})`

/** A list in words: `A`, `A and B`, `A, B and C`. */
const inWords = (items: readonly string[]): string =>
  items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`

const ownerOf = (repo: string | null): string | null =>
  /^https:\/\/github\.com\/([^/]+)\//.exec(repo ?? '')?.[1] ?? null

function badgesOf(about: About, input: AboutRenderInput, repo: string): string[] {
  const { checkout, workflows } = input
  const [owner, name] = repo.replace('https://github.com/', '').split('/')
  const badges: string[] = []
  const document = checkout.document as { ciWorkflow?: unknown } | undefined
  const named = typeof document?.ciWorkflow === 'string' ? document.ciWorkflow : undefined
  const ci = ciWorkflowAmong(workflows, named)
  const workflowBadge = (label: string, file: string) =>
    badges.push(`[![${label}](${repo}/actions/workflows/${file}/badge.svg)](${repo}/actions/workflows/${file})`)
  if (workflows.includes(ci)) workflowBadge('CI', ci)
  if (SCAN_WORKFLOW !== ci && workflows.includes(SCAN_WORKFLOW)) workflowBadge('Scan', SCAN_WORKFLOW)
  for (const pkg of about.packages ?? []) {
    if (pkg.registry === 'npm') {
      badges.push(`[![npm](https://img.shields.io/npm/v/${pkg.name})](https://www.npmjs.com/package/${pkg.name})`)
    } else if (pkg.registry === 'brew' && !pkg.name.includes('/')) {
      badges.push(`[![Homebrew](https://img.shields.io/homebrew/v/${pkg.name})](${repo})`)
    } else {
      // ghcr, and a brew name with a slash: a tap, which shields.io's Homebrew badges do not know.
      badges.push(`[![Release](https://img.shields.io/github/v/release/${owner}/${name})](${repo}/releases)`)
    }
  }
  if (checkout.licenceText !== undefined && licenceOf(checkout.licenceText) !== null) {
    badges.push(`[![Licence](https://img.shields.io/github/license/${owner}/${name})](${repo})`)
  }
  // A tap and an image of one record give the same release badge.
  return [...new Set(badges)]
}

/** The block as it should stand between the markers, markers included, with no trailing newline. */
function blockOf(
  about: About,
  input: AboutRenderInput,
  repo: string | null,
  ownOwner: string | null,
): string | string[] {
  const parts = [`# ${about.title}`, about.line]
  if (repo !== null) {
    const badges = badgesOf(about, input, repo)
    if (badges.length > 0) parts.push(badges.join(' '))
  }
  const links = [
    ...(about.site ? [link('Website', about.site)] : []),
    ...(about.docs ? [link('Docs', about.docs)] : []),
    ...(repo !== null ? [link('GitHub', repo)] : []),
  ]
  if (links.length > 0) parts.push(links.join(' · '))
  const missing: string[] = []
  const names = about.uses.flatMap((id) => {
    const sibling = input.siblings.find((entry) => entry.id === id)
    if (!sibling) {
      missing.push(`about.uses "${id}" is no shown project`)
      return []
    }
    const sameOwner = ownOwner !== null && ownerOf(sibling.repo) === ownOwner
    const url = sibling.site ?? (sameOwner ? sibling.repo : null)
    return [url === null ? sibling.title : link(sibling.title, url)]
  })
  if (missing.length > 0) return missing
  if (names.length > 0) parts.push(`Built with ${inWords(names)}.`)
  return [ABOUT_START, parts.join('\n\n'), ABOUT_END].join('\n')
}

/** The README as it should read: the block replaced between its markers, or put on top when it has none. */
function readmeOf(
  readme: string | undefined,
  block: string,
): { text: string; same: boolean; missing: boolean } | string {
  if (readme === undefined) return { text: `${block}\n`, same: false, missing: true }
  const starts = [...readme.matchAll(/^<!-- about:start -->[ \t]*$/gm)]
  const ends = [...readme.matchAll(/^<!-- about:end -->[ \t]*$/gm)]
  if (starts.length === 0 && ends.length === 0) {
    return { text: readme === '' ? `${block}\n` : `${block}\n\n${readme}`, same: false, missing: true }
  }
  const [start] = starts
  const [end] = ends
  if (starts.length !== 1 || ends.length !== 1 || !start || !end || end.index < start.index) {
    return `README.md needs one ${ABOUT_START} line followed by one ${ABOUT_END} line`
  }
  const to = end.index + end[0].length
  const text = `${readme.slice(0, start.index)}${block}${readme.slice(to)}`
  return { text, same: text === readme, missing: false }
}

const segments = (path: string): number => path.split('/').length

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** `keywords` is a set: the formatter's package.json sort reorders it, so its order is no difference. */
const sameField = (key: string, held: unknown, wanted: unknown): boolean =>
  key === 'keywords' && Array.isArray(held) ? same([...new Set(held)].sort(), wanted) : same(held, wanted)

/** The package file with `wanted` set in place; a missing key goes after `version`. Undefined when nothing differs. */
function withFields(
  text: string,
  wanted: readonly [string, unknown][],
): { text: string; differences: string[] } | undefined {
  const data = JSON.parse(text) as Record<string, unknown>
  const differences = wanted.flatMap(([key, value]) => {
    if (!(key in data)) return [`${key} is missing, it should be ${JSON.stringify(value)}`]
    return sameField(key, data[key], value)
      ? []
      : [`${key} is ${JSON.stringify(data[key])}, it should be ${JSON.stringify(value)}`]
  })
  if (differences.length === 0) return undefined
  const values = new Map(wanted)
  const absent = wanted.filter(([key]) => !(key in data))
  const next: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(data)) {
    next[key] = values.has(key) ? values.get(key) : value
    if (key === 'version') for (const [add, added] of absent) next[add] = added
  }
  if (!('version' in data)) for (const [add, added] of absent) next[add] = added
  const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? '  '
  return { text: `${JSON.stringify(next, null, indent)}${text.endsWith('\n') ? '\n' : ''}`, differences }
}

function packageParts(
  about: About,
  repo: string | null,
  files: readonly { path: string; text: string }[],
): { differences: AboutDifference[]; files: { path: string; text: string }[]; problems: string[] } {
  const result = {
    differences: [] as AboutDifference[],
    files: [] as { path: string; text: string }[],
    problems: [] as string[],
  }
  const named = files.flatMap((file) => {
    try {
      const data: unknown = JSON.parse(file.text)
      return isRecord(data) && typeof data.name === 'string' ? [{ ...file, name: data.name }] : []
    } catch {
      return []
    }
  })
  const current = new Map<string, string>()
  const wanted: [string, unknown][] = [['description', about.line]]
  const homepage = about.site ?? repo
  if (homepage) wanted.push(['homepage', homepage])
  for (const pkg of (about.packages ?? []).filter((entry) => entry.registry === 'npm')) {
    const candidates = named
      .filter((file) => file.name === pkg.name)
      .sort((a, b) => segments(a.path) - segments(b.path))
    const [first, second] = candidates
    if (!first) {
      result.problems.push(`no package.json is named ${pkg.name}`)
      continue
    }
    if (second && segments(second.path) === segments(first.path)) {
      result.problems.push(
        `${first.path} and ${second.path} are both named ${pkg.name}: two package files of the same depth`,
      )
      continue
    }
    const hasKeywords = 'keywords' in (JSON.parse(first.text) as Record<string, unknown>)
    const fields: [string, unknown][] =
      about.topics.length > 0 || hasKeywords ? [...wanted, ['keywords', about.topics.toSorted()]] : wanted
    const changed = withFields(current.get(first.path) ?? first.text, fields)
    if (!changed) continue
    current.set(first.path, changed.text)
    for (const message of changed.differences) result.differences.push({ file: first.path, message })
  }
  result.files = [...current].map(([path, text]) => ({ path, text }))
  return result
}

/**
 * What the record of `checkout` writes, against what the checkout holds. Problems (exit 2): no `about` record, a record that
 * does not parse, a `uses` that is no shown project, a README with a lone marker, an npm package no file or two files of one
 * depth carry the name of.
 */
export function aboutRender(input: AboutRenderInput): AboutRenderResult {
  const { checkout } = input
  if (checkout.unparsed !== undefined) {
    return { ok: false, problems: [`project.yaml does not parse: ${checkout.unparsed}`] }
  }
  const parsed = parseProject(checkout.document, checkout.dir)
  if (!parsed.ok) return { ok: false, problems: [`project.yaml: ${parsed.message}`] }
  const about = parsed.project.about
  if (!about) return { ok: false, problems: ['project.yaml has no about record'] }

  const remoteRepo = checkout.remote === undefined ? null : githubRepoOf(checkout.remote)
  const repo = about.private ? null : remoteRepo
  const block = blockOf(about, input, repo, ownerOf(remoteRepo))
  if (Array.isArray(block)) return { ok: false, problems: block }
  const readme = readmeOf(input.readme, block)
  if (typeof readme === 'string') return { ok: false, problems: [readme] }
  const packages = packageParts(about, repo, input.packageFiles)
  if (packages.problems.length > 0) return { ok: false, problems: packages.problems }

  const differences: AboutDifference[] = []
  const files: { path: string; text: string }[] = []
  if (!readme.same) {
    differences.push({
      file: 'README.md',
      message: readme.missing
        ? `no ${ABOUT_START} and ${ABOUT_END} lines: the block goes on top`
        : `the block between ${ABOUT_START} and ${ABOUT_END} differs from the record`,
    })
    files.push({ path: 'README.md', text: readme.text })
  }
  differences.push(...packages.differences)
  files.push(...packages.files)
  return { ok: true, differences, files }
}
