/**
 * `factory about list`: the `about` record of every shown project as one typed list. Pure: the CLI reads the checkouts
 * (`project.yaml`, the git remote, the licence file, `.changes/`) and hands them here; the figures' numbers are fetched
 * there and read from their answers here. The zod array is the source of `schema/about.schema.json` and of
 * `factory about schema`.
 */
import { z } from 'zod'
import { AboutFigure, AboutPackage, parseProject, type ProjectFile } from './project-file.ts'

export const ABOUT_LICENCES = ['MIT', 'GPL-3.0', 'AGPL-3.0', 'Apache-2.0'] as const
export type AboutLicence = (typeof ABOUT_LICENCES)[number]

/** A figure of the record with its number: `value` and `text` are null where it was not fetched or the fetch failed. */
const AboutFigureEntry = AboutFigure.extend({
  value: z
    .number()
    .int()
    .nullable()
    .meta({ description: 'the number rounded down to the floor; null when not fetched' }),
  text: z
    .string()
    .nullable()
    .meta({ description: 'the number as shown: `20k` for a multiple of 1000, else the digits' }),
  why: z
    .string()
    .nullable()
    .meta({ description: 'why the number is null when its fetch failed; null when it was not fetched or read' }),
})

const Address = z.string().nullable()

export const AboutEntry = z.strictObject({
  id: z.string().meta({ description: "the project's name, its directory's" }),
  title: z.string().meta({ description: 'the display name' }),
  line: z.string().meta({ description: 'the short description' }),
  text: z.string().meta({ description: 'the long description' }),
  state: z.enum(['live', 'beta', 'building', 'personal']).meta({ description: 'how far it is' }),
  group: z.enum(['product', 'stack']).meta({ description: 'the group it is shown in' }),
  parent: Address.meta({ description: 'the id of the project it is shown under; null for none' }),
  site: Address.meta({ description: "the project's own site; null for none" }),
  docs: Address.meta({ description: 'its documentation, when that has an address of its own; null for none' }),
  packages: z.array(AboutPackage).meta({ description: 'the packages it publishes, the main one first' }),
  topics: z.array(z.string()).meta({ description: 'the topics for GitHub and the package keywords' }),
  uses: z.array(z.string()).meta({ description: 'the ids of the projects it is built with' }),
  usedBy: z
    .array(z.string())
    .meta({ description: 'the ids of the shown projects whose `uses` name it, in list order' }),
  facts: z.array(z.string()).meta({ description: 'three to five facts a visitor can check' }),
  figures: z.array(AboutFigureEntry).meta({ description: 'its live numbers; value and text are set by `--figures`' }),
  repo: Address.meta({
    description: 'the GitHub address of the repo; null when it is private or has no GitHub remote',
  }),
  licence: z
    .enum(ABOUT_LICENCES)
    .nullable()
    .meta({ description: 'the licence its LICENSE file names; null when none is judged' }),
  release: Address.meta({
    description:
      'the newest version of `.changes/`, else under `--figures` the latest version of the first npm package; null when neither gives one',
  }),
  releaseWhy: Address.meta({
    description: 'why the release is null when its npm lookup failed; null when no lookup was made',
  }),
})
export type AboutEntry = z.output<typeof AboutEntry>

export const AboutList = z.array(AboutEntry)

/** The JSON Schema of the list (draft-07), committed as `schema/about.schema.json`. */
export function aboutJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(AboutList, { io: 'output', target: 'draft-7', unrepresentable: 'any' })
}

/** `https://github.com/<owner>/<repo>` of a github.com remote (https or ssh), else null. */
export function githubRepoOf(remote: string): string | null {
  const match = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
    remote.trim(),
  )
  return match?.[1] && match[2] ? `https://github.com/${match[1]}/${match[2]}` : null
}

/** The licence the first lines of a LICENSE file name; any other text is not judged. */
export function licenceOf(text: string): AboutLicence | null {
  const top = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 20)
    .join('\n')
  if (/GNU AFFERO GENERAL PUBLIC LICENSE/i.test(top) && /Version 3\b/i.test(top)) return 'AGPL-3.0'
  if (/GNU GENERAL PUBLIC LICENSE/i.test(top) && /Version 3\b/i.test(top)) return 'GPL-3.0'
  if (/Apache License/i.test(top) && /Version 2\.0/i.test(top)) return 'Apache-2.0'
  if (/\bMIT License\b/i.test(top)) return 'MIT'
  return null
}

const VERSION_FILE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?\.md$/

interface Version {
  numbers: [number, number, number]
  pre: string | null
  text: string
}

const versionOf = (file: string): Version | null => {
  const match = VERSION_FILE.exec(file)
  if (!match) return null
  const numbers: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const pre = match[4] ?? null
  return { numbers, pre, text: `${numbers.join('.')}${pre === null ? '' : `-${pre}`}` }
}

/** Positive when `a` is the newer: by number, a release over its own pre-release. */
function compareVersions(a: Version, b: Version): number {
  for (const i of [0, 1, 2] as const) {
    const diff = a.numbers[i] - b.numbers[i]
    if (diff !== 0) return diff
  }
  if (a.pre === b.pre) return 0
  if (a.pre === null) return 1
  if (b.pre === null) return -1
  return a.pre.localeCompare(b.pre, 'en', { numeric: true })
}

/** The newest version named by a file of `.changes/` (`1.10.0.md` is newer than `1.9.0.md`), or null. */
export function newestRelease(files: readonly string[]): string | null {
  const versions = files.flatMap((file) => versionOf(file) ?? [])
  const newest = versions.reduce<Version | null>(
    (best, v) => (best === null || compareVersions(v, best) > 0 ? v : best),
    null,
  )
  return newest?.text ?? null
}

/** One checkout under a repo root, as the CLI read it. */
export interface AboutCheckout {
  /** the directory's name */
  dir: string
  /** the parsed `project.yaml`; undefined when there is none or it is no YAML */
  document: unknown
  /** why `project.yaml` is no YAML, when it is none and has an `about` key */
  unparsed?: string
  /** the `origin` URL; undefined when there is none */
  remote: string | undefined
  /** the text of the LICENSE file; undefined when there is none */
  licenceText: string | undefined
  /** the file names of `.changes/` */
  changes: readonly string[]
}

export type AboutListResult = { ok: true; entries: AboutEntry[] } | { ok: false; problems: string[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const byTitle = (a: AboutEntry, b: AboutEntry): number =>
  a.title.toLowerCase().localeCompare(b.title.toLowerCase(), 'en') || a.id.localeCompare(b.id, 'en')

/**
 * The list: each shown project of `checkouts`, product before stack, then by title. A project.yaml that does not parse is
 * skipped unless it has an `about` key; a work project is never listed; `parent` and `uses` must name a shown record.
 */
export function aboutList(checkouts: readonly AboutCheckout[]): AboutListResult {
  const problems: string[] = []
  const shown: { project: ProjectFile; checkout: AboutCheckout }[] = []
  for (const checkout of checkouts) {
    const { document } = checkout
    if (checkout.unparsed !== undefined) {
      problems.push(`${checkout.dir}: project.yaml does not parse: ${checkout.unparsed}`)
      continue
    }
    if (!isRecord(document) || document.work === true || !('about' in document)) continue
    const parsed = parseProject(document, checkout.dir)
    if (!parsed.ok) {
      problems.push(`${checkout.dir}: ${parsed.message}`)
      continue
    }
    if (parsed.project.about?.show === true) shown.push({ project: parsed.project, checkout })
  }
  const ids = new Set(shown.map(({ project }) => project.name))
  for (const { project } of shown) {
    const about = project.about
    if (about?.parent !== undefined && !ids.has(about.parent)) {
      problems.push(`${project.name}: about.parent "${about.parent}" is no shown project`)
    }
    about?.uses.forEach((name, i) => {
      if (!ids.has(name)) problems.push(`${project.name}: about.uses[${i}] "${name}" is no shown project`)
    })
  }
  if (problems.length > 0) return { ok: false, problems }

  const entries = shown.flatMap(({ project, checkout }): AboutEntry[] => {
    const about = project.about
    if (!about) return []
    const remote = checkout.remote === undefined ? null : githubRepoOf(checkout.remote)
    return [
      {
        id: project.name,
        title: about.title,
        line: about.line,
        text: about.text,
        state: about.state,
        group: about.group,
        parent: about.parent ?? null,
        site: about.site ?? null,
        docs: about.docs ?? null,
        packages: about.packages ?? [],
        topics: about.topics,
        uses: about.uses,
        usedBy: [],
        facts: about.facts,
        figures: (about.figures ?? []).map((figure) => ({ ...figure, value: null, text: null, why: null })),
        repo: about.private ? null : remote,
        licence: checkout.licenceText === undefined ? null : licenceOf(checkout.licenceText),
        release: newestRelease(checkout.changes),
        releaseWhy: null,
      },
    ]
  })
  entries.sort((a, b) => Number(b.group === 'product') - Number(a.group === 'product') || byTitle(a, b))
  return {
    ok: true,
    entries: entries.map((entry) => ({
      ...entry,
      usedBy: entries.filter((e) => e.uses.includes(entry.id)).map((e) => e.id),
    })),
  }
}

/** The number at a dot path of a JSON answer (`data.0.count`), rounded down to a multiple of `floor`; null when it is no number. */
export function figureValue(answer: unknown, path: string, floor: number): number | null {
  let at: unknown = answer
  for (const key of path.split('.')) {
    if (Array.isArray(at)) at = /^\d+$/.test(key) ? at[Number(key)] : undefined
    else if (isRecord(at)) at = at[key]
    else return null
  }
  if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) return null
  return Math.floor(at / floor) * floor
}

/** A figure's number as shown: `20k` for a multiple of 1000, else the digits. */
export const figureText = (value: number): string =>
  value > 0 && value % 1000 === 0 ? `${value / 1000}k` : String(value)
