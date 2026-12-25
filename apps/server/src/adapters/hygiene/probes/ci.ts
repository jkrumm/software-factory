import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import * as z from 'zod'
import { githubGet } from '../../github/checks.ts'
import { GITHUB_API } from '../../github/reader.ts'
import { exec, gitOut, type Tools } from '../git.ts'
import { type Outcome, clean, finding, found, skipped, unjudging } from './finding.ts'
import { type GithubRepo, githubRepoOf } from './github-repo.ts'
import { type MakeRule, makeTargets } from './readme.ts'

const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/
const LOOKUP_TIMEOUT_MS = 30_000
const HOSTED = /^(?:ubuntu|macos|windows)-/i
/** a version tag (`v4`, `v4.2.1`) or a full commit sha */
const PINNED = /^(?:v?\d+(?:\.\d+){0,2}(?:[-+][\w.]+)?|[0-9a-f]{40})$/
const COMMIT = /^[0-9a-f]{40}$/
const GITHUB_OWNED = /^(?:actions|github)\//i
/** basalt-server's reusable check workflow: a caller job runs its `command` input, `make check` when unset. */
const REUSABLE_CHECK_REPO = 'jkrumm/basalt-server'
const REUSABLE_CHECK_PATH = '/.github/workflows/check.yml@'
const REUSABLE_CHECK_COMMAND = 'make check'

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
): { name: string; runsOn: unknown; uses?: string; reusableCommand?: string; privilege?: string; steps: Step[] }[] {
  const root = asRecord(workflow) ?? {}
  return Object.entries(asRecord(root.jobs) ?? {}).map(([name, value]) => {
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
      privilege: privilegeOf(job ?? {}, root),
      reusableCommand: reusableCheckCommand(uses, asRecord(job?.with)),
      steps,
    }
  })
}

/**
 * The breach of the pin rule by one `uses:` value: a third-party action that is not at a version tag or a sha, or, in a
 * privileged job (`privilegeOf`), not at a sha. GitHub's own actions (`actions/`, `github/`) may keep a tag there.
 */
export function pinBreach(uses: string, privilege?: string): string | undefined {
  if (uses.startsWith('./') || uses.startsWith('docker://')) return undefined
  const at = uses.lastIndexOf('@')
  const ref = at < 0 ? '' : uses.slice(at + 1)
  if (privilege && !GITHUB_OWNED.test(uses) && !COMMIT.test(ref)) {
    return `uses ${uses}: pin the commit (\`@<commit> # v1.2.3\`), the job ${privilege}`
  }
  if (at < 0) return `uses ${uses}: no ref, pin a version tag or a sha`
  return PINNED.test(ref) ? undefined : `uses ${uses}: pin a version tag or a sha, not a branch`
}

const EXPRESSION = /\$\{\{([\s\S]*?)\}\}/g
const WRITE_SCOPES = ['id-token', 'contents', 'packages']

/** Whether an expression anywhere in `value` reads a secret other than `GITHUB_TOKEN`, the whole `secrets` context included. */
function readsSecret(value: unknown): boolean {
  if (typeof value === 'string') {
    return [...value.matchAll(EXPRESSION)].some(([, expression = '']) =>
      /(?<![.\w-])secrets(?![\w-])/i.test(
        expression
          .replace(/\bsecrets\s*(?:\.\s*GITHUB_TOKEN(?![\w-])|\[\s*'GITHUB_TOKEN'\s*\])/gi, '')
          .replace(/\bsecrets\s*\[\s*'[^']*'\s*\]/gi, 'secrets')
          .replace(/'[^']*'/g, ''),
      ),
    )
  }
  return (Array.isArray(value) ? value : Object.values(asRecord(value) ?? {})).some(readsSecret)
}

/**
 * Why a job is privileged, undefined when it is not: it reads a secret, or its token may write `id-token`, `contents` or
 * `packages`. The job's `permissions` replace the workflow's; the workflow's `env` reaches every job.
 */
function privilegeOf(job: Record<string, unknown>, workflow: Record<string, unknown>): string | undefined {
  if (job.secrets === 'inherit' || readsSecret(job) || readsSecret(workflow.env)) return 'reads a secret'
  const permissions = job.permissions ?? workflow.permissions
  if (permissions === 'write-all') return 'holds write-all'
  const scope = WRITE_SCOPES.find((name) => asRecord(permissions)?.[name] === 'write')
  return scope ? `holds ${scope}: write` : undefined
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

/** A prerequisite that is a target name as written; a variable, a function call or its fragments are not. */
const PLAIN_TARGET = /^[A-Za-z0-9_][\w./+-]*$/

/**
 * The targets of `target` no step runs (`missing`), and whether the Makefile left a part unsaid (`unknown`: an include
 * that may define a rule, a prerequisite written as a variable or a function call). A target CI does not run itself but whose rule only
 * lists prerequisites (no recipe) is judged by those, so a gate split into lane jobs (`make check-js`, `make check-go`)
 * is met when every part runs; a target with a recipe, or none a rule names, stands for itself.
 */
function uncoveredTargets(
  makefile: string | undefined,
  target: string,
  runs: string[],
): { missing: string[]; unknown: boolean } {
  const { rules, includes } = makefile ? makeTargets(makefile) : { rules: new Map<string, MakeRule>(), includes: false }
  const missing = new Set<string>()
  let unknown = false
  const walk = (name: string, seen: string[]): void => {
    if (runs.some((script) => runsMake(script, name))) return
    const rule = rules.get(name)
    if (!rule && includes) {
      unknown = true
      return
    }
    if (!rule || rule.recipe || !rule.prerequisites.length || seen.includes(name)) {
      missing.add(name)
      return
    }
    for (const part of rule.prerequisites) {
      if (PLAIN_TARGET.test(part)) walk(part, [...seen, name])
      else unknown = true
    }
  }
  walk(target, [])
  return { missing: [...missing], unknown }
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
        const pin = uses ? pinBreach(uses, job.privilege) : undefined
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
  const { missing, unknown } =
    target && !templated ? uncoveredTargets(read(path, 'Makefile'), target, runs) : { missing: [], unknown: false }
  if (unknown) {
    notes.push(
      'gate rule not fully judged: the Makefile names a part of the full check through an include or a variable',
    )
    unjudged.push('ci:gate')
  }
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
