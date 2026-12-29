import { basename } from 'node:path'
import { cleanText, cleanBody, type Filer } from '@software-factory/contract'
import {
  amendedSheet,
  changedFacts,
  currentSheet,
  type Fact,
  factsOf,
  type SheetChange,
  sheetText,
  STEWARD_KEY,
} from '../kernel/sheet.ts'
import type { Actor, CollabActor, PlanActor } from '../kernel/events.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import type { IssueId } from '../kernel/ids.ts'
import { replay } from '../domains/work/machine.ts'
import { type Key, key } from '../kernel/keys.ts'
import { givenName } from '../kernel/name.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { type IssueWriteError, type IssueWrites, type Recorded, recordIn, type WriteDeps } from './issues.ts'

type Deps = WriteDeps & { uow: IssueWrites }

/** What the request names wrongly: nothing is stored. */
export type AmendRefused = { kind: 'amend_refused'; detail: string }

export interface AmendInput {
  issueId: IssueId
  /** the whole new facts object */
  facts?: Record<string, unknown> | undefined
  /** single keys as `<key>=<value>`; an empty value removes the key */
  set?: readonly string[] | undefined
  /** the new free text */
  text?: string | undefined
  reason: string
  /** the filer's principals, or a loop of the factory changing what it filed */
  actor: CollabActor | 'factory'
  call?: string | undefined
  /** the calling session, as the request said it */
  filer?: Filer | undefined
}

const refused = (detail: string) => err<AmendRefused>({ kind: 'amend_refused', detail })

const NOT_YOURS = `${STEWARD_KEY} is the plan steward's key, not a filer's: put it under another name (\`--set ${STEWARD_KEY}=\` removes what the steward wrote)`

/** The change a filer asked for, or why it is none. The steward's key a filer may only remove. */
function filerChange(input: Pick<AmendInput, 'facts' | 'set' | 'text'>): Result<SheetChange, AmendRefused> {
  if (input.facts && input.set?.length)
    return refused('facts is the whole new object and set changes single keys: give one')
  if (!input.facts && !input.set?.length && input.text === undefined) {
    return refused('nothing to change: give facts, set or text')
  }
  if (input.facts && Object.hasOwn(input.facts, STEWARD_KEY)) return refused(NOT_YOURS)
  const set: Fact[] = []
  for (const given of input.set ?? []) {
    const at = given.indexOf('=')
    const name = given.slice(0, at).trim()
    if (at < 0 || !name) return refused(`set takes <key>=<value>, got: ${given.slice(0, 200)}`)
    const value = given.slice(at + 1)
    if (name === STEWARD_KEY && value !== '') return refused(NOT_YOURS)
    set.push({ name, value })
  }
  return ok({
    ...(input.facts ? { facts: factsOf(input.facts) } : {}),
    ...(set.length > 0 ? { set } : {}),
    ...(input.text === undefined ? {} : { body: cleanBody(input.text) }),
  })
}

/**
 * Reads the facts as the log leaves them, applies the change and records `amended` with the whole of them, in one
 * transaction. The write names the version that read saw (`decidedOn`), so a write that came between is a
 * `version_conflict` and two amends never lose one another. The machine decides whether the Issue takes it (a closed one
 * refuses) and whether a lead hears it.
 */
function record(
  deps: Deps,
  input: {
    issueId: IssueId
    change: SheetChange
    reason: string
    actor: CollabActor | Extract<Actor, 'factory' | 'steward' | 'plan-steward'>
    call?: string | undefined
    filer?: Filer | undefined
  },
): Promise<Result<Recorded, IssueWriteError | PortError>> {
  const eventKey = key('amended', input.issueId, input.actor, input.call ?? deps.ids.next('call'))
  return deps.uow.run<Recorded, IssueWriteError>(({ work }) => amendIn(work, deps, { ...input, key: eventKey }))
}

/** One `amended` event on the facts as the log leaves them, inside a transaction the caller holds. */
async function amendIn(
  work: WorkStore,
  deps: WriteDeps,
  input: {
    issueId: IssueId
    key: Key
    change: SheetChange
    reason: string
    actor: Actor
    filer?: Filer | undefined
    title?: string | undefined
    planNote?: string | undefined
    checkpoint?: 'gate' | undefined
  },
): Promise<Result<Recorded, IssueWriteError>> {
  const history = await work.history(input.issueId)
  if (!history) return err({ kind: 'unknown_issue', issueId: input.issueId })
  const current = currentSheet(history)
  const sheet = amendedSheet(current.sheet, input.change)
  return recordIn(work, deps, {
    issueId: input.issueId,
    key: input.key,
    decidedOn: history.at(-1)?.version,
    event: {
      kind: 'amended',
      payload: {
        text: sheetText(sheet),
        sheet,
        changed: changedFacts(current.sheet, sheet),
        ...(sheet.body === current.sheet.body ? {} : { body: sheet.body }),
        replaces: current.notes,
        reason: input.reason,
        ...(input.filer ? { filer: input.filer } : {}),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.planNote === undefined ? {} : { planNote: input.planNote }),
        ...(input.checkpoint === undefined ? {} : { checkpoint: input.checkpoint }),
      },
      actor: input.actor,
    },
  })
}

/** A planning commit changes the title and facts of the Issue its row filed; only the keys the file changed are set. */
export function amendFromPlan(
  work: WorkStore,
  deps: WriteDeps,
  input: {
    issueId: IssueId
    key: Key
    actor: PlanActor
    reason: string
    set: Fact[]
    title?: string | undefined
    planNote?: string | undefined
    checkpoint?: 'gate' | undefined
  },
): Promise<Result<Recorded, IssueWriteError>> {
  const { set, ...rest } = input
  return amendIn(work, deps, { ...rest, change: { set } })
}

/** `issue amend`: the owner, or a session under his token, changes what an Issue was filed with; a loop its own filing. */
export async function amendIssue(
  deps: Deps,
  input: AmendInput,
): Promise<Result<Recorded, AmendRefused | IssueWriteError | PortError>> {
  const change = filerChange(input)
  if (!change.ok) return change
  const { issueId, reason, actor, call, filer } = input
  return record(deps, { issueId, change: change.value, reason, actor, call, filer })
}

/**
 * For a caller inside the server: writes the one key that is its own, `steward`, and never a filer's. An empty value
 * removes it, so one amend undoes what it added. The actor is the steward's, or the plan steward loop's.
 */
export function amendStewardKey(
  deps: Deps,
  input: {
    issueId: IssueId
    value: string
    reason: string
    call?: string | undefined
    actor?: 'steward' | 'plan-steward' | undefined
  },
): Promise<Result<Recorded, IssueWriteError | PortError>> {
  return record(deps, {
    issueId: input.issueId,
    change: { set: [{ name: STEWARD_KEY, value: input.value }] },
    reason: input.reason,
    actor: input.actor ?? 'steward',
    call: input.call,
  })
}

export interface NameInput {
  issueId: IssueId
  name: string
  actor: CollabActor
  call?: string | undefined
  filer?: Filer | undefined
}

/**
 * `issue name`: the short name pages show, cut to the rules of a name (`kernel/name.ts`), never refused for its length.
 * `notice` says what was stored when it is not what was given.
 */
export async function nameIssue(
  deps: Deps,
  input: NameInput,
): Promise<Result<Recorded & { notice?: string }, AmendRefused | IssueWriteError | PortError>> {
  const eventKey = key('named', input.issueId, input.actor, input.call ?? deps.ids.next('call'))
  return deps.uow.run<Recorded & { notice?: string }, AmendRefused | IssueWriteError>(async ({ work }) => {
    const history = await work.history(input.issueId)
    if (!history) return err({ kind: 'unknown_issue', issueId: input.issueId })
    const { name, notice } = givenName(cleanText(input.name), basename(replay(input.issueId, history).repo))
    if (!name) return refused('the name has no words')
    const recorded = await recordIn(work, deps, {
      issueId: input.issueId,
      key: eventKey,
      event: { kind: 'named', payload: { name, ...(input.filer ? { filer: input.filer } : {}) }, actor: input.actor },
    })
    return recorded.ok && notice ? ok({ ...recorded.value, notice }) : recorded
  })
}
