import type { LentTrees } from '../../kernel/lent-trees.ts'
import { HYGIENE_DEFAULTS } from '@software-factory/contract'
import { foldDependencies } from '../../domains/hygiene/dependency-refresh.ts'
import {
  type Checkout,
  type HygieneChecker,
  isIdle,
  PROBES,
  type Probe,
  type ProbeFinding,
  type ProbeRun,
  runsIn,
  type SweepOptions,
  type SweepReport,
} from '../../domains/hygiene/hygiene-model.ts'
import { childEnv } from '../process.ts'
import { exportTree, type RepoLocator, withCheckout } from './checkout.ts'
import { runFixes } from './fixes/index.ts'
import { claiming, judgedDocs, livingDocs, trackedMarkdown, trackedPublished } from './docs.ts'
import { defaultTools, gitTry, type Tools } from './git.ts'
import { candidates } from './history.ts'
import { advisoriesProbe } from './probes/advisories.ts'
import { aboutProbe } from './probes/about.ts'
import { githubArchived } from './probes/about-lookup.ts'
import { agentsmdProbe } from './probes/agentsmd.ts'
import { browserProbe } from './probes/browser.ts'
import { checkProbe } from './probes/check.ts'
import { ciProbe } from './probes/ci.ts'
import { contextProbe } from './probes/context.ts'
import { type DependabotRun, dependabotProbe } from './probes/dependabot.ts'
import { deadcodeProbe } from './probes/deadcode.ts'
import { declaredProbe } from './probes/declared.ts'
import { type Released, depsProbe, installPackages, registryLookup, registryReleased } from './probes/deps.ts'
import { type Outcome, failed, skipped } from './probes/finding.ts'
import { githubRepoOf } from './probes/github-repo.ts'
import { linksProbe } from './probes/links.ts'
import { needProbe } from './probes/need.ts'
import { offersProbe } from './probes/offers.ts'
import { projectProbe } from './probes/project.ts'
import { readmeProbe } from './probes/readme.ts'
import { retiredProbe } from './probes/retired.ts'
import { runrulesProbe } from './probes/runrules.ts'
import { staleProbe } from './probes/stale.ts'

export interface HygieneCheckerOptions {
  repos: RepoLocator
  /** the factory's data directory: the throwaway worktrees live under `<workDir>/hygiene/` */
  workDir: string
  git?: string
  make?: string
  bun?: string
  fallow?: string
  osv?: string
  gh?: string
  /** the `gh` config directory of a work repo (`FACTORY_GH_CONFIG_DIR_WORK`): its account is not the owner's; absent, the host's own */
  workGhConfigDir?: string | null
  /** the command that puts a scripted fix's check in a test slot (`factory slot run`); empty: no fix that needs a check runs */
  slot?: string[]
  /** where the check probe's throwaway checkout is lent to its project, so a step host may take the run */
  trees?: LentTrees
  /** the clock of a fix's cooldown rule; the system's by default */
  now?: () => Date
  /** publish dates for the `deps` plan's cooldown; the registries by default */
  released?: Released
  /** the repo roots (`FACTORY_REPO_ROOTS`): the `about` probe reads a used project's checkout from them, not only beside the main checkout */
  repoRoots?: readonly string[]
  /** the host's registry of what runs on the mini (dotfiles `config/mini/services.yaml`): a job it names is registered for any repo */
  hostServices?: string
}

/** A probe that throws did not run: it is `failed`, never an error out of the sweep. */
async function guarded(run: () => Promise<Outcome>): Promise<Outcome> {
  try {
    return await run()
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error))
  }
}

/**
 * The I/O of the hygiene pass (`domains/hygiene/hygiene-model.ts`): a throwaway checkout of the default branch and the
 * deterministic probes over it. Nothing is edited, nothing leaves the machine except what `git fetch`, `bun outdated`,
 * `bun audit` and the version look-ups of the `deps` probe ask.
 */
export function createHygieneChecker(options: HygieneCheckerOptions): HygieneChecker {
  const tools: Tools = {
    ...defaultTools(options.git),
    ...(options.make ? { make: options.make } : {}),
    ...(options.bun ? { bun: options.bun } : {}),
    ...(options.fallow ? { fallow: options.fallow } : {}),
    ...(options.osv ? { osv: options.osv } : {}),
    ...(options.gh ? { gh: options.gh } : {}),
    ...(options.slot ? { slot: options.slot } : {}),
    ...(options.trees ? { lend: (tree: string, repo: string) => options.trees?.lend(tree, repo) ?? (() => {}) } : {}),
  }

  const { workGhConfigDir, repoRoots, hostServices } = options
  const released = options.released ?? registryReleased
  const clock = options.now ?? (() => new Date())

  /** Nothing can be pushed to an archived repo, so a finding on it has no end: one question before the probes, for all of them. */
  async function archivedOnGithub(path: string, work: boolean): Promise<boolean> {
    const repo = githubRepoOf((await gitTry(tools, path, ['remote', 'get-url', 'origin']))?.trim() ?? '')
    if (!repo) return false
    // A work repo is asked with the work account: the owner's gets no answer for it.
    const env = work && workGhConfigDir ? childEnv({ GH_CONFIG_DIR: workGhConfigDir }) : undefined
    return githubArchived({ tools, path, slug: `${repo.owner}/${repo.repo}`, ...(env ? { env } : {}) })
  }

  async function sweep(checkout: Checkout, options: SweepOptions = {}): Promise<SweepReport> {
    const { path } = checkout
    const now = new Date()
    // git writes a UTC committer date as `Z` or `+00:00` depending on its version; the record keeps one form, JavaScript's.
    const committed = (await gitTry(tools, path, ['log', '-1', '--format=%cI', 'HEAD']))?.trim()
    const lastCommitAt =
      committed && !Number.isNaN(Date.parse(committed)) ? new Date(committed).toISOString() : undefined
    // A repo that was idle when the pass was planned but has a commit now is swept in full: the monthly probes are not skipped for it.
    const planned = options.scope ?? 'full'
    const scope =
      planned === 'steady' && !isIdle({ lastCommitAt, idleAfterDays: options.idleAfterDays, now }) ? 'full' : planned
    const only = options.only
    const wanted = (probe: Probe): boolean => !only || only.includes(probe)
    // An opt-in probe runs only where the project names it (`hygiene.only`), never in a sweep of the whole catalogue.
    const planRuns = (probe: Probe): boolean =>
      runsIn(probe, scope) && wanted(probe) && (probe !== 'dependabot' || only?.includes(probe) === true)
    if (await archivedOnGithub(path, options.work === true)) {
      const runs = PROBES.filter(planRuns).flatMap((probe) =>
        (probe === 'probe' ? (options.probes ?? []).map((entry) => `probe:${entry.name}`) : [probe]).map(
          (covers): ProbeRun => ({ probe, outcome: 'skipped', detail: 'archived on GitHub', covers }),
        ),
      )
      return {
        ref: checkout.ref,
        scope,
        ...(lastCommitAt ? { lastCommitAt } : {}),
        runs,
        findings: [],
        stale: [],
        slop: [],
      }
    }
    const markdown = trackedMarkdown(tools, path)
    markdown.catch(() => {})
    const docs = markdown.then(livingDocs)
    docs.catch(() => {})
    const published = trackedPublished(tools, path).then(livingDocs)
    published.catch(() => {})
    const quick: Record<Exclude<Probe, 'check' | 'probe' | 'deadcode' | 'dependabot'>, () => Promise<Outcome>> = {
      advisories: () => advisoriesProbe(tools, path),
      links: async () => linksProbe(path, await docs),
      retired: async () => retiredProbe(tools, path, await markdown),
      project: () => projectProbe(tools, path, options.plan, options.work === true),
      deps: () => depsProbe(tools, path, registryLookup(tools), released),
      ci: () => ciProbe(tools, path),
      agentsmd: () => agentsmdProbe(tools, path),
      readme: () => readmeProbe(tools, path, { sells: options.readme === 'sells' }),
      about: () => aboutProbe(tools, path, { roots: repoRoots }),
      need: async () => needProbe(path, await published),
      offers: () => offersProbe(path, clock()),
      stale: () => staleProbe(tools, path),
      runrules: () => runrulesProbe(tools, path, hostServices),
      browser: () => browserProbe(tools, path),
      context: () => contextProbe(tools, path),
    }
    const optOut = new Map((options.skip ?? []).map((entry) => [entry.probe, entry.reason]))
    const names = (Object.keys(quick) as (keyof typeof quick)[]).filter(planRuns)
    // The documents the agent judges are read in the weekly pass only: the daily one files no judgment.
    const pages = options.pages ?? []
    const history =
      scope === 'full' && !only
        ? markdown
            .then((list) => judgedDocs(tools, path, list, pages))
            .then((list) => candidates(tools, path, list))
            .then(({ stale, slop }) => ({ stale: claiming(stale, pages), slop: claiming(slop, pages) }))
            .catch((error: unknown) => ({
              stale: [],
              slop: [],
              candidatesError: (error instanceof Error ? error.message : String(error)).slice(0, 200),
            }))
        : Promise.resolve({ stale: [], slop: [] })
    const [read, ...results] = await Promise.all([
      history,
      ...names.map(async (probe) => {
        const reason = optOut.get(probe)
        return [
          probe,
          reason === undefined ? await guarded(quick[probe]) : skipped(`the project opts out: ${reason}`),
        ] as const
      }),
    ])
    const outcomes = new Map<Probe, Outcome>(results)
    // A pass that reads the installed tree (`check`, `deadcode`) and does not run the `deps` probe installs the packages itself, once:
    // a steady pass, an `only` re-sweep and a project that opts out of `deps` all leave it out.
    const readsPackages =
      (runsIn('check', scope) && wanted('check')) || (runsIn('deadcode', scope) && wanted('deadcode'))
    const depsInstalls = names.includes('deps') && !optOut.has('deps')
    const installFailure = depsInstalls || !readsPackages ? undefined : await installPackages(tools, path)
    // After `deps`, never beside it: both install the checkout's packages, and two installs in one tree break each other.
    if (runsIn('deadcode', scope) && wanted('deadcode')) {
      const reason = optOut.get('deadcode')
      outcomes.set(
        'deadcode',
        reason === undefined
          ? await guarded(() => deadcodeProbe(tools, path))
          : skipped(`the project opts out: ${reason}`),
      )
    }
    if (runsIn('check', scope) && wanted('check')) {
      // A gate that cannot run for want of its dependencies says nothing about the branch: it is not a red check.
      const deps = outcomes.get('deps')
      outcomes.set(
        'check',
        options.skipCheck !== undefined
          ? skipped(`make check not run: ${options.skipCheck}`)
          : installFailure !== undefined
            ? failed(`not run: ${installFailure}`)
            : (deps?.outcome === 'failed' || deps?.unjudged?.includes('deps')) && deps.detail.startsWith('bun install')
              ? failed(`not run: ${deps.detail}`)
              : await guarded(() => checkProbe(tools, checkout)),
      )
    }

    let dependabot: DependabotRun[] = []
    if (planRuns('dependabot')) {
      const reason = optOut.get('dependabot')
      const ghConfigDir = options.work ? workGhConfigDir : null
      if (reason === undefined) {
        try {
          dependabot = await dependabotProbe(tools, path, { ghConfigDir, members: options.members })
        } catch (error) {
          dependabot = [
            { covers: 'dependabot', outcome: failed(error instanceof Error ? error.message : String(error)) },
          ]
        }
      } else dependabot = [{ covers: 'dependabot', outcome: skipped(`the project opts out: ${reason}`) }]
    }

    // The project's own probes run one after another, after the built-in ones: each is a make target of its own.
    const declared: { name: string; outcome: Outcome }[] = []
    if (runsIn('probe', scope) && wanted('probe')) {
      for (const probe of options.probes ?? []) {
        declared.push({ name: probe.name, outcome: await guarded(() => declaredProbe(tools, checkout, probe)) })
      }
    }

    const runs: ProbeRun[] = []
    const findings: ProbeFinding[] = []
    for (const probe of PROBES) {
      const list =
        probe === 'probe'
          ? declared.map((entry) => ({ covers: `probe:${entry.name}`, outcome: entry.outcome }))
          : probe === 'dependabot'
            ? dependabot
            : outcomes.has(probe)
              ? [{ covers: probe, outcome: outcomes.get(probe) ?? failed('did not run') }]
              : []
      for (const { covers, outcome } of list) {
        runs.push({
          probe,
          outcome: outcome.outcome,
          detail: outcome.detail,
          covers,
          ...(outcome.unjudged?.length ? { unjudged: outcome.unjudged } : {}),
          ...(outcome.partlyRun ? { partlyRun: true } : {}),
        })
        findings.push(...outcome.findings)
      }
    }
    // Every ecosystem's rows and every advisory with a fix are one refresh: filed only when it clears the bar.
    const folded = foldDependencies({
      findings,
      runs,
      thresholds: options.deps ?? HYGIENE_DEFAULTS.deps,
      holds: options.holds,
      now,
    })
    return {
      ref: checkout.ref,
      scope,
      ...(lastCommitAt ? { lastCommitAt } : {}),
      runs: folded.runs,
      findings: folded.findings,
      ...read,
    }
  }

  async function commitsSince(checkout: Checkout, ref: string): Promise<number | null> {
    const out = await gitTry(tools, checkout.path, ['rev-list', '--count', `${ref}..${checkout.ref}`])
    const count = Number.parseInt(out?.trim() ?? '', 10)
    return Number.isNaN(count) ? null : count
  }

  return {
    withCheckout: (repo, ref, use) => withCheckout(tools, options.repos, options.workDir, repo, ref, use),
    sweep,
    exportTree: (checkout, repo, dir) => exportTree(tools, options.repos, checkout, repo, dir),
    commitsSince,
    fix: (checkout, report, fixOptions) =>
      runFixes({
        tools,
        checkout,
        report,
        options: fixOptions,
        released,
        now: clock(),
        sweepAgain: (only) => sweep(checkout, { ...fixOptions.sweep, only }),
      }),
  }
}
