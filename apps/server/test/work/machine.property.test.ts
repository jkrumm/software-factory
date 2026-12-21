import { test } from 'bun:test'
import * as fc from 'fast-check'
import { candidates, filedIssue } from '../../src/domains/work/explore.ts'
import type { Issue } from '../../src/domains/work/issue.ts'
import { type AppliedRecord, apply, replay } from '../../src/domains/work/machine.ts'
import type { IssueId } from '../../src/kernel/ids.ts'

/**
 * Property tests of the Issue machine (`docs/architecture.md`, the Issue state machine). A walk is a list of numbers: each
 * picks one of the events `candidates` offers the Issue as it stands, legal and refused alike, so every walk is a sequence
 * the table can really see. fast-check shrinks a failing walk to the fewest choices that still break the property. The seed
 * is fixed: CI and a lead's run see the same walks.
 */
const ID = 'issue_property' as IssueId
const START = new Date('2026-01-01T00:00:00Z')
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const MAX_STEPS = 40
const SETTINGS = { seed: 20_261_221, numRuns: 1000 }

const walks = fc.array(fc.nat(), { maxLength: MAX_STEPS })

interface Walk {
  issue: Issue
  records: AppliedRecord[]
  /** every refused or ignored event left the Issue as the log had it */
  refusalsKept: boolean
  /** apply gave the same decision for the same Issue, event and time, each time it was asked */
  deterministic: boolean
}

function play(choices: readonly number[]): Walk {
  let issue = filedIssue(ID, START)
  let clock = START
  const records: AppliedRecord[] = [
    {
      kind: 'filed',
      payload: { repo: 'r', title: 't', kind: 'bug', origin: 'you' },
      actor: 'factory',
      at: START,
      version: 1,
      transition: { from: null, to: 'settling', wait: null, outcome: null },
    },
  ]
  let refusalsKept = true
  let deterministic = true
  for (const choice of choices) {
    // Most steps take an hour; one in twenty takes a month, so timed waits run out.
    clock = new Date(clock.getTime() + (choice % 20 === 0 ? 31 * DAY : HOUR))
    // `ask_refused` is a pure record that moves no state: left out, as the model test leaves it out.
    const options = candidates(issue, clock).filter((event) => event.kind !== 'ask_refused')
    // Half the choices pick among the events this Issue takes, so a walk gets deep; the other half still reach the refusals.
    const moving = options.filter((option) => apply(issue, option, { now: clock }).result === 'applied')
    const pool = choice % 2 === 0 && moving.length > 0 ? moving : options
    const event = pool[Math.floor(choice / 2) % pool.length]
    if (!event) throw new Error('the table offers no candidate')
    const before = structuredClone(issue)
    const decided = apply(issue, event, { now: clock })
    if (decided.result !== 'applied') {
      // A refusal hands back no Issue: the one held is still the fold of the log, and apply did not touch it.
      refusalsKept &&= Bun.deepEquals(issue, before) && Bun.deepEquals(replay(ID, records), issue)
      continue
    }
    deterministic &&= Bun.deepEquals(apply(issue, event, { now: clock }), decided)
    records.push({
      kind: event.kind,
      payload: event.payload,
      actor: event.actor,
      at: clock,
      version: decided.issue.version,
      transition: decided.transition,
    })
    issue = decided.issue
  }
  return { issue, records, refusalsKept, deterministic }
}

test('replaying the applied events gives the Issue the walk reached', async () => {
  await fc.assert(
    fc.property(walks, (choices) => {
      const walk = play(choices)
      return Bun.deepEquals(replay(ID, walk.records), walk.issue)
    }),
    SETTINGS,
  )
})

test('an event refused by apply leaves the Issue as the log has it', async () => {
  await fc.assert(
    fc.property(walks, (choices) => play(choices).refusalsKept),
    SETTINGS,
  )
})

test('apply is deterministic', async () => {
  await fc.assert(
    fc.property(walks, (choices) => {
      const walk = play(choices)
      return walk.deterministic
    }),
    SETTINGS,
  )
})
