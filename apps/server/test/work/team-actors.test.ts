import { expect, test } from 'bun:test'
import type { Actor } from '../../src/kernel/events.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { type AnyIssueEvent, type EventKind, type IssueEvent, SENDERS } from '../../src/domains/work/events.ts'
import { filedIssue } from '../../src/domains/work/explore.ts'
import type { Issue } from '../../src/domains/work/issue.ts'
import { apply } from '../../src/domains/work/machine.ts'

const NOW = new Date('2026-03-01T12:00:00Z')
const MEMBERS = [
  'team:queue-manager',
  'team:basalt-maintainer',
  'team:throughput-manager',
] as const satisfies readonly Actor[]

const ev = <K extends EventKind>(kind: K, payload: IssueEvent<K>['payload'], actor: Actor) =>
  ({ kind, payload, actor }) as AnyIssueEvent

/** An Issue in the given state, reached by events the factory and the lead would send. */
function reach(...events: AnyIssueEvent[]): Issue {
  let issue = filedIssue('issue_9' as IssueId)
  for (const event of events) {
    const decided = apply(issue, event, { now: NOW })
    if (decided.result !== 'applied') throw new Error(`${event.kind}: ${decided.result} (${decided.detail})`)
    issue = decided.issue
  }
  return issue
}

/** The sender rule is the machine's, before the table: only "<kind> is not the <actor>'s to send" is a refusal of the actor. */
const sends = (decided: ReturnType<typeof apply>) =>
  !(decided.result === 'refused' && decided.detail.endsWith("'s to send"))

const queued = () => reach(ev('settled', {}, 'factory'))
const working = () =>
  reach(
    ev('settled', {}, 'factory'),
    ev('admitted', {}, 'factory'),
    ev('lead_started', { attempt: 1, terminal: 'lead-9-1' }, 'factory'),
  )

test.each(MEMBERS)('%s writes each event its verbs need and is applied', (member) => {
  const filed = apply(filedIssue('issue_9' as IssueId), ev('noted', { text: 'a duplicate of issue_3' }, member), {
    now: NOW,
  })
  expect(filed.result).toBe('applied')
  expect(apply(queued(), ev('seated', { tier: 'haiku', effort: 'high' }, member), { now: NOW }).result).toBe('applied')
  // an amend and an Errand turned back need a body the machine reads; the sender rule is what this test is after
  const amend = ev(
    'amended',
    { text: 'x', sheet: {}, changed: [], replaces: [], reason: 'fixes the edge' } as never,
    member,
  )
  expect(sends(apply(queued(), amend, { now: NOW }))).toBe(true)
  const back = ev('errand_turned_back', { errand: 'errand_1', note: 'do it another way' }, member)
  expect(sends(apply(working(), back, { now: NOW }))).toBe(true)
  expect(apply(working(), ev('noted', { text: 'carry on' }, member), { now: NOW }).result).toBe('applied')
  expect(apply(queued(), ev('cancelled', { reason: 'a duplicate' }, member), { now: NOW }).result).toBe('applied')
})

test.each(MEMBERS)('%s is refused the events that harm when agents race, with the kind named', (member) => {
  const wake = apply(working(), ev('woken', { since: 1, detail: 'go' }, member), { now: NOW })
  expect(wake).toMatchObject({ result: 'refused', detail: `woken is not the ${member}'s to send` })
  const pause = apply(working(), ev('paused', { reason: 'hold' }, member), { now: NOW })
  expect(pause).toMatchObject({ result: 'refused', detail: `paused is not the ${member}'s to send` })
  const answer = apply(working(), ev('answered', { decision: 'decision_1', answer: 'yes' }, member), { now: NOW })
  expect(answer).toMatchObject({ result: 'refused', detail: `answered is not the ${member}'s to send` })
  const verdict = apply(working(), ev('verdict_given', { artifact: 'artifact_1', verdict: 'looks_good' }, member), {
    now: NOW,
  })
  expect(verdict).toMatchObject({ result: 'refused', detail: `verdict_given is not the ${member}'s to send` })
})

test('a member sends only filing, notes, amends, seats, a cancel, and an Errand turned back, joined or closed on evidence', () => {
  for (const member of MEMBERS) {
    const sends = (Object.keys(SENDERS) as EventKind[]).filter((kind) => SENDERS[kind].includes(member))
    expect(sends.toSorted()).toEqual([
      'amended',
      'cancelled',
      'errand_done',
      // only as the move off the Errand the Issue waits for (`domains/work/table.ts`)
      'errand_raised',
      'errand_turned_back',
      'filed',
      'named',
      'noted',
      'seated',
    ])
  }
})
