import { describe, expect, test } from 'bun:test'
import type { Actor } from '../../src/kernel/events.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { type AnyIssueEvent, type EventKind, type IssueEvent, parseIssueEvent } from '../../src/domains/work/events.ts'
import { filedIssue } from '../../src/domains/work/explore.ts'
import type { Issue } from '../../src/domains/work/issue.ts'
import { type AppliedRecord, apply, type Decided, file, replay } from '../../src/domains/work/machine.ts'

const ID = 'issue_7' as IssueId
const NOW = new Date('2026-03-01T12:00:00Z')

const ev = <K extends EventKind>(kind: K, payload: IssueEvent<K>['payload'], actor: Actor) =>
  ({ kind, payload, actor }) as AnyIssueEvent

/** Applies each event in turn; every one must apply. The Issue and every step's effects. */
function drive(events: AnyIssueEvent[], start: Issue = filedIssue(ID), now = NOW) {
  let issue = start
  const effects: string[] = []
  for (const event of events) {
    const decided = apply(issue, event, { now })
    if (decided.result !== 'applied')
      throw new Error(`${event.kind} in ${issue.state}: ${decided.result} (${decided.detail})`)
    effects.push(...decided.effects.map((e) => e.key))
    issue = decided.issue
  }
  return { issue, effects }
}

const settledAndWorking = [ev('settled', {}, 'factory'), ev('admitted', {}, 'factory')]
const detail = (decided: Decided) =>
  decided.result === 'applied' ? decided.result : `${decided.result}: ${decided.detail}`

describe('the paths', () => {
  test('filed to closed through a ship and a passed watch', () => {
    const { issue, effects } = drive([
      ...settledAndWorking,
      ev('lead_started', { attempt: 1, terminal: 'lead-7-1' }, 'factory'),
      ev('shipped', { attempt: 1 }, 'lead'),
      ev('watch_passed', { watch: 1 }, 'factory'),
    ])
    expect(issue).toMatchObject({ state: 'closed', outcome: 'done', version: 6, attempt: 1, watch: 1 })
    expect(effects).toEqual(['start_lead:issue_7:1', 'start_watch:issue_7:1', 'finalize:issue_7:1:closed'])
  })

  test('a lead gone twice starts the next attempt; the third time is a stall the steward restarts', () => {
    const gone = (attempt: number) => ev('lead_gone', { attempt, detail: 'its terminal ended' }, 'factory')
    const admit = ev('admitted', {}, 'factory')
    const { issue, effects } = drive([...settledAndWorking, gone(1), admit, gone(2), admit, gone(3)])
    expect(issue).toMatchObject({ state: 'waiting', attempt: 3, restarts: 2, wait: { reason: 'lead_gone' } })
    expect(effects).toEqual([
      'start_lead:issue_7:1',
      'finalize:issue_7:1',
      'start_lead:issue_7:2',
      'finalize:issue_7:2',
      'start_lead:issue_7:3',
    ])
    const since = issue.wait?.since ?? 0
    const restarted = drive([ev('woken', { since, detail: 'the steward restarts it' }, 'steward')], issue)
    expect(restarted.issue.state).toBe('queued')
    expect(restarted.effects).toEqual(['finalize:issue_7:3'])
  })

  test('the third regression is a stall, not another round with the lead', () => {
    const regress = (watch: number) => ev('regressed', { watch, detail: 'a probe failed' }, 'factory')
    const ship = ev('shipped', { attempt: 1 }, 'lead')
    const { issue } = drive([...settledAndWorking, ship, regress(1), ship, regress(2), ship, regress(3)])
    expect(issue).toMatchObject({ state: 'waiting', regressions: 3, wait: { reason: 'regressed', since: 9, told: 8 } })
    // When the steward sends it back, the lead hears the regression that stalled it.
    const decided = apply(issue, ev('woken', { since: 9, detail: 'try again' }, 'steward'), { now: NOW })
    expect(decided.result === 'applied' && decided.effects[0]?.payload).toEqual({ attempt: 1, from: 9, version: 10 })
  })

  test('a Decision holds its checkpoint and ends only with its own answer', () => {
    const decision = { id: 'decision_1', summary: 'Postgres or SQLite?' }
    const { issue } = drive([...settledAndWorking, ev('asked', { attempt: 1, decision }, 'lead')])
    expect(issue.wait).toEqual({ reason: 'decision', holds: decision, since: 4, told: 4 })
    expect(detail(apply(issue, ev('answered', { decision: 'decision_2', answer: 'x' }, 'owner'), { now: NOW }))).toBe(
      'ignored: it waits for decision decision_1, not decision_2',
    )
    expect(detail(apply(issue, ev('woken', { since: 4, detail: 'go' }, 'steward'), { now: NOW }))).toBe(
      'refused: a decision wait ends with its answer, not a wake: answer it with `factory decision answer decision_1`',
    )
    const answered = drive([ev('answered', { decision: 'decision_1', answer: 'Postgres' }, 'judge')], issue)
    expect(answered.issue.state).toBe('working')
    expect(answered.effects).toEqual(['note_lead:issue_7:5'])
  })

  test('a note to a waiting lead reaches it with what ends the wait', () => {
    const decision = { id: 'decision_1', summary: 'Postgres or SQLite?' }
    const { issue } = drive([
      ...settledAndWorking,
      ev('asked', { attempt: 1, decision }, 'lead'),
      ev('noted', { text: 'also check the logs' }, 'owner'),
    ])
    expect(issue).toMatchObject({ state: 'waiting', version: 5, wait: { since: 4 } })
    const decided = apply(issue, ev('answered', { decision: 'decision_1', answer: 'Postgres' }, 'owner'), { now: NOW })
    if (decided.result !== 'applied') throw new Error(detail(decided))
    // Versions 5 (the note) and 6 (the answer): everything after the ask.
    expect(decided.effects.map((e) => ({ ...e, key: String(e.key) }))).toEqual([
      { kind: 'note_lead', key: 'note_lead:issue_7:6', payload: { attempt: 1, from: 5, version: 6 } },
    ])
  })

  test('a note during a timed wait still reaches the lead when a lead verb begins another wait', () => {
    const { issue } = drive([
      ...settledAndWorking,
      ev('deferred', { attempt: 1, until: '2026-03-01T13:00:00Z' }, 'lead'),
      ev('noted', { text: 'also check the logs' }, 'owner'),
      ev('stalled', { attempt: 1, cause: 'blocked', detail: 'the API is down' }, 'lead'),
    ])
    expect(issue.wait).toMatchObject({ reason: 'blocked', since: 6, told: 4 })
    const woken = drive([ev('woken', { since: 6, detail: 'the API is back' }, 'steward')], issue)
    expect(woken.effects).toEqual(['note_lead:issue_7:7'])
    const decided = apply(issue, ev('woken', { since: 6, detail: 'the API is back' }, 'steward'), { now: NOW })
    expect(decided.result === 'applied' && decided.effects[0]?.payload).toEqual({ attempt: 1, from: 5, version: 7 })
  })

  test('a timed wait takes the lead verbs; another wait refuses them', () => {
    const timed = drive([...settledAndWorking, ev('deferred', { attempt: 1, until: '2026-03-01T13:00:00Z' }, 'lead')])
    expect(drive([ev('shipped', { attempt: 1 }, 'lead')], timed.issue).issue.state).toBe('watching')
    const blocked = drive([
      ...settledAndWorking,
      ev('stalled', { attempt: 1, cause: 'blocked', detail: 'no API' }, 'lead'),
    ])
    const refused = detail(apply(blocked.issue, ev('shipped', { attempt: 1 }, 'lead'), { now: NOW }))
    expect(refused).toContain('refused: it waits (blocked: ')
    expect(refused).toContain('`ship` is taken only from a timed wait or while working')
    expect(refused).toContain("steward's to end")
  })

  test('ship and close withdraw the wait the lead set with its own defer', () => {
    const after = ['issue_445'] as IssueId[]
    for (const wait of [
      ev('deferred', { attempt: 1, after }, 'lead'),
      ev('deferred', { attempt: 1, review: '#12' }, 'lead'),
    ]) {
      const { issue } = drive([...settledAndWorking, wait])
      expect(drive([ev('shipped', { attempt: 1 }, 'lead')], issue).issue).toMatchObject({
        state: 'watching',
        wait: null,
      })
      const closed = ev('closed', { attempt: 1, outcome: 'done', reason: 'nothing to deploy' }, 'lead')
      expect(drive([closed], issue).issue).toMatchObject({ state: 'closed', wait: null })
    }
  })

  test('a wait someone else set is not withdrawn by the lead', () => {
    const byOthers = [
      [ev('deferred', { attempt: 1, after: ['issue_445'] as IssueId[], why: 'a claim' }, 'steward')],
      [
        ev('errand_raised', { attempt: 1, errand: { id: 'errand_1', summary: 'Approve PR #91' } }, 'lead'),
        ev('errand_done', { errand: 'errand_1', turnedAway: 'wait', awaits: { review: '#91' } }, 'factory'),
      ],
      [ev('paused', { reason: 'wait for me' }, 'owner')],
    ]
    for (const events of byOthers) {
      const { issue } = drive([...settledAndWorking, ...events])
      expect(apply(issue, ev('shipped', { attempt: 1 }, 'lead'), { now: NOW }).result).toBe('refused')
      const closed = ev('closed', { attempt: 1, outcome: 'done', reason: 'x' }, 'lead')
      expect(apply(issue, closed, { now: NOW }).result).toBe('refused')
    }
  })

  describe('what the steward may do to a stall', () => {
    const until = '2026-03-01T13:00:00Z'
    const errand = { id: 'errand_1', summary: 'renew the certificate' }
    const moves = [
      ev('deferred', { attempt: 1, until }, 'steward'),
      ev('errand_raised', { attempt: 1, errand }, 'steward'),
      ev('closed', { attempt: 1, outcome: 'dropped', reason: 'the ladder is spent' }, 'steward'),
    ]
    const stalledBy = (cause: 'blocked' | 'unreported') =>
      drive([
        ...settledAndWorking,
        ev('stalled', { attempt: 1, cause, detail: 'no API' }, cause === 'blocked' ? 'lead' : 'factory'),
      ]).issue

    test('backs it off, raises an Errand for it or drops it', () => {
      for (const cause of ['blocked', 'unreported'] as const) {
        expect(moves.map((move) => detail(apply(stalledBy(cause), move, { now: NOW })))).toEqual([
          'applied',
          'applied',
          'applied',
        ])
      }
    })

    test('none of them to a working Issue, and it never closes one as done or asks', () => {
      const { issue } = drive(settledAndWorking)
      for (const move of moves) expect(apply(issue, move, { now: NOW }).result).toBe('refused')
      const done = ev('closed', { attempt: 1, outcome: 'done', reason: 'x' }, 'steward')
      expect(apply(stalledBy('blocked'), done, { now: NOW }).result).toBe('refused')
      const asked = ev('asked', { attempt: 1, decision: { id: 'decision_1', summary: 'drop?' } }, 'steward')
      expect(detail(apply(stalledBy('blocked'), asked, { now: NOW }))).toBe(
        "refused: asked is not the steward's to send",
      )
    })

    test('none of them to a lost lead, which a requeue alone ends', () => {
      const lost = (attempt: number) => ev('lead_gone', { attempt, detail: 'gone' }, 'factory')
      const admitted = ev('admitted', {}, 'factory')
      const { issue } = drive([...settledAndWorking, lost(1), admitted, lost(2), admitted, lost(3)])
      expect(issue.wait?.reason).toBe('lead_gone')
      for (const move of moves) {
        const payload = { ...move.payload, attempt: 3 }
        expect(apply(issue, { ...move, payload } as AnyIssueEvent, { now: NOW }).result).toBe('refused')
      }
    })
  })

  describe('a refused lead verb names the verb that does what the lead wanted', () => {
    const refusal = (events: AnyIssueEvent[], kind: 'shipped' | 'deferred') => {
      const { issue } = drive(events)
      const verb =
        kind === 'shipped'
          ? ev('shipped', { attempt: 1 }, 'lead')
          : ev('deferred', { attempt: 1, until: '2030-01-01T00:00:00Z' }, 'lead')
      return detail(apply(issue, verb, { now: NOW }))
    }

    test('ship and defer after an Errand: raise it last, end the turn, ship after the done note', () => {
      const errand = ev('errand_raised', { attempt: 1, errand: { id: 'errand_1', summary: 'plug it in' } }, 'lead')
      for (const kind of ['shipped', 'deferred'] as const) {
        const text = refusal([...settledAndWorking, errand], kind)
        expect(text).toContain('it waits for an Errand (errand_1')
        expect(text).toContain('end the turn')
        expect(text).toContain(`\`${kind === 'shipped' ? 'ship' : 'defer'}\` after the note that it is done`)
      }
    })

    test('ship while a Decision or a review is open says the answer or verdict comes back as a note', () => {
      const asked = ev('asked', { attempt: 1, decision: { id: 'decision_1', summary: 'Q?' } }, 'lead')
      expect(refusal([...settledAndWorking, asked], 'shipped')).toContain(
        'the answer comes back as a note, then `ship`',
      )
      expect(refusal([...settledAndWorking, asked], 'shipped')).toContain(
        'factory decision take-default decision_1 --attempt <n>',
      )
      const submitted = ev('submitted', { attempt: 1, artifact: { id: 'artifact_1', summary: 'Spec' } }, 'lead')
      expect(refusal([...settledAndWorking, submitted], 'shipped')).toContain(
        'the verdict comes back as a note, then `ship`',
      )
    })

    test('a verb that is not taken again later does not name itself as the next one', () => {
      const submitted = ev('submitted', { attempt: 1, artifact: { id: 'artifact_1', summary: 'Spec' } }, 'lead')
      const { issue } = drive([...settledAndWorking, submitted])
      const text = detail(
        apply(issue, ev('asked', { attempt: 1, decision: { id: 'decision_2', summary: 'Q?' } }, 'lead'), { now: NOW }),
      )
      // an ask during a review is taken; a second submit is not
      expect(text).toContain('applied')
      const second = detail(
        apply(issue, ev('submitted', { attempt: 1, artifact: { id: 'artifact_2', summary: 'Other' } }, 'lead'), {
          now: NOW,
        }),
      )
      expect(second).toContain('then carry on with the work')
      expect(second).not.toContain('then `artifact submit`')
    })

    test('the same defer again is answered as a no-op, never refused; a different one still is', () => {
      const after = ev('deferred', { attempt: 1, after: ['issue_445', 'issue_436'] as IssueId[] }, 'lead')
      const { issue } = drive([...settledAndWorking, after])
      const again = ev('deferred', { attempt: 1, after: ['issue_436', 'issue_445'] as IssueId[] }, 'lead')
      const repeated = apply(issue, again, { now: NOW })
      expect(repeated.result).toBe('ignored')
      expect(detail(repeated)).toContain('already waiting for issue_445, issue_436: nothing changed')
      const other = ev('deferred', { attempt: 1, after: ['issue_445'] as IssueId[] }, 'lead')
      expect(apply(issue, other, { now: NOW }).result).toBe('refused')
      const review = ev('deferred', { attempt: 1, review: '#12' }, 'lead')
      const reviewing = drive([...settledAndWorking, review]).issue
      expect(apply(reviewing, review, { now: NOW }).result).toBe('ignored')
      const timer = ev('deferred', { attempt: 1, until: '2030-01-01T00:00:00Z' }, 'lead')
      const timed = drive([...settledAndWorking, timer]).issue
      expect(apply(timed, timer, { now: NOW }).result).toBe('ignored')
    })

    test('a defer on an Issue that already waits for others names them', () => {
      const after = ev('deferred', { attempt: 1, after: ['issue_445', 'issue_436'] as IssueId[] }, 'lead')
      expect(refusal([...settledAndWorking, after], 'deferred')).toBe(
        'refused: it is already waiting for issue_445, issue_436: it resumes by itself when they close, so end the turn; `factory issue show issue_7` lists what it waits for',
      )
    })
  })

  describe('a Decision raised during a review wait', () => {
    const artifact = { id: 'artifact_1', summary: 'The spec' }
    const decision = { id: 'decision_1', summary: 'Postgres or SQLite?' }
    const other = { id: 'decision_2', summary: 'Queue or cron?' }
    const verdict = ev('verdict_given', { artifact: 'artifact_1', verdict: 'looks_good' }, 'owner')
    const answer = (id: string, actor: Actor = 'owner') => ev('answered', { decision: id, answer: 'yes' }, actor)
    const reviewing = () =>
      drive([...settledAndWorking, ev('submitted', { attempt: 1, artifact }, 'lead')], filedIssue(ID)).issue
    const asking = () => drive([ev('asked', { attempt: 1, decision }, 'lead')], reviewing())

    test('is taken, listed, and keeps the wait as it began', () => {
      const { issue } = asking()
      expect(issue.state).toBe('waiting')
      expect(issue.wait).toEqual({ reason: 'review', holds: artifact, decisions: [decision], since: 4, told: 4 })
      const again = drive(
        [ev('asked', { attempt: 1, decision: other }, 'lead'), ev('asked', { attempt: 1, decision }, 'lead')],
        issue,
      )
      expect(again.issue.wait).toMatchObject({ decisions: [other, decision], since: 4, told: 4 })
    })

    test('is refused to the steward and to another attempt', () => {
      const review = reviewing()
      expect(detail(apply(review, ev('asked', { attempt: 1, decision }, 'steward'), { now: NOW }))).toBe(
        "refused: asked is not the steward's to send",
      )
      expect(detail(apply(review, ev('asked', { attempt: 2, decision }, 'lead'), { now: NOW }))).toBe(
        'refused: asked was filed for attempt 2; the Issue is on attempt 1: read what is current with `factory issue show issue_7`',
      )
    })

    test('answered first, the wait stays until the verdict', () => {
      const answered = drive([answer('decision_1')], asking().issue)
      expect(answered.issue.state).toBe('waiting')
      expect(answered.issue.wait).toMatchObject({ reason: 'review', decisions: [], since: 4, told: 4 })
      const done = drive([verdict], answered.issue)
      expect(done.issue.state).toBe('working')
      expect(done.effects).toEqual(['note_lead:issue_7:7'])
    })

    test('verdict first, the wait stays until the last answer', () => {
      const { issue } = drive([ev('asked', { attempt: 1, decision: other }, 'lead')], asking().issue)
      const given = drive([verdict], issue)
      expect(given.issue.wait).toMatchObject({ verdictGiven: true, decisions: [decision, other] })
      expect(detail(apply(given.issue, verdict, { now: NOW }))).toContain('ignored')
      const first = drive([answer('decision_2', 'judge')], given.issue)
      expect(first.issue.state).toBe('waiting')
      const done = drive([answer('decision_1')], first.issue)
      expect(done.issue.state).toBe('working')
      expect(done.effects).toEqual(['note_lead:issue_7:9'])
    })

    test('an answer for another Decision changes nothing, and a note is carried to the end', () => {
      const { issue } = drive([ev('noted', { text: 'also the logs' }, 'owner')], asking().issue)
      expect(detail(apply(issue, answer('decision_9'), { now: NOW }))).toContain('ignored')
      const done = apply(drive([verdict], issue).issue, answer('decision_1'), { now: NOW })
      expect(done.result === 'applied' && done.effects[0]?.payload).toEqual({ attempt: 1, from: 5, version: 8 })
    })

    test('without Decisions the verdict ends the wait at once', () => {
      expect(drive([verdict], reviewing()).issue.state).toBe('working')
    })

    test('a timed wait still asks as before; an errand and a stall still refuse', () => {
      const timed = drive(
        [ev('deferred', { attempt: 1, until: '2026-03-01T13:00:00Z' }, 'lead')],
        drive(settledAndWorking).issue,
      )
      expect(drive([ev('asked', { attempt: 1, decision }, 'lead')], timed.issue).issue.wait).toMatchObject({
        reason: 'decision',
        holds: decision,
      })
      const errand = drive([
        ...settledAndWorking,
        ev('errand_raised', { attempt: 1, errand: { id: 'errand_1', summary: 'plug it in' } }, 'lead'),
      ])
      const refused = detail(apply(errand.issue, ev('asked', { attempt: 1, decision }, 'lead'), { now: NOW }))
      expect(refused).toContain('refused: it waits for an Errand (errand_1: ')
      expect(refused).toContain('raise the Errand as the last step, end the turn')
    })
  })

  test('a late wake for an earlier wait changes nothing', () => {
    const { issue } = drive([
      ...settledAndWorking,
      ev('stalled', { attempt: 1, cause: 'wall', detail: 'window spent' }, 'factory'),
      ev('woken', { since: 4, detail: 'window open' }, 'factory'),
      ev('stalled', { attempt: 1, cause: 'wall', detail: 'window spent' }, 'factory'),
    ])
    expect(detail(apply(issue, ev('woken', { since: 4, detail: 'late' }, 'factory'), { now: NOW }))).toBe(
      'ignored: wakes the wait that began at version 4; this one began at 6',
    )
  })

  test('closed leaves only by reopened, within 30 days', () => {
    const { issue } = drive([...settledAndWorking, ev('cancelled', { reason: 'not now' }, 'owner')])
    expect(issue).toMatchObject({ state: 'closed', outcome: 'cancelled' })
    expect(detail(apply(issue, ev('noted', { text: 'hello' }, 'owner'), { now: NOW }))).toBe(
      'refused: it is closed: reopen it with `factory issue reopen issue_7 --reason "..."`',
    )
    const late = new Date(NOW.getTime() + 31 * 24 * 60 * 60_000)
    expect(detail(apply(issue, ev('reopened', { reason: 'again' }, 'owner'), { now: late }))).toBe(
      'refused: closed more than 30 days ago: file a new Issue with `factory issue new`',
    )
    expect(drive([ev('reopened', { reason: 'again' }, 'owner')], issue).issue).toMatchObject({
      state: 'queued',
      outcome: null,
      closedAt: null,
    })
  })

  test('a refused ask is recorded in every open state, moves nothing and tells no lead', () => {
    const refused = ev(
      'ask_refused',
      { checkpoint: 'decision_1', kind: 'decision', reason: 'iris answered 400' },
      'factory',
    )
    const started = [...settledAndWorking, ev('lead_started', { attempt: 1, terminal: 'lead-7-1' }, 'factory')]
    const waiting = drive([
      ...started,
      ev('errand_raised', { attempt: 1, errand: { id: 'errand_1', summary: 'hands' } }, 'lead'),
    ]).issue
    const watching = drive([...started, ev('shipped', { attempt: 1 }, 'lead')]).issue
    for (const issue of [
      filedIssue(ID),
      drive([ev('settled', {}, 'factory')]).issue,
      drive(started).issue,
      waiting,
      watching,
    ]) {
      const decided = apply(issue, refused, { now: NOW })
      if (decided.result !== 'applied') throw new Error(`${issue.state}: ${detail(decided)}`)
      expect(decided.issue.state).toBe(issue.state)
      expect(decided.issue.wait).toEqual(issue.wait)
      expect(decided.issue.version).toBe(issue.version + 1)
      expect(decided.effects).toEqual([])
    }
    const closed = drive([...settledAndWorking, ev('cancelled', { reason: 'not now' }, 'owner')]).issue
    expect(apply(closed, refused, { now: NOW }).result).toBe('ignored')
    expect(detail(apply(waiting, { ...refused, actor: 'lead' }, { now: NOW }))).toBe(
      "refused: ask_refused is not the lead's to send",
    )
  })

  test('the sender rule and the attempt rule', () => {
    const working = drive(settledAndWorking).issue
    expect(detail(apply(working, ev('cancelled', { reason: 'mine' }, 'lead'), { now: NOW }))).toBe(
      "refused: cancelled is not the lead's to send",
    )
    expect(detail(apply(working, ev('shipped', { attempt: 2 }, 'lead'), { now: NOW }))).toBe(
      'refused: shipped was filed for attempt 2; the Issue is on attempt 1: read what is current with `factory issue show issue_7`',
    )
    expect(detail(apply(working, ev('lead_gone', { attempt: 2, detail: 'x' }, 'factory'), { now: NOW }))).toBe(
      'ignored: lead_gone is for attempt 2; the Issue is on attempt 1',
    )
    expect(
      file(
        ID,
        { kind: 'filed', payload: { repo: 'r', title: 't', kind: 'bug', origin: 'you' }, actor: 'lead' },
        { now: NOW },
      ).result,
    ).toBe('refused')
  })

  test('the orchestrator may cancel, note and reopen and give a verdict for the owner, and a lead may give none or finish an Errand', () => {
    const working = drive(settledAndWorking).issue
    expect(apply(working, ev('noted', { text: 'steer' }, 'orchestrator'), { now: NOW }).result).toBe('applied')
    expect(apply(working, ev('cancelled', { reason: 'no' }, 'orchestrator'), { now: NOW }).result).toBe('applied')
    expect(
      detail(
        apply(working, ev('verdict_given', { artifact: 'artifact_1', verdict: 'looks_good' }, 'lead'), {
          now: NOW,
        }),
      ),
    ).toBe("refused: verdict_given is not the lead's to send")
    expect(
      detail(
        apply(working, ev('verdict_given', { artifact: 'artifact_1', verdict: 'looks_good' }, 'orchestrator'), {
          now: NOW,
        }),
      ),
    ).toBe('ignored: nothing waits for a verdict')
    expect(detail(apply(working, ev('errand_done', { errand: 'errand_1' }, 'lead'), { now: NOW }))).toBe(
      "refused: errand_done is not the lead's to send",
    )
  })

  test('an incident that heals before a lead closes as healed; a lead cannot heal', () => {
    const healed = ev('closed', { attempt: null, outcome: 'healed', reason: 'cleared' }, 'factory')
    expect(drive([healed]).issue).toMatchObject({ state: 'closed', outcome: 'healed' })
    expect(detail(apply(drive(settledAndWorking).issue, healed, { now: NOW }))).toBe(
      'refused: a lead works it: healed is for an Issue no lead has started; the lead closes with `factory issue close issue_7 --attempt 1 --outcome done --reason "..."`',
    )
  })

  test('a queued Issue heals only if no lead has worked on it', () => {
    const healed = ev('closed', { attempt: null, outcome: 'healed', reason: 'cleared' }, 'factory')
    const seat = { tier: 'haiku' as const, effort: 'high' as const, role: 'light', rule: 'kind:docs' }
    const started = [...settledAndWorking, ev('lead_started', { attempt: 1, terminal: 't1', seat }, 'factory')]
    for (const back of [
      ev('handed_over', { attempt: 1, why: 'x' }, 'factory'),
      ev('moved_up', { attempt: 1, why: 'x' }, 'factory'),
      ev('lead_gone', { attempt: 1, detail: 'x' }, 'factory'),
    ]) {
      const { issue } = drive([...started, back])
      expect(issue).toMatchObject({ state: 'queued', attempt: 1 })
      expect(detail(apply(issue, healed, { now: NOW }))).toStartWith('refused: a lead has worked on it (attempt 1)')
    }
    const reopened = drive([healed, ev('reopened', { reason: 'back' }, 'factory')])
    expect(drive([healed], reopened.issue).issue).toMatchObject({ state: 'closed', outcome: 'healed' })
  })
})

test('parseIssueEvent checks the kind and the payload', () => {
  expect(parseIssueEvent({ kind: 'nope', payload: {}, actor: 'owner' })).toBe('unknown event kind nope')
  expect(parseIssueEvent({ kind: 'shipped', payload: { attempt: 0 }, actor: 'lead' })).toContain('shipped: attempt')
  expect(parseIssueEvent({ kind: 'shipped', payload: { attempt: 1 }, actor: 'lead' })).toEqual({
    kind: 'shipped',
    payload: { attempt: 1 },
    actor: 'lead',
  })
  const stated = { attempt: 1, decided: ['a choice. Revert: undo it'], idea: ['an idea. Why: seen twice'] }
  expect(parseIssueEvent({ kind: 'shipped', payload: stated, actor: 'lead' })).toEqual({
    kind: 'shipped',
    payload: stated,
    actor: 'lead',
  })
  expect(parseIssueEvent({ kind: 'shipped', payload: { attempt: 1, decided: [''] }, actor: 'lead' })).toContain(
    'shipped: decided',
  )
})

describe('settled refines the kind', () => {
  const records = (settledPayload: unknown): AppliedRecord[] => {
    const filed = filedIssue(ID)
    const settled = apply(filed, ev('settled', {}, 'factory'), { now: NOW })
    if (settled.result !== 'applied') throw new Error('settled did not apply')
    return [
      {
        kind: 'filed',
        payload: { repo: filed.repo, title: filed.title, kind: 'feature', origin: filed.origin },
        actor: 'factory',
        at: NOW,
        version: 1,
        transition: { from: null, to: 'settling', wait: null, outcome: null },
      },
      {
        kind: 'settled',
        payload: settledPayload,
        actor: 'factory',
        at: NOW,
        version: 2,
        transition: settled.transition,
      },
    ] as AppliedRecord[]
  }

  test('apply sets the kind the event carries and keeps it when it carries none', () => {
    const start = { ...filedIssue(ID), kind: 'feature' as const }
    expect(drive([ev('settled', { kind: 'docs' }, 'factory')], start).issue.kind).toBe('docs')
    expect(drive([ev('settled', {}, 'factory')], start).issue.kind).toBe('feature')
  })

  test('a log with settled{kind} replays to the new kind; settled{} still replays', () => {
    expect(replay(ID, records({ kind: 'bug' })).kind).toBe('bug')
    expect(replay(ID, records({})).kind).toBe('feature')
  })
})

describe('seated sets the seat before a lead works', () => {
  const seat = { tier: 'opus', effort: 'high', role: 'hard' } as const

  test('settling and queued take it from the owner and the orchestrator, and a replay keeps it', () => {
    const settling = drive([ev('seated', { tier: 'opus', effort: 'high' }, 'owner')])
    expect(settling.issue).toMatchObject({ state: 'settling', version: 2, seat: { tier: 'opus', effort: 'high' } })
    const queued = drive([ev('settled', {}, 'factory'), ev('seated', seat, 'orchestrator')])
    expect(queued.issue).toMatchObject({ state: 'queued', seat })
    expect(queued.effects).toEqual([])

    const records: AppliedRecord[] = [
      {
        kind: 'filed',
        payload: { repo: 'r', title: 't', kind: 'bug', origin: 'you' },
        actor: 'factory',
        at: NOW,
        version: 1,
        transition: { from: null, to: 'settling', wait: null, outcome: null },
      },
      {
        kind: 'seated',
        payload: seat,
        actor: 'owner',
        at: NOW,
        version: 2,
        transition: { from: 'settling', to: 'settling', wait: null, outcome: null },
      },
    ]
    expect(replay(ID, records).seat).toEqual(seat)
  })

  test('a later seat replaces the earlier one, and a role-less seat drops the role', () => {
    const { issue } = drive([ev('seated', seat, 'owner'), ev('seated', { tier: 'sonnet', effort: 'low' }, 'owner')])
    expect(issue.seat).toEqual({ tier: 'sonnet', effort: 'low' })
  })

  test('once a lead started, or the Issue closed, it is refused; only the owner and the orchestrator send it', () => {
    const working = drive(settledAndWorking).issue
    expect(detail(apply(working, ev('seated', seat, 'owner'), { now: NOW }))).toContain('settling or queued')
    const waiting = drive([
      ...settledAndWorking,
      ev('deferred', { attempt: 1, until: '2026-03-01T13:00:00Z' }, 'lead'),
    ]).issue
    expect(apply(waiting, ev('seated', seat, 'owner'), { now: NOW }).result).toBe('refused')
    const closed = drive([ev('cancelled', { reason: 'x' }, 'owner')]).issue
    expect(apply(closed, ev('seated', seat, 'owner'), { now: NOW }).result).toBe('refused')
    const queued = drive([ev('settled', {}, 'factory')]).issue
    for (const actor of ['factory', 'lead', 'steward', 'judge'] as const) {
      expect(apply(queued, ev('seated', seat, actor), { now: NOW }).result).toBe('refused')
    }
  })

  test('a restarted attempt, queued again after its lead was gone, takes a seat for the next lead', () => {
    const gone = ev('lead_gone', { attempt: 1, detail: 'its terminal ended' }, 'factory')
    const { issue } = drive([...settledAndWorking, gone, ev('seated', seat, 'owner')])
    expect(issue).toMatchObject({ state: 'queued', attempt: 1, seat })
  })
})

describe('amended carries a plan row checkpoint', () => {
  const gate = ev(
    'amended',
    {
      text: '',
      sheet: { body: '', facts: [] },
      changed: [],
      replaces: [],
      reason: 'plan row a gained the gate',
      checkpoint: 'gate',
    },
    'factory',
  )

  test('an unstarted Issue takes the gate a row gains', () => {
    expect(drive([]).issue.checkpoint).toBeUndefined()
    expect(drive([gate]).issue.checkpoint).toBe('gate')
  })

  test('an amend that names no checkpoint keeps the gate it was given', () => {
    const body = ev(
      'amended',
      {
        text: 'new text',
        sheet: { body: 'new text', facts: [] },
        changed: [],
        replaces: [],
        reason: 'body only',
        body: 'new text',
      },
      'factory',
    )
    expect(drive([gate, body]).issue.checkpoint).toBe('gate')
  })
})

describe('size, the seat a lead ran on, and moved_up', () => {
  const light = { tier: 'haiku' as const, effort: 'high' as const, role: 'light', rule: 'kind:docs' }
  const started = ev('lead_started', { attempt: 1, terminal: 't1', seat: light }, 'factory')

  test('settled keeps the size, lead_started the seat of its attempt, and the next admission clears it', () => {
    const { issue } = drive([ev('settled', { size: 'small' }, 'factory'), ev('admitted', {}, 'factory'), started])
    expect(issue).toMatchObject({ size: 'small', ranOn: light, movedUp: 0 })
    expect(
      drive([ev('moved_up', { attempt: 1, why: 'x' }, 'factory'), ev('admitted', {}, 'factory')], issue).issue.ranOn,
    ).toBeUndefined()
  })

  test('a working light lead moved up ends its attempt and queues the Issue again, counted', () => {
    const { issue: working } = drive([...settledAndWorking, started])
    const moved = drive([ev('moved_up', { attempt: 1, why: 'the light lead stalled 2 times' }, 'factory')], working)
    expect(moved.issue).toMatchObject({ state: 'queued', movedUp: 1, attempt: 1 })
    expect(moved.effects).toEqual(['finalize:issue_7:1'])
  })

  test('from a stall and from a watch it queues too; a person wait, a later attempt and another sender do not', () => {
    const { issue: blocked } = drive([
      ...settledAndWorking,
      started,
      ev('stalled', { attempt: 1, cause: 'blocked', detail: 'no idea', depth: true }, 'lead'),
    ])
    expect(drive([ev('moved_up', { attempt: 1, why: 'depth' }, 'factory')], blocked).issue.state).toBe('queued')
    const { issue: watching } = drive([...settledAndWorking, started, ev('shipped', { attempt: 1 }, 'lead')])
    expect(drive([ev('moved_up', { attempt: 1, why: 'regressed' }, 'factory')], watching).issue.state).toBe('queued')
    const { issue: asking } = drive([
      ...settledAndWorking,
      started,
      ev('asked', { attempt: 1, decision: { id: 'decision_1', summary: 'which?' } }, 'lead'),
    ])
    expect(detail(apply(asking, ev('moved_up', { attempt: 1, why: 'x' }, 'factory'), { now: NOW }))).toBe(
      'refused: it waits for a decision: that ends with its answer first: answer it with `factory decision answer decision_1`',
    )
    const { issue: working } = drive([...settledAndWorking, started])
    expect(detail(apply(working, ev('moved_up', { attempt: 2, why: 'x' }, 'factory'), { now: NOW }))).toContain(
      'ignored',
    )
    expect(detail(apply(working, ev('moved_up', { attempt: 1, why: 'x' }, 'lead'), { now: NOW }))).toContain('refused')
  })
})

test('a filed light seat is never moved up: only a lead the light rule seated is', () => {
  const filed = { tier: 'haiku' as const, effort: 'high' as const, role: 'light' }
  const { issue } = drive([
    ...settledAndWorking,
    ev('lead_started', { attempt: 1, terminal: 't1', seat: filed }, 'factory'),
  ])
  expect(detail(apply(issue, ev('moved_up', { attempt: 1, why: 'x' }, 'factory'), { now: NOW }))).toBe(
    'refused: only a lead the light rule seated, or a seat filed with moveUp, is moved up: `factory issue show issue_7` names its seat',
  )
})

test('a filed seat with moveUp is moved up, and the next lead starts on the lead row', () => {
  const filed = { tier: 'haiku' as const, effort: 'high' as const, role: 'light', moveUp: true as const }
  const { issue } = drive([
    ...settledAndWorking,
    ev('lead_started', { attempt: 1, terminal: 't1', seat: filed }, 'factory'),
  ])
  const moved = apply(issue, ev('moved_up', { attempt: 1, why: 'x' }, 'factory'), { now: NOW })
  expect(detail(moved)).not.toContain('refused')
  expect(drive([ev('moved_up', { attempt: 1, why: 'x' }, 'factory')], issue).issue).toMatchObject({
    state: 'queued',
    movedUp: 1,
  })
})
