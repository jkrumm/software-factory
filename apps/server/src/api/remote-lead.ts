import { FILER_HEADER, filerHeader } from '@software-factory/contract'
import { Elysia } from 'elysia'
import type { MarksVerbs } from '../app/marks-verbs.ts'
import type { CheckpointUses } from '../app/checkpoints-uses.ts'
import { leadKey, parseLeadKey } from '../domains/leads/names.ts'
import type { IssueId } from '../kernel/ids.ts'
import type { OpenProjects } from './checkpoints.ts'
import { issueRef } from './issue-ref.ts'
import { type RemoteScope, remoteRuleFor } from './policy.ts'

/** The attempt a socket of a lead on another machine stands for; its repo is the Issue's project name. */
export interface RemoteLead {
  issue: IssueId
  attempt: number
  repo: string
}

const marked = new WeakMap<Request, RemoteLead>()

/** The lead whose socket a request arrived on; null for a request of the TCP listener. */
export const remoteLeadOf = (request: Request): RemoteLead | null => marked.get(request) ?? null

/**
 * The request as the app gets it from a lead's socket: any presented token is dropped, and the session it says it comes
 * from is the lead's own, whatever it claimed.
 */
export function asRemoteLead(request: Request, lead: RemoteLead): Request {
  const headers = new Headers(request.headers)
  headers.delete('authorization')
  headers.set(FILER_HEADER, filerHeader({ session: leadKey(lead.issue, lead.attempt) }) ?? '')
  const passed = new Request(request, { headers })
  marked.set(passed, lead)
  return passed
}

/** What the checks read of who owns a thing; absent, everything that needs it is refused. */
export interface RemoteFacts {
  checkpoints?: Pick<CheckpointUses, 'decision' | 'artifact' | 'errandIssues'> | undefined
  marks?: Pick<MarksVerbs, 'show'> | undefined
  openProjects?: OpenProjects | undefined
}

interface Asked {
  lead: RemoteLead
  facts: RemoteFacts
  params: Record<string, string | undefined>
  query: Record<string, unknown>
  body: Record<string, unknown>
}

/** Null lets the call through; a sentence refuses it. */
type Verdict = string | null

type ArtifactId = Parameters<CheckpointUses['artifact']>[0]['artifactId']
type DecisionId = Parameters<CheckpointUses['decision']>[0]
type ErrandId = Parameters<CheckpointUses['errandIssues']>[0]

/** Thrown where a record could not be read: no verdict either way, so the caller retries (503). */
class Unread extends Error {}

type Found<T> = { ok: true; value: T } | { ok: false; error: { kind: string } }

/** The record, null where there is none; a read that failed is neither. */
function found<T>(read: Found<T>): T | null {
  if (read.ok) return read.value
  if (read.error.kind === 'not_found' || read.error.kind === 'unknown_mark') return null
  throw new Unread(read.error.kind)
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const isOwnIssue = (lead: RemoteLead, ref: unknown): boolean => issueRef(text(ref)) === lead.issue
const ownPlan = (lead: RemoteLead, plan: unknown): boolean => text(plan).startsWith(`${lead.repo}/`)
const given = (value: unknown): boolean => value !== undefined && value !== null

const NOT_ITS_ISSUE = 'it is about another Issue'

/** A command or check is shell text the server runs on the mini. */
const noCommand = (body: Record<string, unknown>): Verdict =>
  ['check', 'command', 'cmd', 'doneWhen', 'run', 'look'].some((field) => given(body[field]))
    ? 'it carries no command and no check: the server would run it on the mini'
    : null

/**
 * Its Issue owns it, or no Issue does and a lead of its Issue wrote it. A link to its Issue lets it read, never write:
 * the artifact stays another's.
 */
async function ownsArtifact({ lead, facts, params }: Asked, access: 'read' | 'write'): Promise<boolean> {
  if (!facts.checkpoints) return false
  const artifactId = text(params.id) as ArtifactId
  const detail = found(await facts.checkpoints.artifact({ artifactId, revision: null }))
  if (!detail) return false
  if (access === 'read' && detail.links.includes(lead.issue)) return true
  if (detail.artifact.issueId !== null) return detail.artifact.issueId === lead.issue
  return detail.revisions.some((revision) => parseLeadKey(revision.filer?.session ?? '')?.issue === lead.issue)
}

const NOT_ITS_ARTIFACT = 'the artifact is not its own'

/** Raised by the lead's Issue, or joined by it. */
async function ownErrand({ lead, facts, params }: Asked): Promise<Verdict> {
  const id = text(params.id) as ErrandId
  const issues = facts.checkpoints ? found(await facts.checkpoints.errandIssues(id)) : null
  return issues?.includes(lead.issue) ? null : 'the Errand is not one its Issue raised or joined'
}

const namesOwnIssue = ({ lead, body }: Asked): Verdict =>
  isOwnIssue(lead, body.issue) ? null : 'the body names its own Issue'

const CHECKS: Record<RemoteScope, (asked: Asked) => Verdict | Promise<Verdict>> = {
  any: () => null,
  issue: ({ lead, params }) => (isOwnIssue(lead, params.id) ? null : NOT_ITS_ISSUE),
  issues: ({ lead, query }) =>
    text(query.ids)
      .split(',')
      .every((id) => isOwnIssue(lead, id))
      ? null
      : NOT_ITS_ISSUE,
  'issue-query': ({ lead, query }) => (isOwnIssue(lead, query.issue) ? null : 'it lists its own Issue only (issue=)'),
  decision: async ({ lead, facts, params }) => {
    if (!facts.checkpoints) return NOT_ITS_ISSUE
    const decision = found(await facts.checkpoints.decision(text(params.id) as DecisionId))
    return decision?.issueId === lead.issue ? null : NOT_ITS_ISSUE
  },
  'artifact-read': async (asked) => ((await ownsArtifact(asked, 'read')) ? null : NOT_ITS_ARTIFACT),
  artifact: async (asked) => ((await ownsArtifact(asked, 'write')) ? null : NOT_ITS_ARTIFACT),
  'artifact-new': ({ lead, body }) => {
    const issues = Array.isArray(body.issue) ? body.issue : []
    const plans = Array.isArray(body.plan) ? body.plan : []
    if (body.repo !== lead.repo) return 'it files under its own repo'
    if (given(body.key)) return 'it files without a key: a key replaces an older artifact'
    if (!issues.every((issue) => isOwnIssue(lead, issue))) return NOT_ITS_ISSUE
    return plans.every((plan) => ownPlan(lead, plan)) ? null : 'the plan is of another project'
  },
  'artifact-link': async (asked) => {
    const { lead, body } = asked
    if (!(await ownsArtifact(asked, 'write'))) return NOT_ITS_ARTIFACT
    if (given(body.issue) && !isOwnIssue(lead, body.issue)) return NOT_ITS_ISSUE
    const plans = Array.isArray(body.plan) ? body.plan : []
    return plans.every((plan) => ownPlan(lead, plan)) ? null : 'the plan is of another project'
  },
  errand: ownErrand,
  'errand-raise': ({ lead, params, body }) => (isOwnIssue(lead, params.id) ? noCommand(body) : NOT_ITS_ISSUE),
  'errand-request': async (asked) => {
    const { lead, body } = asked
    const refused = noCommand(body) ?? namesOwnIssue(asked)
    if (refused) return refused
    if (given(body.key)) return 'it asks without a key: a key replaces an older request'
    if (given(body.repo) && body.repo !== lead.repo) return 'it asks for its own repo'
    return given(body.plan) && !ownPlan(lead, body.plan) ? 'the plan is of another project' : null
  },
  'errand-done': async (asked) => noCommand(asked.body) ?? namesOwnIssue(asked) ?? (await ownErrand(asked)),
  'errand-return': async (asked) => noCommand(asked.body) ?? namesOwnIssue(asked) ?? (await ownErrand(asked)),
  mark: async ({ lead, facts, params }) => {
    const n = /^(?:mark_)?([1-9][0-9]*)$/.exec(text(params.id))?.[1]
    if (!facts.marks || !n) return 'the mark is not its own'
    const mark = found(await facts.marks.show(Number(n)))
    return mark?.issueId === lead.issue ? null : 'the mark is not its own'
  },
  project: ({ lead, params }) =>
    params.name === lead.repo || ownPlan(lead, params.name) ? null : 'it reads its own project',
  chain: ({ lead, query }) => {
    if (given(query.issue) && !isOwnIssue(lead, query.issue)) return NOT_ITS_ISSUE
    if (given(query.repo) && query.repo !== lead.repo) return 'it reads the chain of its own project'
    return given(query.issue) || given(query.repo) ? null : 'it reads the chain of its own Issue or repo'
  },
  signal: async ({ lead, facts, body }) => {
    const [kind, who] = text(body.from).split(':')
    if (kind !== 'agent') return 'it files as an agent'
    if (given(body.filer) && !isOwnIssue(lead, body.filer)) return NOT_ITS_ISSUE
    const open = facts.openProjects ? await facts.openProjects() : []
    const named = [who, body.repo].filter(given)
    return named.every((repo) => open.some((project) => project.name === repo))
      ? null
      : 'it files for a project the factory knows that is no work project'
  },
  'merge-window': ({ lead, body }) => (body.project === lead.repo ? null : 'it records its own repo'),
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}

const refused = (status: number, error: string, code: string): Response => Response.json({ error, code }, { status })

/**
 * Holds a call from a lead's socket to what is its own, after `auth` let its route through and the request passed its
 * contract. A request of the TCP listener passes untouched.
 */
export const remoteLeadScope = (facts: RemoteFacts) =>
  new Elysia({ name: 'remote-lead-scope' }).onBeforeHandle(
    { as: 'global' },
    async ({ request, route, params, query, body }) => {
      const lead = remoteLeadOf(request)
      const rule = lead && remoteRuleFor(request.method, route)
      if (!lead || !rule) return
      const asked: Asked = {
        lead,
        facts,
        params: record(params) as Asked['params'],
        query: record(query),
        body: record(body),
      }
      let verdict: Verdict
      try {
        const attempt = asked.body.attempt
        verdict =
          given(attempt) && attempt !== lead.attempt
            ? 'the attempt is not the one of this socket'
            : await CHECKS[rule.scope](asked)
      } catch (error) {
        if (!(error instanceof Unread)) throw error
        return refused(503, `the record could not be read (${error.message}): ask again`, 'unavailable')
      }
      if (verdict === null) return
      const who = `the lead of ${lead.issue}, attempt ${lead.attempt},`
      return refused(403, `${who} may not use ${request.method} ${route}: ${verdict}`, 'forbidden')
    },
  )
