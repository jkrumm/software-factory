import { parseArgs } from 'node:util'
import { checkViewText, type ViewProblem, viewProblemLine } from '@software-factory/contract'
import { EXIT, usage } from './exit.ts'
import type { Io } from './operation.ts'
import { type Format, render } from './output.ts'

const USAGE = 'factory artifact check <file> [--format json|plain]'

const formatOf = (value: string | undefined): Format => {
  const format = value ?? 'plain'
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  return format
}

/** The flags of `artifact check`. */
export function parseArtifactCheck(argv: readonly string[]) {
  return parseArgs({ args: [...argv], options: { format: { type: 'string' } }, allowPositionals: true })
}

const errorOf = (problem: ViewProblem) => ({
  path: problem.path.join('.'),
  message: problem.message,
  ...(problem.hint ? { hint: problem.hint } : {}),
})

/**
 * `factory artifact check <file>`: a view spec (JSON, the content of an artifact of the format `view`) checked offline, as
 * `plan check` checks a plan: its shape, every binding against the list of reads, every template against its bindings. Every
 * problem is printed with its path; exit 2 when there is one.
 */
export async function artifactCheckVerb(argv: readonly string[], io: Io): Promise<number> {
  let parsed: ReturnType<typeof parseArtifactCheck>
  try {
    parsed = parseArtifactCheck(argv)
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error), USAGE)
  }
  const [file, ...extra] = parsed.positionals
  if (file === undefined || extra.length > 0)
    throw usage('usage: artifact check <file>', 'factory artifact check view.json')
  const format = formatOf(parsed.values.format)
  let text: string
  try {
    text = file === '-' ? await io.stdin() : await io.readFile(file)
  } catch (error) {
    throw usage(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const label = file === '-' ? '<stdin>' : file
  const checked = checkViewText(text)
  const problems = checked.ok ? [] : checked.problems
  const lines = checked.ok
    ? [`ok: ${label}, ${checked.spec.blocks.length} blocks`]
    : problems.map((problem) => `${label}: ${viewProblemLine(problem)}`)
  io.out(
    render(
      format,
      {
        ok: checked.ok,
        file: label,
        blocks: checked.ok ? checked.spec.blocks.length : 0,
        errors: problems.map(errorOf),
      },
      lines.join('\n'),
    ),
  )
  if (!checked.ok) throw usage(`${label}: ${problems.length} problem(s)`)
  return EXIT.ok
}
