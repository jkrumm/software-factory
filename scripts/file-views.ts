#!/usr/bin/env bun
/**
 * Files the factory's own views: one artifact of the format `view` for each `config/views/*.json`, titled by the file's
 * `title`. A missing one is filed, one whose stored spec differs from the file is revised (the same artifact, so a link
 * to it keeps working), one that equals the file is kept; two live copies of a title are refused and left alone.
 * `make verify` runs it after every deploy. `--dry-run` runs only the reads and prints what it would do.
 */
import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { checkViewText } from '../packages/contract/src/view-spec.ts'

export const VIEW_REPO = 'software-factory'
const VIEWS_DIR = join(import.meta.dir, '..', 'config', 'views')

/** The part of an artifact list entry this script reads. */
export type ListedArtifact = { id: string; repo: string; title: string; format: string; retiredAt: string | null }

export type ViewPlan =
  | { action: 'file' }
  | { action: 'keep'; id: string }
  | { action: 'revise'; id: string }
  | { action: 'refuse'; ids: string[] }

/** The live artifacts of the format view in the factory's repo that carry `title`: its copies. */
export function copiesOf(list: readonly ListedArtifact[], title: string): ListedArtifact[] {
  return list.filter((a) => a.format === 'view' && a.repo === VIEW_REPO && a.title === title && a.retiredAt === null)
}

/** The value with every object's keys sorted, so two parses of the same JSON compare by text. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, inner]) => [key, canonical(inner)]),
  )
}

/** Whether two texts are the same JSON, key order ignored; a text that is not JSON is equal to nothing. */
export function sameSpec(a: string, b: string): boolean {
  try {
    return JSON.stringify(canonical(JSON.parse(a))) === JSON.stringify(canonical(JSON.parse(b)))
  } catch {
    return false
  }
}

/**
 * What to do for one view file: file it, keep or revise its one copy, or refuse where there are several.
 * `stored` is the content of the one copy, read only when `copiesOf` finds exactly one.
 */
export function planView(input: {
  title: string
  spec: string
  list: readonly ListedArtifact[]
  stored: string | null
}): ViewPlan {
  const copies = copiesOf(input.list, input.title)
  const [only, ...rest] = copies
  if (!only) return { action: 'file' }
  if (rest.length > 0) return { action: 'refuse', ids: copies.map((c) => c.id) }
  return input.stored !== null && sameSpec(input.stored, input.spec)
    ? { action: 'keep', id: only.id }
    : { action: 'revise', id: only.id }
}

/** A command that failed: the script ends with its exit code and its last stderr line. */
class Failed extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}

function factory(args: string[]): string {
  const run = Bun.spawnSync(['factory', ...args], { stdout: 'pipe', stderr: 'pipe' })
  if (run.exitCode === 0) return run.stdout.toString()
  const lines = run.stderr.toString().trim().split('\n')
  throw new Failed(run.exitCode ?? 1, `factory ${args.slice(0, 2).join(' ')}: ${lines[lines.length - 1] || 'failed'}`)
}

/** The latest content of an artifact. */
const storedOf = (id: string): string =>
  (JSON.parse(factory(['artifact', 'show', id, '--format', 'json'])) as { content: string }).content

/** Keeps an artifact whose content is the file, or revises it with the file; prints its line. */
function settle(input: { stem: string; path: string; plan: { action: 'keep' | 'revise'; id: string } }): void {
  const { stem, path, plan } = input
  if (plan.action === 'revise') {
    factory(['artifact', 'revise', plan.id, '--content', `@${path}`, '--note', 'spec file changed'])
  }
  console.log(`${stem}: ${plan.action === 'keep' ? 'kept' : 'revised'} ${plan.id}`)
}

async function main(argv: string[]): Promise<number> {
  const dry = argv[0] === '--dry-run'
  const files = (await readdir(VIEWS_DIR)).filter((name) => name.endsWith('.json')).sort()
  for (const name of files) {
    const path = join(VIEWS_DIR, name)
    const stem = basename(name, '.json')
    const spec = await readFile(path, 'utf8')
    factory(['artifact', 'check', path])
    const title = (JSON.parse(spec) as { title: string }).title
    const list = (
      JSON.parse(factory(['artifact', 'list', '--kind', 'report', '--limit', '500', '--format', 'json'])) as {
        artifacts: ListedArtifact[]
      }
    ).artifacts
    const copies = copiesOf(list, title)
    const stored = copies.length === 1 && copies[0] ? storedOf(copies[0].id) : null
    const plan = planView({ title, spec, list, stored })
    if (plan.action === 'refuse') {
      console.log(`${stem}: ${plan.ids.length} live copies, retire all but one: ${plan.ids.join(' ')}`)
      return 1
    }
    if (dry) {
      console.log(`${stem}: would ${plan.action}`)
      continue
    }
    if (plan.action === 'keep' || plan.action === 'revise') {
      settle({ stem, path, plan })
    } else {
      const made = JSON.parse(
        factory([
          'artifact',
          'new',
          '--repo',
          VIEW_REPO,
          '--title',
          title,
          '--content-format',
          'view',
          '--key',
          `view-${stem}`,
          '--content',
          `@${path}`,
          '--format',
          'json',
        ]),
      ) as { result: 'applied' | 'replayed'; artifact: ListedArtifact }
      if (made.result === 'replayed') {
        // The key found an artifact the list did not show. One that is live under this title is older than the newest 500 Reports: keep or revise it by its id.
        const again = planView({ title, spec, list: [made.artifact], stored: storedOf(made.artifact.id) })
        if (again.action === 'keep' || again.action === 'revise') {
          settle({ stem, path, plan: again })
          continue
        }
        // Retired, or live under another title: calling that filed would leave a stale or hidden page.
        console.log(
          `${stem}: ${made.artifact.id} already holds the key view-${stem} but is no live copy under the title "${title}" (retired, beyond the newest 500 Reports, or titled otherwise): factory artifact revise cannot change a title: move the spec to a new file name, which files it under a new key`,
        )
        return 1
      }
      console.log(`${stem}: filed ${made.artifact.id}`)
    }
  }
  return 0
}

if (import.meta.main) {
  try {
    process.exit(await main(process.argv.slice(2)))
  } catch (error) {
    if (error instanceof Failed) {
      console.error(error.message)
      process.exit(error.code)
    }
    throw error
  }
}

/** Every view file's text, for the test that reads them all through the contract's check. */
export const viewFiles = async (): Promise<{ name: string; text: string; ok: boolean }[]> =>
  Promise.all(
    (await readdir(VIEWS_DIR))
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map(async (name) => {
        const text = await readFile(join(VIEWS_DIR, name), 'utf8')
        return { name, text, ok: checkViewText(text).ok }
      }),
  )
