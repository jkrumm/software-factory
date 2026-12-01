import { EXIT_TIMEOUT } from '../../process.ts'
import type { Tools } from '../git.ts'
import { CHECK_TIMEOUT_MS, makeTarget } from './check.ts'
import { type Outcome, failed, finding, found, clean, skipped } from './finding.ts'
import { hasFindingLines, meetsFixed, parseFindingLines } from '../../../domains/hygiene/finding-lines.ts'
import type { DeclaredProbe, Checkout } from '../../../domains/hygiene/hygiene-model.ts'

/** Whether a Makefile defines `target` as a rule (alone or among several targets of one line). `target` is `[a-z0-9-]+`. */
const definesTarget = (makefile: string, target: string): boolean =>
  new RegExp(`^(?:[\\w.-]+\\s+)*${target}(?:\\s+[\\w.-]+)*\\s*::?(?!=)`, 'm').test(makefile)

/**
 * One probe a project declares (`hygiene.probes` of its `project.yaml`): `make <target>` in the throwaway checkout.
 * - Exit 0 and no finding line: clean. Any other exit: one finding `probe:<name>` with the tail of the output, and no key under
 *   it is judged (`unjudged`): a probe that died says nothing of the findings it printed before, so none heals on it.
 * - Exit 0 with finding lines (`finding-lines.ts`): each line whose figure does not meet its fixed value is a finding
 *   `probe:<name>:<key>` of the owning repo; one that does is green, as a key the probe did not raise. A line that does not
 *   parse fails the run: nothing is filed or healed on a half-read verdict.
 * A Makefile without the target is skipped, and a `make` that cannot run or a timeout is failed, never a finding.
 */
export async function declaredProbe(tools: Tools, checkout: Checkout, probe: DeclaredProbe): Promise<Outcome> {
  const { name, target } = probe
  const makefile = await Bun.file(`${checkout.path}/Makefile`)
    .text()
    .catch(() => '')
  if (!definesTarget(makefile, target)) return skipped(`${name}: no ${target} target in the Makefile`)
  const result = await makeTarget(tools, checkout.path, target)
  if (result.exitCode === EXIT_TIMEOUT) {
    return failed(`${name}: make ${target} did not finish in ${CHECK_TIMEOUT_MS / 60_000} min`)
  }
  const detail = `${name}: make ${target}, ${result.seconds}s, exit ${result.exitCode}`
  if (result.exitCode === 0 && !hasFindingLines(result.output)) return clean(detail)
  if (result.exitCode === 0) return judgeLines({ name, target, detail, output: result.output })
  if (result.exitCode === 126 || result.exitCode === 127) return failed(`${detail}: ${tools.make} cannot run`)
  const red = found(detail, [
    {
      ...finding('probe', `probe:${name}`, `Hygiene: project probe ${name} is red`, result.tail, 1),
      reproduce: `make ${target}`,
    },
  ])
  return { ...red, unjudged: ['*'] }
}

function judgeLines(input: { name: string; target: string; detail: string; output: readonly string[] }): Outcome {
  const { name, target, detail } = input
  const parsed = parseFindingLines(input.output)
  if (!parsed.ok) return failed(`${detail}: ${parsed.error}`)
  const raised = parsed.lines.filter((line) => !meetsFixed(line))
  const summary = `${detail}: ${parsed.lines.length} finding line(s), ${parsed.lines.length - raised.length} at their fixed value`
  if (raised.length === 0) return clean(summary)
  return found(
    summary,
    raised.map((line) => ({
      ...finding('probe', `probe:${name}:${line.key}`, `Hygiene: probe ${name}: ${line.key}`, [line.evidence], 1),
      owner: line.repo,
      measure: { value: line.figure.value, unit: line.figure.unit, op: line.fixed.op, fixed: line.fixed.value },
      reproduce: `make ${target}`,
    })),
  )
}
