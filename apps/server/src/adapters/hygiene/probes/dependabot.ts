import * as z from 'zod'
import { ESCALATED_LABEL, dependabotProcedure } from '../../../domains/hygiene/dependabot.ts'
import { childEnv } from '../../process.ts'
import { exec, gitTry, type Tools } from '../git.ts'
import { type Outcome, clean, failed, finding, found } from './finding.ts'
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

/**
 * The open Dependabot pull requests of the repo's `origin` on GitHub, read through `gh`: the answer is GitHub's, never the
 * checkout's. Open ones are red, a line each, unless they carry the `escalated` label: a held one is named in the run's detail and
 * raises no finding, so when every open one is held the run is green and the Issue heals by the lifecycle. A `gh` that fails, answers
 * what cannot be read or finds no GitHub remote is a failed run, never green.
 */
export async function dependabotProbe(tools: Tools, path: string, options: DependabotOptions = {}): Promise<Outcome> {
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
      'app/dependabot',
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
  return found(`${countText} open Dependabot pull request(s)${heldNote}`, [
    {
      ...finding('dependabot', 'dependabot', 'Dependabot pull requests are open', lines, open.length),
      reproduce: `gh pr list --repo ${slug} --author app/dependabot --state open`,
      plan: dependabotProcedure(),
    },
  ])
}
