import { deepLink, errandPage } from '../domains/checkpoints/page.ts'
import type { ErrandId } from '../domains/errands/errand.ts'
import { matchKeyOf } from '../domains/errands/match.ts'
import { needOf } from '../domains/errands/need.ts'
import type { ErrandRecord } from '../domains/errands/ports.ts'
import { exchangeAfter, type Returner, ReturnWords, returnRefusal, whoOf } from '../domains/errands/return.ts'
import { changedReturnRefusal } from '../domains/errands/return-rules.ts'
import { refuseRunItYourself, type StatedNeed } from '../domains/errands/triage.ts'
import { key } from '../kernel/keys.ts'
import { err, ok } from '../kernel/result.ts'
import type { Host } from '../kernel/hands.ts'
import {
  applied,
  type CheckpointDeps,
  type CheckpointResult,
  type ErrandWritten,
  issueOf,
  moveOf,
  waitingOn,
} from './checkpoints.ts'
import { recordIn } from './issues.ts'

/** How long a returned request with an expiry lives. */
const RETURNED_EXPIRY_MS = 7 * 86_400_000

export interface ErrandReturning {
  errandId: ErrandId
  returner: Returner
  tried?: string | undefined
  say?: string | undefined
  /** the fields the caller passes new; every other one stays as it was */
  change?: {
    summary?: string | undefined
    detail?: string | undefined
    command?: string | undefined
    host?: Host | undefined
    doneWhen?: string | undefined
    need?: StatedNeed | undefined
  }
}

/**
 * `factory errand return`: a handed-back Errand goes back to him as the same matter, a new row that names the old one. No
 * rule for a declined, answered or repeated need applies. Only the lead's return on a working Issue makes that Issue wait.
 */
export async function returnErrand(
  deps: CheckpointDeps,
  input: ErrandReturning,
): Promise<CheckpointResult<ErrandWritten>> {
  const words = ReturnWords.safeParse({ tried: input.tried, say: input.say })
  if (!words.success) return err({ kind: 'invalid', detail: words.error.issues[0]?.message ?? 'invalid return' })
  const said = words.data.tried === undefined ? (words.data.say ?? '') : `I tried: ${words.data.tried}`
  const change = input.change ?? {}
  return deps.uow.run(async ({ work, checkpoints, errands }) => {
    const old = await errands.lockErrand(input.errandId)
    if (!old) return err({ kind: 'not_found', what: 'Errand', id: input.errandId })
    const { returner } = input
    const mine =
      returner.kind === 'lead' &&
      (old.issueId === returner.issueId ||
        (await errands.joinsOf(old.id)).some((join) => join.issueId === returner.issueId))
    const refused = returnRefusal(old, returner, mine)
    if (refused) return err(refused)
    const lead = returner.kind === 'lead' ? await issueOf(work, returner.issueId) : null
    const waits = lead !== null && lead.state === 'working'
    const found = await errands.returnOf(old.id)
    // locked before any Issue records a wait on it, so its close is serialised with this
    const earlier = found && (await errands.lockErrand(found.id))
    if (earlier?.doneAt)
      return err({ kind: 'invalid', detail: `Errand ${old.id} was returned already as ${earlier.id}: return that one` })

    // somebody returned it already and it is open: another Issue that shared the old one joins it, with its own words
    if (earlier) {
      // the Issue that raised it, or one that joined it
      const shares =
        lead !== null &&
        (earlier.issueId === lead.id || (await errands.joinsOf(earlier.id)).some((join) => join.issueId === lead.id))
      // nothing new to record: no lead, or one that waits on it already, or one not working that is on it
      if (lead === null || waitingOn(lead, 'errand', earlier.id) || (shares && !waits))
        return ok<ErrandWritten>({ result: 'replayed', errand: earlier, issue: lead ? moveOf(lead) : null })
      const joinedAt = deps.clock.now()
      if (!shares)
        await errands.joinErrand({
          errandId: earlier.id,
          issueId: lead.id,
          attempt: lead.attempt,
          joinedAt,
          key: key('errand_return_join', earlier.id, lead.id),
        })
      // the raiser that waits again is no longer a return with no wait
      await errands.recordExchange(
        earlier.id,
        exchangeAfter(earlier, { who: whoOf(returner, earlier), at: joinedAt, words: said }),
        waits && earlier.issueId === lead.id ? false : undefined,
      )
      let joinedMove = moveOf(lead)
      if (waits) {
        const recorded = applied(
          await recordIn(work, deps, {
            issueId: lead.id,
            key: key('errand_raised', earlier.id, lead.id),
            event: {
              kind: 'errand_raised',
              payload: { attempt: lead.attempt, errand: { id: earlier.id, summary: earlier.summary } },
              actor: 'lead',
            },
          }),
          'errand_raised',
        )
        if (!recorded.ok) return recorded
        joinedMove = moveOf(recorded.value.issue, recorded.value.effects)
      }
      const joined = (await errands.errand(earlier.id)) as ErrandRecord
      return ok<ErrandWritten>({ result: 'joined', errand: joined, issue: joinedMove })
    }

    const command = change.command ?? old.command
    const summary = change.summary ?? old.summary
    const detail = change.detail ?? old.detail
    // a new command with no host named is for the MacBook, as at a raise
    const host = change.host ?? (change.command === undefined ? old.host : 'macbook')
    // an attempt quoted on the way here still counts for the same command
    const tries =
      change.command === undefined
        ? (old.exchange ?? []).map((line) => line.words).filter((line) => line.startsWith('I tried: '))
        : []
    const tried = [words.data.tried, ...tries].filter(Boolean).join('\n') || undefined
    const next = { summary, detail, command, host, tried }
    // his own return is his word; anyone else's quotes the attempt, as a raise of the same command does
    const itself = returner.kind === 'actor' && (returner.by === 'owner' || returner.by === 'owner:hermes')
    const changed = [change.command, change.summary, change.detail, change.need, change.host].some(
      (f) => f !== undefined,
    )
    const no = itself
      ? null
      : changed
        ? changedReturnRefusal(
            {
              ...next,
              // only a place the caller states can be an empty one
              need: change.need ?? (command === null ? 'hands' : 'place'),
              check: old.checkCommand,
              doneWhen: change.doneWhen ?? old.doneWhen,
              needKey: null,
              about: old.about,
              thing: old.thing,
              join: null,
              tried: tried ?? '',
            },
            (waits ? lead.id : old.issueId) !== null,
            deps.macbookSsh ?? null,
          )
        : refuseRunItYourself(next)
    if (no) return err({ kind: 'invalid', detail: no })
    const rewritten = change.command !== undefined || change.summary !== undefined || change.need !== undefined
    const need = needOf({ summary, detail, command, host }, change.need ?? old.need)
    // a check that closed it would close it again at once
    const byCheck = old.closedBy === 'check'
    const repo = old.issueId ? (await issueOf(work, old.issueId))?.repo : old.source
    const at = deps.clock.now()
    const id = deps.ids.next('errand')
    const issueId = waits ? lead.id : old.issueId
    const issue = issueId ? await issueOf(work, issueId) : null
    // one open request holds a key: a newer one under it is the matter now
    if (issueId === null && old.requestKey !== null) {
      const newer = await errands.openByRequestKey(old.requestKey)
      if (newer)
        return err({
          kind: 'invalid',
          detail: `a newer request under the key ${JSON.stringify(old.requestKey)} is open: ${newer.id}. Nothing was returned.`,
        })
    }
    const stored = await errands.returnErrand(old.id, {
      id,
      key: key('errand_return', old.id),
      issueId,
      attempt: waits ? lead.attempt : old.attempt,
      raisedAt: at,
      exchange: exchangeAfter(old, { who: whoOf(returner, old), at, words: said }),
      unwaited: !waits && issueId !== null,
      // a newer request under the key would close a row its Issue waits on, with nobody ending that wait
      requestKey: issueId === null ? old.requestKey : null,
      expiresAt: old.expiresAt === null ? null : new Date(at.getTime() + RETURNED_EXPIRY_MS),
      summary,
      detail,
      command,
      host,
      doneWhen: change.doneWhen ?? (byCheck ? null : old.doneWhen),
      checkCommand: byCheck ? null : old.checkCommand,
      need: rewritten ? need : (old.need ?? need),
      // the card was written for the old ask
      newCard: rewritten || change.doneWhen !== undefined,
      matchKey:
        change.command === undefined && change.summary === undefined
          ? old.matchKey
          : matchKeyOf({ repo: repo ?? 'returned', needKey: null, command, summary }),
    })
    if (!stored) return err({ kind: 'invalid', detail: `Errand ${old.id} was returned already` })
    const errand = (await errands.errand(id)) as ErrandRecord
    let move = lead ? moveOf(lead) : null
    if (waits) {
      const recorded = applied(
        await recordIn(work, deps, {
          issueId: lead.id,
          key: key('errand_raised', id),
          event: {
            kind: 'errand_raised',
            payload: { attempt: lead.attempt, errand: { id, summary } },
            actor: 'lead',
          },
        }),
        'errand_raised',
      )
      if (!recorded.ok) return recorded
      move = moveOf(recorded.value.issue, recorded.value.effects)
    }
    // on his list by its row; an Issue's Errand is paged too, as when the screen lets one through
    if (issueId && issue)
      await checkpoints.planPage(
        errandPage({
          issue: { id: issueId, repo: issue.repo },
          link: deepLink(deps.consoleUrl, id),
          errand: id,
          summary,
          command,
          host,
          need: errand.need ?? need,
        }),
        at,
      )
    return ok<ErrandWritten>({ result: 'applied', errand, issue: move })
  })
}
