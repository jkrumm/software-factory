import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DEPENDABOT_LOGIN, type ProjectMember } from '@software-factory/contract/project'
import { memberDirectory } from '@software-factory/project-lint'
import * as z from 'zod'
import { ESCALATED_LABEL, dependabotProcedure, memberLines } from '../../../domains/hygiene/dependabot.ts'
import { childEnv } from '../../process.ts'
import { exec, gitTry, type Tools } from '../git.ts'
import { type Outcome, clean, failed, finding, found, unjudging } from './finding.ts'
import { githubRepoOf } from './github-repo.ts'

const LIST_TIMEOUT_MS = 60_000
/** more open pull requests than this are a batch nobody reads in one Issue: the finding lists and counts this many and says "more than" */
const MAX_LISTED = 100
/** one listing reads this many open pull requests, held ones included: a full listing is never read as the whole, so held ones cannot hide an unheld one beyond the cap */
const FETCH_LIMIT = 1000

const PullRequests = z.array(
  z.looseObject({
    number: z.number().int(),
    title: z.string(),
    url: z.string(),
    createdAt: z.string(),
    labels: z.array(z.looseObject({ name: z.string() })).default([]),
  }),
)
type PullRequest = z.infer<typeof PullRequests>[number]

/** A pull request a person owns: escalated to Jira by the procedure, labelled so (`ESCALATED_LABEL`). It is held, not red. */
const isHeld = (pr: PullRequest): boolean => pr.labels.some((label) => label.name === ESCALATED_LABEL)

/** What the probe reads of the host: the `gh` account of a work repo (`FACTORY_GH_CONFIG_DIR_WORK`), absent for the owner's own. */
export interface DependabotOptions {
  ghConfigDir?: string | null
}

/** The pull requests of one repo are one finding under its own key: the project's own `dependabot`, a member's `dependabot:<path>`. */
interface Target {
  key: string
  /** absent: the project's own repo */
  member?: ProjectMember
  /** the project has members: the procedure is shared by the findings of the batch */
  shared?: boolean
}

/**
 * The open Dependabot pull requests of the `origin` of `path` on GitHub, read through `gh`: the answer is GitHub's, never
 * the checkout's. Open ones are red, a line each, unless they carry the `escalated` label: a held one is named in the run's
 * detail and raises no finding, so when every open one is held the run is green and the Issue heals by the lifecycle. A
 * `gh` that fails, answers what cannot be read or finds no GitHub remote is a failed run, never green.
 */
async function pullsOf(tools: Tools, path: string, options: DependabotOptions, target: Target): Promise<Outcome> {
  const remote = await gitTry(tools, path, ['remote', 'get-url', 'origin'])
  const repo = remote === undefined ? undefined : githubRepoOf(remote)
  if (!repo) return failed('origin is not a github.com remote: the pull requests cannot be listed')
  const slug = `${repo.owner}/${repo.repo}`
  const env = childEnv(options.ghConfigDir ? { GH_CONFIG_DIR: options.ghConfigDir } : {})
  const listed = await exec(
    [
      tools.gh,
      'pr',
      'list',
      '--repo',
      slug,
      '--author',
      DEPENDABOT_LOGIN,
      '--state',
      'open',
      '--limit',
      String(FETCH_LIMIT),
      '--json',
      'number,title,url,createdAt,labels',
    ],
    LIST_TIMEOUT_MS,
    path,
    env,
  )
  if (listed.exitCode !== 0)
    return failed(`gh pr list failed (exit ${listed.exitCode}): the pull requests cannot be listed`)
  let parsed: ReturnType<typeof PullRequests.safeParse>
  try {
    parsed = PullRequests.safeParse(JSON.parse(listed.stdout))
  } catch {
    return failed('gh pr list answered something that is not JSON')
  }
  if (!parsed.success) return failed('gh pr list answered a shape the probe does not read')
  const all = [...parsed.data].sort((a, b) => a.number - b.number)
  const more = all.length >= FETCH_LIMIT
  const heldAll = all.filter(isHeld)
  const unheld = all.filter((pr) => !isHeld(pr))
  const open = unheld.slice(0, MAX_LISTED)
  const heldNote = heldAll.length
    ? `; ${heldAll.length} held as ${ESCALATED_LABEL}: ${heldAll
        .slice(0, MAX_LISTED)
        .map((pr) => `#${pr.number} (${pr.labels.map((label) => label.name).join(', ')})`)
        .join(', ')}${heldAll.length > MAX_LISTED ? ', and more' : ''}`
    : ''
  if (more && open.length === 0)
    return failed(
      `every one of the first ${FETCH_LIMIT} open Dependabot pull requests is held: the rest cannot be read`,
    )
  if (open.length === 0)
    return clean(
      heldAll.length ? `no open Dependabot pull request is red${heldNote}` : 'no open Dependabot pull request',
    )
  const countText = more
    ? `more than ${FETCH_LIMIT}`
    : unheld.length > MAX_LISTED
      ? `more than ${MAX_LISTED}`
      : `${open.length}`
  const lines = open.map((pr) => {
    const labels = pr.labels.map((label) => label.name)
    return `#${pr.number} ${pr.title} (opened ${pr.createdAt.slice(0, 10)}${labels.length ? `, ${labels.join(', ')}` : ''}) ${pr.url}`
  })
  const { member } = target
  const title = member ? `Dependabot pull requests are open in ${member.path}` : 'Dependabot pull requests are open'
  return found(`${countText} open Dependabot pull request(s)${heldNote}`, [
    {
      ...finding('dependabot', target.key, title, lines, open.length),
      reproduce: `gh pr list --repo ${slug} --author app/dependabot --state open`,
      // a home project's findings share one procedure, so no section's share of the batch cuts it off
      ...(target.shared
        ? { ...(member ? { plan: memberLines(member) } : {}), procedure: dependabotProcedure() }
        : { plan: dependabotProcedure() }),
    },
  ])
}

/** One run of the probe: `covers` is the finding key it speaks for. */
export interface DependabotRun {
  covers: string
  outcome: Outcome
}

/** A member is read in its own clone under the project's main checkout; one that cannot be is a failed run that names it. */
async function memberPulls(
  tools: Tools,
  checkout: string,
  options: DependabotOptions,
  member: ProjectMember,
): Promise<DependabotRun> {
  const covers = `dependabot:${member.path}`
  const named = (outcome: Outcome): DependabotRun => ({
    covers,
    outcome: { ...outcome, detail: `${member.path}: ${outcome.detail}` },
  })
  const directory = await memberDirectory(checkout, member.path)
  if (!directory.ok)
    return named(
      failed(directory.why === 'outside' ? 'the path leads out of the checkout' : 'there is no such checkout'),
    )
  // without a clone of its own git would answer with the project's origin
  if (!existsSync(join(directory.dir, '.git'))) return named(failed('the directory is no git checkout'))
  return named(await pullsOf(tools, directory.dir, options, { key: covers, member, shared: true }))
}

/**
 * The `dependabot` probe: one run for the project's own repo and one for each member of a home project (`members`), each
 * with its own key, so each heals by itself and one that cannot be read hides none of the others. The own run's key is a
 * prefix of the members', so it leaves theirs unjudged. A project without members has the one run it always had.
 */
export async function dependabotProbe(
  tools: Tools,
  path: string,
  options: DependabotOptions & { members?: readonly ProjectMember[] } = {},
): Promise<DependabotRun[]> {
  const members = options.members ?? []
  const own = await pullsOf(tools, path, options, { key: 'dependabot', shared: members.length > 0 })
  if (members.length === 0) return [{ covers: 'dependabot', outcome: own }]
  // the members are git-ignored clones: they are in the main checkout, never in the pass's throwaway worktree
  const common = await gitTry(tools, path, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const checkout = common === undefined ? undefined : dirname(common.trim())
  const runs = await Promise.all(
    members.map((member) =>
      checkout === undefined
        ? Promise.resolve({
            covers: `dependabot:${member.path}`,
            outcome: failed(`${member.path}: the project's main checkout cannot be read`),
          })
        : memberPulls(tools, checkout, options, member),
    ),
  )
  return [
    {
      covers: 'dependabot',
      outcome: unjudging(
        own,
        runs.map((run) => run.covers),
      ),
    },
    ...runs,
  ]
}
