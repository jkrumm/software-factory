import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LLMS_FILE } from '../../../domains/hygiene/hygiene.ts'
import { type Outcome, clean, finding, found, skipped } from './finding.ts'
import { INLINE_CODE } from './links.ts'

const MARK = /\[NEED\b/
/** Indent-aware: a fence inside a list item sits past three spaces. Its closer rule is stricter than links.ts's: a closer missed hides a mark, a closer taken early only costs a link check. */
const FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/
/** A closing fence sits at most this deep, or at its opener's depth when that is deeper (a fence in a list item), and carries no info string (CommonMark). */
const CLOSE_INDENT = 3

interface Line {
  line: number
  raw: string
  prose: string
}

/** The lines of `text` a reader takes as prose: outside fenced code, inline code spans blanked. */
function proseOf(text: string): Line[] {
  const lines: Line[] = []
  let fence: { char: string; length: number; indent: number } | undefined
  text.split('\n').forEach((raw, index) => {
    const match = FENCE.exec(raw)
    if (match) {
      const indent = (match[1] ?? '').length
      const run = match[2] ?? ''
      const info = (match[3] ?? '').trim()
      if (!fence) fence = { char: run.charAt(0), length: run.length, indent }
      else if (
        info === '' &&
        run.charAt(0) === fence.char &&
        run.length >= fence.length &&
        indent <= Math.max(CLOSE_INDENT, fence.indent)
      )
        fence = undefined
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
