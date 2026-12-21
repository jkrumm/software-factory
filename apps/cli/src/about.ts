import { readdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { parseArgs } from 'node:util'
import {
  type AboutCheckout,
  type AboutEntry,
  aboutJsonSchema,
  aboutList,
  figureText,
  figureValue,
  repoRootsOf,
} from '@software-factory/contract'
import { parse as parseYaml } from 'yaml'
import { EXIT, usage } from './exit.ts'
import type { Io } from './operation.ts'
import { capPlain, type Format, render } from './output.ts'

const FIGURE_TIMEOUT_MS = 5000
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

/** The flags of `about schema`, which takes no argument. */
export function parseAboutSchema(argv: readonly string[]) {
  return parseArgs({ args: [...argv], options: { format: { type: 'string' } }, allowPositionals: false })
}

const textOf = (io: Io, path: string): Promise<string | undefined> => io.readFile(path).catch(() => undefined)

/** The `origin` URL of a checkout's `.git/config`; a worktree (its `.git` is a file) and a repo with no origin give undefined. */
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
    remote: originOf(await textOf(io, join(base, '.git', 'config'))),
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

/** Each figure's number from its url, rounded down to its floor; a failure leaves null and says why on stderr. */
async function withFigures(entries: AboutEntry[], io: Io, fetcher: Fetcher): Promise<AboutEntry[]> {
  return await Promise.all(
    entries.map(async (entry) => ({
      ...entry,
      figures: await Promise.all(
        entry.figures.map(async (figure) => {
          const failed = (why: string) => {
            io.err(`about: ${entry.id}: figure "${figure.label}": ${why}\n`)
            return { ...figure, value: null, text: null }
          }
          try {
            const response = await fetcher(figure.url, { signal: AbortSignal.timeout(FIGURE_TIMEOUT_MS) })
            if (!response.ok) return failed(`${figure.url} answered ${response.status}`)
            const value = figureValue(await response.json(), figure.path, figure.floor)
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
  const entries = values.figures ? await withFigures(result.entries, io, fetcher) : result.entries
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

/** `factory about list | schema`: the shown projects' about records of the checkouts under the repo roots, offline; no server, no token. */
export async function aboutVerb(argv: readonly string[], io: Io, fetcher: Fetcher = fetch): Promise<number> {
  if (argv[0] === 'list') return await listVerb(argv.slice(1), io, fetcher)
  if (argv[0] === 'schema') return schemaVerb(argv.slice(1), io)
  throw usage('usage: about list [--figures] | about schema', 'factory about list --format json; factory about schema')
}
