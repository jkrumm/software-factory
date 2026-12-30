import { readdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { parseArgs } from 'node:util'
import {
  type AboutCheckout,
  type AboutEntry,
  aboutJsonSchema,
  aboutList,
  aboutRender,
  figureText,
  figureValue,
  repoRootsOf,
} from '@software-factory/contract'
import { parse as parseYaml } from 'yaml'
import { EXIT, usage } from './exit.ts'
import { sayInPassing } from './held.ts'
import type { Io } from './operation.ts'
import { capPlain, type Format, render } from './output.ts'

const FIGURE_TIMEOUT_MS = 10000
const LICENCE_FILES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'COPYING']

type Fetcher = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

const formatOf = (value: string | undefined): Format => {
  const format = value ?? 'plain'
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  return format
}

/** The flags of `about list`. */
export function parseAboutList(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: { format: { type: 'string' }, figures: { type: 'boolean' }, all: { type: 'boolean' } },
    allowPositionals: false,
  })
}

/** The flags of `about render`. */
export function parseAboutRender(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: { format: { type: 'string' }, write: { type: 'boolean' } },
    allowPositionals: false,
  })
}

/** The flags of `about schema`, which takes no argument. */
export function parseAboutSchema(argv: readonly string[]) {
  return parseArgs({ args: [...argv], options: { format: { type: 'string' } }, allowPositionals: false })
}

const textOf = (io: Io, path: string): Promise<string | undefined> => io.readFile(path).catch(() => undefined)

/** The `origin` URL in the text of a git config; undefined when it has none. */
function originOf(config: string | undefined): string | undefined {
  const section = /^\[remote "origin"\]\s*$([^[]*)/m.exec(config ?? '')
  return /^\s*url\s*=\s*(\S+)\s*$/m.exec(section?.[1] ?? '')?.[1]
}

async function checkoutOf(io: Io, root: string, dir: string): Promise<AboutCheckout | null> {
  const base = join(root, dir)
  const yaml = await textOf(io, join(base, 'project.yaml'))
  if (yaml === undefined) return null
  let document: unknown
  let unparsed: string | undefined
  try {
    document = parseYaml(yaml)
  } catch (error) {
    // a file that is no YAML is skipped, unless it has an `about` key: that record is not silently dropped
    if (/^about:/m.test(yaml)) unparsed = (error instanceof Error ? error.message : String(error)).split('\n')[0]
  }
  const licenceTexts = await Promise.all(LICENCE_FILES.map((file) => textOf(io, join(base, file))))
  return {
    dir,
    document,
    ...(unparsed === undefined ? {} : { unparsed }),
    remote: await remoteOf(io, base),
    licenceText: licenceTexts.find((text) => text !== undefined),
    changes: await readdir(join(base, '.changes')).catch(() => []),
  }
}

/** Every directory with a `project.yaml` under the repo roots; the first root that has a name keeps it. */
async function checkoutsOf(io: Io): Promise<AboutCheckout[]> {
  const found = new Map<string, AboutCheckout>()
  for (const root of repoRootsOf(io.env).filter((path) => isAbsolute(path))) {
    const dirs = (await readdir(root).catch(() => [])).sort()
    const checkouts = await Promise.all(dirs.filter((dir) => !found.has(dir)).map((dir) => checkoutOf(io, root, dir)))
    for (const checkout of checkouts) if (checkout && !found.has(checkout.dir)) found.set(checkout.dir, checkout)
  }
  return [...found.values()]
}

/** The answer of a url: its status, and its body read once however many figures share the url. */
type Answer = { ok: boolean; status: number; body: unknown }

/** One read of a url, its body included; a throw (timeout, network, a body that stalls or is not JSON) is tried once more, an answer with a status is final. */
async function fetchWithRetry(url: string, fetcher: Fetcher): Promise<Answer> {
  const once = async (): Promise<Answer> => {
    const response = await fetcher(url, { signal: AbortSignal.timeout(FIGURE_TIMEOUT_MS) })
    return { ok: response.ok, status: response.status, body: response.ok ? await response.json() : undefined }
  }
  try {
    return await once()
  } catch {
    return await once()
  }
}

/** Each figure's number from its url, rounded down to its floor; a failure leaves null and says why on stderr. */
async function withFigures(entries: AboutEntry[], io: Io, fetcher: Fetcher): Promise<AboutEntry[]> {
  const answers = new Map<string, Promise<Answer>>()
  const answerOf = (url: string): Promise<Answer> => {
    const known = answers.get(url)
    if (known !== undefined) return known
    const answer = fetchWithRetry(url, fetcher)
    answers.set(url, answer)
    return answer
  }
  return await Promise.all(
    entries.map(async (entry) => ({
      ...entry,
      figures: await Promise.all(
        entry.figures.map(async (figure) => {
          // a JSON answer carries the reason as `why`, so its stderr line is dropped on success
          const failed = (why: string) => {
            sayInPassing(io, `about: ${entry.id}: figure "${figure.label}": ${why}\n`)
            return { ...figure, value: null, text: null, why }
          }
          try {
            const response = await answerOf(figure.url)
            if (!response.ok) return failed(`${figure.url} answered ${response.status}`)
            const value = figureValue(response.body, figure.path, figure.floor)
            return value === null
              ? failed(`no number at ${figure.path}`)
              : { ...figure, value, text: figureText(value) }
          } catch (error) {
            return failed(error instanceof Error ? error.message : String(error))
          }
        }),
      ),
    })),
  )
}

const cell = (text: string | null | undefined): string =>
  text === null || text === undefined || text === '' ? '-' : text

/** A null `release` takes the latest version of the entry's first npm package; a failure leaves null and says why on stderr. */
async function withReleases(entries: AboutEntry[], io: Io, fetcher: Fetcher): Promise<AboutEntry[]> {
  return await Promise.all(
    entries.map(async (entry) => {
      const name = entry.packages.find((pkg) => pkg.registry === 'npm')?.name
      if (entry.release !== null || name === undefined) return entry
      // a JSON answer carries the reason as `releaseWhy`, so its stderr line is dropped on success
      const failed = (why: string) => {
        sayInPassing(io, `about: ${entry.id}: release of "${name}": ${why}\n`)
        return { ...entry, releaseWhy: why }
      }
      const url = `https://registry.npmjs.org/${name}/latest`
      try {
        const response = await fetchWithRetry(url, fetcher)
        if (!response.ok) return failed(`${url} answered ${response.status}`)
        const version = (response.body as { version?: unknown } | null)?.version
        return typeof version === 'string' && version !== '' ? { ...entry, release: version } : failed('no version')
      } catch (error) {
        return failed(error instanceof Error ? error.message : String(error))
      }
    }),
  )
}

/** One tab-separated line an entry: id, group, state, title, repo, licence, release, used by, figures. */
const plainLine = (entry: AboutEntry): string =>
  [
    entry.id,
    entry.group,
    entry.state,
    entry.title,
    cell(entry.repo),
    cell(entry.licence),
    cell(entry.release),
    cell(entry.usedBy.join(',')),
    cell(
      entry.figures.flatMap((figure) => (figure.text === null ? [] : [`${figure.label} ${figure.text}`])).join(', '),
    ),
  ].join('\t')

async function listVerb(argv: readonly string[], io: Io, fetcher: Fetcher): Promise<number> {
  let values: { format?: string; figures?: boolean; all?: boolean }
  try {
    values = parseAboutList(argv).values
  } catch (error) {
    throw usage(
      error instanceof Error ? error.message : String(error),
      'factory about list [--figures] [--all] [--format json|plain]',
    )
  }
  const format = formatOf(values.format)
  const result = aboutList(await checkoutsOf(io))
  if (!result.ok) {
    throw usage(
      `${result.problems.length} problem(s) in the about records: ${result.problems.join('; ')}`,
      'run factory project check in the repo named; a parent and a use must name a project whose about has show: true',
    )
  }
  const entries = values.figures
    ? await withReleases(await withFigures(result.entries, io, fetcher), io, fetcher)
    : result.entries
  const lines = entries.map(plainLine).join('\n')
  io.out(render(format, entries, values.all ? lines : capPlain(lines)))
  return EXIT.ok
}

function schemaVerb(argv: readonly string[], io: Io): number {
  let values: { format?: string }
  try {
    values = parseAboutSchema(argv).values
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error), 'factory about schema [--format json|plain]')
  }
  formatOf(values.format)
  io.out(`${JSON.stringify(aboutJsonSchema(), null, 2)}\n`)
  return EXIT.ok
}

/** The `origin` URL of the checkout at `base`; a linked worktree (its `.git` is a file) reads the config of the repo it belongs to. */
async function remoteOf(io: Io, base: string): Promise<string | undefined> {
  const direct = await textOf(io, join(base, '.git', 'config'))
  if (direct !== undefined) return originOf(direct)
  const pointer = /^gitdir:\s*(.+?)\s*$/m.exec((await textOf(io, join(base, '.git'))) ?? '')?.[1]
  if (pointer === undefined) return undefined
  const gitDir = isAbsolute(pointer) ? pointer : join(base, pointer)
  const common = (await textOf(io, join(gitDir, 'commondir')))?.trim() ?? '.'
  return originOf(await textOf(io, join(isAbsolute(common) ? common : join(gitDir, common), 'config')))
}

/** Every `package.json` under `base`, by path from it; `node_modules` and the directories that start with a dot are not entered. */
async function packageFilesOf(io: Io, base: string, dir = base): Promise<{ path: string; text: string }[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const found = await Promise.all(
    entries.map(async (entry) => {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        return entry.name === 'node_modules' || entry.name.startsWith('.') ? [] : await packageFilesOf(io, base, path)
      }
      const text = entry.name === 'package.json' ? await textOf(io, path) : undefined
      return text === undefined ? [] : [{ path: relative(base, path), text }]
    }),
  )
  return found.flat()
}

async function renderVerb(argv: readonly string[], io: Io): Promise<number> {
  let values: { format?: string; write?: boolean }
  try {
    values = parseAboutRender(argv).values
  } catch (error) {
    throw usage(
      error instanceof Error ? error.message : String(error),
      'factory about render [--write] [--format json|plain]',
    )
  }
  const format = formatOf(values.format)
  const base = io.cwd?.()
  if (base === undefined) throw usage('about render: the working directory is not known', 'run it inside the checkout')
  const yaml = await textOf(io, join(base, 'project.yaml'))
  if (yaml === undefined)
    throw usage('about render: this directory has no project.yaml', 'run it in the root of the checkout')
  let document: unknown
  let unparsed: string | undefined
  try {
    document = parseYaml(yaml)
  } catch (error) {
    unparsed = (error instanceof Error ? error.message : String(error)).split('\n')[0]
  }
  const name = (document as { name?: unknown } | null | undefined)?.name
  const uses = (document as { about?: { uses?: unknown } } | null | undefined)?.about?.uses
  const siblings = Array.isArray(uses) && uses.length > 0 ? aboutList(await checkoutsOf(io)) : null
  if (siblings && !siblings.ok) {
    throw usage(`about render: ${siblings.problems.join('; ')}`, 'run factory project check in the repo named')
  }
  const licenceTexts = await Promise.all(LICENCE_FILES.map((file) => textOf(io, join(base, file))))
  const result = aboutRender({
    checkout: {
      // the project's own name, not the directory's: a lead's worktree is named for its branch
      dir: typeof name === 'string' ? name : '',
      document,
      ...(unparsed === undefined ? {} : { unparsed }),
      remote: await remoteOf(io, base),
      licenceText: licenceTexts.find((text) => text !== undefined),
      changes: [],
    },
    workflows: await readdir(join(base, '.github', 'workflows')).catch(() => []),
    siblings: siblings?.entries ?? [],
    readme: await textOf(io, join(base, 'README.md')),
    packageFiles: await packageFilesOf(io, base),
  })
  if (!result.ok)
    throw usage(`about render: ${result.problems.join('; ')}`, 'run factory project check in this checkout')
  if (values.write) {
    for (const { path, text } of result.files) {
      await writeFile(join(base, path), text)
      io.err(`about: wrote ${path}\n`)
    }
    return EXIT.ok
  }
  if (result.differences.length === 0) return EXIT.ok
  const lines = result.differences.map(({ file, message }) => `${file}: ${message}`).join('\n')
  io.out(render(format, result.differences, lines))
  return EXIT.general
}

/** `factory about list | render | schema`: the shown projects' about records of the checkouts under the repo roots, offline; no server, no token. */
export async function aboutVerb(argv: readonly string[], io: Io, fetcher: Fetcher = fetch): Promise<number> {
  if (argv[0] === 'list') return await listVerb(argv.slice(1), io, fetcher)
  if (argv[0] === 'render') return await renderVerb(argv.slice(1), io)
  if (argv[0] === 'schema') return schemaVerb(argv.slice(1), io)
  throw usage(
    'usage: about list [--figures] | about render [--write] | about schema',
    'factory about list --format json; factory about render; factory about schema',
  )
}
