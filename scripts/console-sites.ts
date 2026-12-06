#!/usr/bin/env bun
/**
 * A `console.warn` or `console.error` in `apps/server/src` is a log row in ClickStack named `console.<level>` with a `site`: findable,
 * but not groupable or alertable by what it means. The server's own code writes through `reportLine` (`kernel/telemetry.ts`):
 * the same local line, and a record with a fixed event name. This check refuses a new bare one outside `adapters/otel`, the
 * telemetry file, the two one-shot check scripts (not server runtime) and test files. The sites left are the adapters', one
 * line each in `console-sites.allow`: `<path> <count>  # <reason>`. The allow file may only shrink: a count above the file's
 * real count, or a file with none, fails the check, and so does a file with more than its count. Run by `make check`.
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const SERVER_SRC = 'apps/server/src'
const BARE = /\bconsole\.(?:warn|error)\b/
const COMMENT = /^\s*(?:\/\/|\/\*|\*)/
const EXEMPT = [/^apps\/server\/src\/adapters\/otel\//, /^apps\/server\/src\/kernel\/telemetry\.ts$/]
/** The one-shot check scripts run by `make`: they are not server runtime. */
const ONE_SHOT = new Set([`${SERVER_SRC}/issue-rows-check.ts`, `${SERVER_SRC}/migrate-check.ts`])
const TEST_FILE = /\.test\.tsx?$/

async function filesUnder(root: string, dir: string): Promise<string[]> {
  const entries = await readdir(join(root, dir), { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = `${dir}/${entry.name}`
      if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesUnder(root, path)
      return entry.isFile() && /\.tsx?$/.test(entry.name) ? [path] : []
    }),
  )
  return nested.flat()
}

interface Allowed {
  file: string
  count: number
  at: number
}

function parseAllow(text: string): { allowed: Allowed[]; problems: string[] } {
  const allowed: Allowed[] = []
  const problems: string[] = []
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (!line || line.startsWith('#')) return
    const [spec = '', ...rest] = line.split('#')
    const match = /^(\S+)\s+(\d+)$/.exec(spec.trim())
    if (!match?.[1] || !match[2] || !rest.join('#').trim()) {
      problems.push(`console-sites.allow:${i + 1}: needs "<path> <count>  # <reason>"`)
      return
    }
    allowed.push({ file: match[1], count: Number(match[2]), at: i + 1 })
  })
  return { allowed, problems }
}

/** Every bare site not covered by the allow file, and every allow line that is stale (its file has fewer sites, or none). */
export async function checkConsoleSites(root: string, allowText: string): Promise<string[]> {
  const { allowed, problems } = parseAllow(allowText)
  const out = [...problems]
  const files = (await filesUnder(root, SERVER_SRC)).sort()
  for (const file of files) {
    if (TEST_FILE.test(file) || ONE_SHOT.has(file) || EXEMPT.some((pattern) => pattern.test(file))) continue
    const lines = (await readFile(join(root, file), 'utf8')).split('\n')
    const sites = lines.flatMap((text, i) => (BARE.test(text) && !COMMENT.test(text) ? [i + 1] : []))
    const entry = allowed.find((a) => a.file === file)
    if (entry) {
      if (sites.length < entry.count)
        out.push(
          `console-sites.allow:${entry.at}: ${file} has ${sites.length} bare site(s), not ${entry.count}; lower or delete it`,
        )
      if (sites.length <= entry.count) continue
    }
    for (const line of sites.slice(entry?.count ?? 0))
      out.push(
        `${file}:${line}: a bare console.warn or console.error; write it through reportLine(level, line, event, attrs) (kernel/telemetry.ts) with a fixed event name`,
      )
  }
  for (const entry of allowed) {
    if (!files.includes(entry.file))
      out.push(`console-sites.allow:${entry.at}: ${entry.file} does not exist; delete it`)
  }
  return out
}

export const ROOT = join(import.meta.dir, '..')
export const ALLOW_FILE = join(import.meta.dir, 'console-sites.allow')

if (import.meta.main) {
  const rootFlag = process.argv.indexOf('--root')
  const root = rootFlag > 0 ? (process.argv[rootFlag + 1] ?? ROOT) : ROOT
  const problems = await checkConsoleSites(root, await readFile(ALLOW_FILE, 'utf8'))
  for (const line of problems) console.error(line)
  if (problems.length) process.exit(1)
  console.log('no bare console.warn or console.error')
}
