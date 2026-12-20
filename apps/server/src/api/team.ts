import {
  ErrorBody,
  type TEAM_END_STATES,
  TeamAnswerReply,
  TeamDeclineBody,
  TeamLogAnswer,
  TeamLogBody,
  TeamNoteBody,
  TeamNoteReply,
  TeamPauseBody,
  TeamPauseReply,
  TeamPauseView,
  TeamReferAnswer,
  TeamReferBody,
  TeamResumeBody,
  TeamTakeBody,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import type { z } from 'zod'
import type { TeamError, TeamUses } from '../app/team.ts'
import { ALL, type END_STATES, type PauseState, PLANNING } from '../domains/team/record.ts'
import { MEMBER_NAMES } from '../kernel/events.ts'
import type { PortError, Result } from '../kernel/result.ts'
import { callerOf, collabActorOf, memberOf } from './auth.ts'
import { errorResponses } from './errors.ts'

/** The team record's use cases as the routes see them; unbound (the OpenAPI document alone), the routes answer 503. */
export type TeamApi = TeamUses

/** The contract's end states and the record's are one list. */
const endStatesMatch: readonly (typeof TEAM_END_STATES)[number][] extends readonly (typeof END_STATES)[number][]
  ? readonly (typeof END_STATES)[number][] extends readonly (typeof TEAM_END_STATES)[number][]
    ? true
    : never
  : never = true
endStatesMatch satisfies true

const failure = (error: string, code: string): ErrorBody => ErrorBody.parse({ error, code })
const refuse = (status: number, error: string, code: string): Response =>
  Response.json(failure(error, code), { status })
const unwired = () => refuse(503, 'the team record is not wired in this process', 'unavailable')

const isMember = (name: string): boolean => (MEMBER_NAMES as readonly string[]).includes(name)

/**
 * Who the request writes as, for a verb that has a subject member (the shift's, the receiver's): a member only as itself
 * (naming another is 403), the owner and the orchestrator name the member. A name that is no member is 422.
 * `orPlanning`: a referral's answer, where the two also act for planning.
 */
function subject(request: Request, named: string | undefined, orPlanning = false): { name: string } | Response {
  const own = memberOf(request)
  if (own) {
    if (named !== undefined && named !== own) {
      return refuse(403, `the member token (${own}) may act only as itself, not as ${named}`, 'forbidden')
    }
    return { name: own }
  }
  if (named === undefined) {
    return refuse(
      422,
      'name the member: the owner and the orchestrator act for a member with member',
      'invalid_request',
    )
  }
  if (!isMember(named) && !(orPlanning && named === PLANNING)) {
    return refuse(422, `no member ${named}: the members are ${MEMBER_NAMES.join(', ')}`, 'invalid_request')
  }
  return { name: named }
}

/** The name a caller's own words are recorded under: a member as itself, a planning session (the orchestrator) as `planner`. */
function writerOf(request: Request): string {
  const own = memberOf(request)
  if (own) return own
  return callerOf(request) === 'orchestrator' ? 'planner' : 'owner'
}

function teamFailure(error: TeamError | PortError): Response {
  switch (error.kind) {
    case 'invalid':
      return refuse(422, error.detail, 'invalid_request')
    case 'unknown_referral':
      return refuse(404, `no referral ${error.referral}`, 'not_found')
    case 'not_receiver':
      return refuse(403, `referral ${error.referral} is ${error.receiver}'s to answer`, 'forbidden')
    case 'answered':
      return refuse(409, `referral ${error.referral} was ${error.answer} already`, 'refused')
    default:
      return refuse(503, error.detail, 'unavailable')
  }
}

const answer = (
  schema: { parse(value: unknown): unknown },
  result: Result<unknown, TeamError | PortError>,
): Response => (result.ok ? Response.json(schema.parse(result.value)) : teamFailure(result.error))

const viewOf = (state: PauseState): z.infer<typeof TeamPauseView> =>
  TeamPauseView.parse({
    all: state.all && { ...state.all, at: state.all.at.toISOString() },
    members: Object.fromEntries(
      Object.entries(state.members).map(([name, pause]) => [name, { ...pause, at: pause.at.toISOString() }]),
    ),
  })

/** Exactly one of `member` and `all`: the target, or the refusal. */
function targetOf(body: { member?: string | undefined; all?: boolean | undefined }): { target: string } | Response {
  if (body.all && body.member !== undefined) return refuse(422, 'name a member or all, not both', 'invalid_request')
  if (body.all) return { target: ALL }
  if (body.member === undefined) return refuse(422, 'name a member (member) or the whole team (all)', 'invalid_request')
  if (!isMember(body.member)) {
    return refuse(422, `no member ${body.member}: the members are ${MEMBER_NAMES.join(', ')}`, 'invalid_request')
  }
  return { target: body.member }
}

/**
 * The team's verbs: the shift line, referrals between members, free notes, and the stop. Policy rows: `log`, `refer`, `take`,
 * `decline`, `note` and `pause` are collab; `resume` is the owner's and the orchestrator's. A member pauses a member but never
 * `all`, and logs and answers only as itself.
 */
export const teamRoutes = (team: TeamApi | undefined) =>
  new Elysia({ prefix: '/v1/team' })
    .post(
      '/log',
      async ({ body, request }) => {
        if (!team) return unwired()
        const who = subject(request, body.member)
        if (who instanceof Response) return who
        return answer(
          TeamLogAnswer,
          await team.log({
            member: who.name,
            shift: body.shift,
            endState: body.endState,
            line: body.line,
            issues: body.issues ?? [],
          }),
        )
      },
      {
        body: TeamLogBody,
        response: { 200: TeamLogAnswer, ...errorResponses(422, 503) },
        detail: {
          operationId: 'team.log',
          summary:
            "a member's closing line of a shift: its end state (acted, nothing, handed, needs-owner, failed), one line of at most 280 characters, the Issues touched",
        },
      },
    )
    .post(
      '/refer',
      async ({ body, request }) => {
        if (!team) return unwired()
        const from = writerOf(request)
        if (!isMember(body.to) && body.to !== PLANNING) {
          return refuse(
            422,
            `no member ${body.to}: refer to ${PLANNING} or to a member (${MEMBER_NAMES.join(', ')})`,
            'invalid_request',
          )
        }
        if (body.to === from) return refuse(422, 'a member cannot refer to itself', 'invalid_request')
        if (body.to === PLANNING && from === 'planner') {
          return refuse(422, 'a planning session cannot refer to planning', 'invalid_request')
        }
        return answer(
          TeamReferAnswer,
          await team.refer({
            from,
            to: body.to,
            about: body.about,
            ask: body.ask,
            by: body.by,
            evidence: body.evidence,
          }),
        )
      },
      {
        body: TeamReferBody,
        response: { 200: TeamReferAnswer, ...errorResponses(422, 503) },
        detail: {
          operationId: 'team.refer',
          summary:
            "ask a member or planning for one thing about an Issue or subject, by a date: to, about, ask (one verb of the receiver), by, evidence; a member is woken and no one else, a paused one not at all; planning is not woken and the referral shows in the owner's Needs you",
        },
      },
    )
    .post(
      '/take',
      async ({ body, request }) => {
        if (!team) return unwired()
        const who = subject(request, body.member, true)
        if (who instanceof Response) return who
        return answer(
          TeamAnswerReply,
          await team.answer({ referral: body.referral, member: who.name, answer: 'taken' }),
        )
      },
      {
        body: TeamTakeBody,
        response: { 200: TeamAnswerReply, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'team.take', summary: 'the receiver takes a referral (its key from refer)' },
      },
    )
    .post(
      '/decline',
      async ({ body, request }) => {
        if (!team) return unwired()
        const who = subject(request, body.member, true)
        if (who instanceof Response) return who
        return answer(
          TeamAnswerReply,
          await team.answer({ referral: body.referral, member: who.name, answer: 'declined', reason: body.reason }),
        )
      },
      {
        body: TeamDeclineBody,
        response: { 200: TeamAnswerReply, ...errorResponses(404, 409, 422, 503) },
        detail: { operationId: 'team.decline', summary: 'the receiver declines a referral, with the reason' },
      },
    )
    .post(
      '/note',
      async ({ body, request }) => {
        if (!team) return unwired()
        return answer(TeamNoteReply, await team.note({ member: writerOf(request), text: body.text }))
      },
      {
        body: TeamNoteBody,
        response: { 200: TeamNoteReply, ...errorResponses(503) },
        detail: {
          operationId: 'team.note',
          summary: 'free words in the team record, from anyone; only a note of the owner wakes the Queue Manager',
        },
      },
    )
    .post(
      '/pause',
      async ({ body, request }) => {
        if (!team) return unwired()
        const target = targetOf(body)
        if (target instanceof Response) return target
        if (memberOf(request) && target.target === ALL) {
          return refuse(403, 'only the owner and the orchestrator may pause the whole team', 'forbidden')
        }
        const by = collabActorOf(request)
        const paused = await team.pause({ member: writerOf(request), target: target.target, reason: body.reason, by })
        return answer(
          TeamPauseReply,
          paused.ok ? { ok: true, value: { target: target.target, by, pause: viewOf(paused.value) } } : paused,
        )
      },
      {
        body: TeamPauseBody,
        response: { 200: TeamPauseReply, ...errorResponses(422, 503) },
        detail: {
          operationId: 'team.pause',
          summary:
            "stop a member (member) or the whole team (all) with a reason; the member's token is refused 403 naming it until resume. The setter is recorded; all is the owner's and the orchestrator's",
        },
      },
    )
    .post(
      '/resume',
      async ({ body, request }) => {
        if (!team) return unwired()
        const target = targetOf(body)
        if (target instanceof Response) return target
        const by = collabActorOf(request)
        const resumed = await team.resume({ member: writerOf(request), target: target.target, by })
        return answer(
          TeamPauseReply,
          resumed.ok ? { ok: true, value: { target: target.target, by, pause: viewOf(resumed.value) } } : resumed,
        )
      },
      {
        body: TeamResumeBody,
        response: { 200: TeamPauseReply, ...errorResponses(422, 503) },
        detail: {
          operationId: 'team.resume',
          summary: "lift a member's stop (member), or every stop (all: the whole team's and each member's)",
        },
      },
    )
