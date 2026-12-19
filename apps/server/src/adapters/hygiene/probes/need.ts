import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LLMS_FILE } from '../../../domains/hygiene/hygiene.ts'
import { type Outcome, clean, finding, found, skipped } from './finding.ts'
import { INLINE_CODE } from './links.ts'

const MARK = /\[NEED\b/
// Any indent: a fence inside a list item sits past the three spaces a top-level fence allows.
const FENCE = /^\s*(`{3,}|~{3,})/

interface Line {
  line: number
  raw: string
  prose: string
}

/** The lines of `text` a reader takes as prose: outside fenced code, inline code spans blanked. */
function proseOf(text: string): Line[] {
  const lines: Line[] = []
  let fence: string | undefined
  text.split('\n').forEach((raw, index) => {
    const opening = FENCE.exec(raw)?.[1]
    if (opening) {
      if (!fence) fence = opening
      else if (opening[0] === fence[0] && opening.length >= fence.length) fence = undefined
      return
    }
    if (fence) return
    lines.push({ line: index + 1, raw, prose: raw.replace(INLINE_CODE, (code) => ' '.repeat(code.length)) })
  })
  return lines
}

/** The prose lines of `text` that hold the mark, as `<line>: <text>`. */
function markedLines(text: string): string[] {
  return proseOf(text)
    .filter(({ prose }) => MARK.test(prose))
    .map(({ line, raw }) => `${line}: ${raw.trim()}`)
}

/** The probe runs where the repo publishes something: a README, an `llms.txt` or an Astro site (its config). */
async function publishes(path: string, published: string[]): Promise<boolean> {
  if (published.some((file) => LLMS_FILE.test(file))) return true
  const root = await readdir(path).catch(() => [])
  return root.some((name) => name === 'README.md' || name.startsWith('astro.config.'))
}

/** Every published file of the checkout is free of the `[NEED` mark: a mention in code is not one. */
export async function needProbe(path: string, published: string[]): Promise<Outcome> {
  if (!(await publishes(path, published))) return skipped('no README.md, llms.txt or astro.config')
  const findings = []
  for (const file of published) {
    const marked = markedLines(await readFile(join(path, file), 'utf8').catch(() => ''))
    if (!marked.length) continue
    findings.push(finding('need', `need:${file}`, `Hygiene: [NEED marks in ${file}`, marked, marked.length))
  }
  const detail = `${published.length} published files`
  return findings.length ? found(detail, findings) : clean(detail)
}
