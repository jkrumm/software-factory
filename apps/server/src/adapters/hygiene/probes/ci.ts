import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import * as z from 'zod'
import { githubGet } from '../../github/checks.ts'
import { GITHUB_API } from '../../github/reader.ts'
import { exec, gitOut, type Tools } from '../git.ts'
import { type Outcome, clean, finding, found, skipped, unjudging } from './finding.ts'

const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/
const LOOKUP_TIMEOUT_MS = 30_000
const HOSTED = /^(?:ubuntu|macos|windows)-/i
/** a version tag (`v4`, `v4.2.1`) or a full commit sha */
const PINNED = /^(?:v?\d+(?:\.\d+){0,2}(?:[-+][\w.]+)?|[0-9a-f]{40})$/
/** basalt-server's reusable check workflow: a caller job runs its `command` input, `make check` when unset. */
const REUSABLE_CHECK_REPO = 'jkrumm/basalt-server'
const REUSABLE_CHECK_PATH = '/.github/workflows/check.yml@'
const REUSABLE_CHECK_COMMAND = 'make check'

export interface GithubRepo {
  owner: string
  repo: string
}

/** `owner/repo` of a github.com remote (https or ssh), else undefined. */
export function githubRepoOf(remote: string): GithubRepo | undefined {
  const match = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
    remote.trim(),
  )
  return match?.[1] && match[2] ? { owner: match[1], repo: match[2] } : undefined
}

/** Whether the repo is private; undefined when it cannot be established. Injected so tests never touch the network. */
export type PrivacyLookup = (query: { tools: Tools; path: string; repo: GithubRepo }) => Promise<boolean | undefined>

/**
 * `gh repo view` when gh is signed in; else the unauthenticated API (200 answers, public) and, for a 404, a private
 * repo only when git itself reaches the remote with its own credentials.
 */
const githubPrivacy: PrivacyLookup = async ({ tools, path, repo }) => {
  const slug = `${repo.owner}/${repo.repo}`
  const viaGh = await exec([tools.gh, 'repo', 'view', slug, '--json', 'isPrivate'], LOOKUP_TIMEOUT_MS, path).catch(
    () => undefined,
  )
  if (viaGh?.exitCode === 0) {
    try {
      const value = (JSON.parse(viaGh.stdout) as { isPrivate?: unknown }).isPrivate
      if (typeof value === 'boolean') return value
    } catch {
      // not JSON: fall through to the API
    }
  }
  const answer = await githubGet(fetch, null, `${GITHUB_API}/repos/${slug}`, z.looseObject({}), LOOKUP_TIMEOUT_MS)
  if (answer.ok) return false
  if (answer.failure !== 404) return undefined
  const reach = await exec([tools.git, 'ls-remote', '--exit-code', 'origin', 'HEAD'], LOOKUP_TIMEOUT_MS, path).catch(
    () => undefined,
  )
  return reach?.exitCode === 0 ? true : undefined
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

const labelsOf = (runsOn: unknown): string[] | undefined => {
  if (typeof runsOn === 'string') return [runsOn]
  if (Array.isArray(runsOn)) return runsOn.filter((label): label is string => typeof label === 'string')
  const labels = asRecord(runsOn)?.labels
  return typeof labels === 'string' ? [labels] : Array.isArray(labels) ? labelsOf(labels) : undefined
}

/** The breach of the runner rule by one `runs-on`, if any; an expression (`${{ ... }}`) or an unknown shape is not judged. */
export function runnerBreach(runsOn: unknown, isPrivate: boolean): string | undefined {
  const labels = labelsOf(runsOn)
  if (!labels?.length || labels.some((label) => label.includes('${{'))) return undefined
  const lower = labels.map((label) => label.toLowerCase())
  const shown = `[${labels.join(', ')}]`
  const selfHosted = lower.includes('self-hosted')
  if (!isPrivate) return selfHosted ? `runs-on ${shown}: a public repo stays on a hosted runner` : undefined
  if (selfHosted && lower.includes('vps')) return undefined
  if (selfHosted || lower.some((label) => HOSTED.test(label))) {
    return `runs-on ${shown}: a private repo runs on [self-hosted, vps]`
  }
  return undefined
}

interface Step {
  job: string
  uses?: string
  run?: string
}

function jobsOf(
  workflow: unknown,
): { name: string; runsOn: unknown; uses?: string; reusableCommand?: string; steps: Step[] }[] {
  return Object.entries(asRecord(asRecord(workflow)?.jobs) ?? {}).map(([name, value]) => {
    const job = asRecord(value)
    const steps = (Array.isArray(job?.steps) ? job.steps : []).map((raw): Step => {
      const step = asRecord(raw)
      return {
        job: name,
        uses: typeof step?.uses === 'string' ? step.uses : undefined,
        run: typeof step?.run === 'string' ? step.run : undefined,
      }
    })
    const uses = typeof job?.uses === 'string' ? job.uses : undefined
    return {
      name,
      runsOn: job?.['runs-on'],
      uses,
      reusableCommand: reusableCheckCommand(uses, asRecord(job?.with)),
      steps,
    }
  })
}

/** The breach of the pin rule by one `uses:` value: a third-party action that is not at a version tag or a sha. */
export function pinBreach(uses: string): string | undefined {
  if (uses.startsWith('./') || uses.startsWith('docker://')) return undefined
  const at = uses.lastIndexOf('@')
  if (at < 0) return `uses ${uses}: no ref, pin a version tag or a sha`
  const ref = uses.slice(at + 1)
  return PINNED.test(ref) ? undefined : `uses ${uses}: pin a version tag or a sha, not a branch`
}

/** The script a caller job of the reusable check workflow runs (its `command` input), else undefined. */
function reusableCheckCommand(
  uses: string | undefined,
  inputs: Record<string, unknown> | undefined,
): string | undefined {
  if (!uses) return undefined
  const repo = uses.slice(0, REUSABLE_CHECK_REPO.length)
  if (repo.toLowerCase() !== REUSABLE_CHECK_REPO || !uses.startsWith(REUSABLE_CHECK_PATH, repo.length)) return undefined
  const command = inputs?.command
  return command === undefined ? REUSABLE_CHECK_COMMAND : String(command)
}

/** The `make <target>` of `checks.full` in a project.yaml that promises CI runs it (`checks.ci: true`). */
function ciTarget(projectYaml: string | undefined): string | undefined {
  if (!projectYaml) return undefined
  try {
    const checks = asRecord(asRecord(parse(projectYaml))?.checks)
    if (checks?.ci !== true) return undefined
    const full = checks.full === undefined ? 'make check' : checks.full
    return typeof full === 'string' ? /^make ([A-Za-z0-9][A-Za-z0-9_.-]*)$/.exec(full)?.[1] : undefined
  } catch {
    return undefined
  }
}

/** Whether a shell script runs `make <target>` (the target as a whole word, so `check` is not `check-fast`). */
export function runsMake(script: string, target: string): boolean {
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[\\s;&|(])make(?:\\s+[^\\n;&|]*?)?\\s${escaped}(?=$|[\\s;&|)])`, 'm').test(script)
}

interface Rule {
  prerequisites: string[]
  recipe: boolean
}

/** The rules of a Makefile by target: its prerequisites and whether any rule of it has a recipe. Variables and pattern rules are not followed. */
function rulesOf(makefile: string): Map<string, Rule> {
  const rules = new Map<string, Rule>()
  const lines = makefile.replace(/\\\r?\n/g, ' ').split(/\r?\n/)
  for (const [index, line] of lines.entries()) {
    const match = /^([^\s#:=$%\t][^:=#$%]*?)\s*::?(?!=)([^#]*)/.exec(line)
    if (!match?.[1]) continue
    const [deps = '', ...inline] = (match[2] ?? '').split(';')
    const prerequisites = (deps.split('|')[0] ?? '').split(/\s+/).filter(Boolean)
    const next = lines.slice(index + 1).find((later) => later.trim() !== '' && !later.startsWith('#'))
    const recipe = inline.length > 0 || next?.startsWith('\t') === true
    for (const name of match[1].split(/\s+/)) {
      if (!name || name.startsWith('.')) continue
      const known = rules.get(name)
      rules.set(name, {
        prerequisites: [...(known?.prerequisites ?? []), ...prerequisites],
        recipe: recipe || known?.recipe === true,
      })
    }
  }
  return rules
}

/**
 * The targets of `target` no step runs. A target CI does not run itself but whose Makefile rule only aggregates
 * prerequisites (no recipe) is judged by those, so a gate split into lane jobs (`make check-js`, `make check-go`)
 * is met when every part runs; a target with a recipe, or none a rule names, stands for itself.
 */
function uncoveredTargets(makefile: string | undefined, target: string, runs: string[]): string[] {
  const rules = makefile ? rulesOf(makefile) : new Map<string, Rule>()
  const missing = new Set<string>()
  const walk = (name: string, seen: string[]): void => {
    if (runs.some((script) => runsMake(script, name))) return
    const rule = rules.get(name)
    if (!rule || rule.recipe || !rule.prerequisites.length || seen.includes(name)) {
      missing.add(name)
      return
    }
    for (const part of rule.prerequisites) walk(part, [...seen, name])
  }
  walk(target, [])
  return [...missing]
}

const read = (path: string, file: string): string | undefined => {
  try {
    return readFileSync(join(path, file), 'utf8')
  } catch {
    return undefined
  }
}

/** CI workflows against the repo's rules: the runner, pinned actions, and the gate the project names. */
export async function ciProbe(tools: Tools, path: string, privacy: PrivacyLookup = githubPrivacy): Promise<Outcome> {
  const tracked = (await gitOut(tools, path, ['ls-files', '-z']).catch(() => '')).split('\0')
  const files = tracked.filter((file) => WORKFLOW.test(file)).sort()
  if (!files.length) return skipped('no workflow files')

  const remote = (await gitOut(tools, path, ['remote', 'get-url', 'origin']).catch(() => '')).trim()
  const repo = githubRepoOf(remote)
  const isPrivate = repo ? await privacy({ tools, path, repo }).catch(() => undefined) : undefined
  const notes: string[] = []
  if (isPrivate === undefined)
    notes.push(
      repo ? 'runner rule skipped: GitHub did not say if the repo is private' : 'runner rule skipped: no GitHub origin',
    )

  const findings = []
  const runs: string[] = []
  let unreadable = 0
  let reusableTemplated = false
  // without the repo's privacy only the runner rule is unjudged: it can sit in any workflow's key, but never in `ci:gate`
  const unjudged: string[] = isPrivate === undefined ? files.map((file) => `ci:${file}`) : []
  for (const file of files) {
    let workflow: unknown
    try {
      workflow = parse(read(path, file) ?? '')
    } catch {
      unreadable++
      unjudged.push(`ci:${file}`)
      continue
    }
    const breaches: string[] = []
    for (const job of jobsOf(workflow)) {
      const runner = isPrivate === undefined ? undefined : runnerBreach(job.runsOn, isPrivate)
      if (runner) breaches.push(`job ${job.name}: ${runner}`)
      for (const uses of [job.uses, ...job.steps.map((step) => step.uses)]) {
        const pin = uses ? pinBreach(uses) : undefined
        if (pin) breaches.push(`job ${job.name}: ${pin}`)
      }
      runs.push(...job.steps.flatMap((step) => step.run ?? []))
      if (job.reusableCommand !== undefined) {
        runs.push(job.reusableCommand)
        if (job.reusableCommand.includes('${{')) reusableTemplated = true
      }
    }
    if (!breaches.length) continue
    findings.push(
      finding('ci', `ci:${file}`, `Hygiene: CI workflow ${file} breaks the repo's rules`, breaches, breaches.length),
    )
  }
  if (unreadable) notes.push(`${unreadable} workflow file${unreadable === 1 ? '' : 's'} not valid YAML`)

  const target = ciTarget(read(path, 'project.yaml'))
  // `make ${{ matrix.make }}` names its target at run time: the file cannot say the gate is missing
  const templated = reusableTemplated || runs.some((script) => /\bmake\s+[^\n]*\$\{\{/.test(script))
  if (target && templated) {
    notes.push('gate rule skipped: a step runs a templated make target')
    unjudged.push('ci:gate')
  }
  const missing = target && !templated ? uncoveredTargets(read(path, 'Makefile'), target, runs) : []
  if (target && missing.length) {
    const line =
      missing.length === 1 && missing[0] === target
        ? `project.yaml says CI runs \`make ${target}\`, but no workflow step does`
        : `project.yaml says CI runs \`make ${target}\`, but no workflow step runs it or all its parts; not run: ${missing
            .map((name) => `\`make ${name}\``)
            .join(', ')}`
    findings.push(finding('ci', 'ci:gate', "Hygiene: CI does not run the project's full check", [line], 1))
  }

  const suffix = notes.length ? ` (${notes.join('; ')})` : ''
  if (findings.length) {
    return unjudging(found(`${files.length} workflows, ${findings.length} with breaches${suffix}`, findings), unjudged)
  }
  return unjudging(clean(`${files.length} workflows follow the rules${suffix}`), unjudged)
}
