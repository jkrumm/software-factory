import { expect, test } from 'bun:test'
import { DoThis, dayWords } from '@software-factory/contract'
import { doThisOf, type DoThisFacts, gateCommand, liftOf, REDACTED_DO_THIS } from '../../src/read/do-this.ts'

/** What the owner does about each kind of need: the steps, the machine, the command and when it ends by itself. */
const NOW = new Date('2026-12-09T12:00:00Z')
const facts = (over: Partial<DoThisFacts> & Pick<DoThisFacts, 'kind' | 'id'>): DoThisFacts => ({
  issue: 'issue_5128',
  repo: 'argo',
  defaultAt: null,
  defaultAnswer: null,
  now: NOW,
  command: null,
  host: null,
  need: null,
  unrouted: null,
  wait: null,
  ...over,
})
const parsed = (value: DoThis): DoThis => DoThis.parse(value)

test('a decision is answered with the Console button; its default date says what the factory takes then', () => {
  const run = parsed(
    doThisOf(
      facts({ kind: 'decision', id: 'decision_1', defaultAnswer: 'pino', defaultAt: new Date('2026-12-09T14:30:00Z') }),
    ),
  )
  expect(run).toMatchObject({ machine: 'console', command: null })
  expect(run.steps).toHaveLength(1)
  expect(run.ends).toBe(`The factory takes "pino" on ${dayWords('2026-12-09')}, 14:30 if you have not answered.`)
  // a default already due is taken at the next pass; no default ends only by his answer
  expect(
    doThisOf(
      facts({ kind: 'decision', id: 'decision_1', defaultAnswer: 'pino', defaultAt: new Date('2026-12-09T11:00:00Z') }),
    ).ends,
  ).toBe(
    `The factory takes "pino" at its next pass (due since ${dayWords('2026-12-09')}, 11:00) if you have not answered.`,
  )
  expect(doThisOf(facts({ kind: 'decision', id: 'decision_1' })).ends).toBeNull()
})

test("an Errand's steps replace the general sentence, marked when the factory wrote them", () => {
  const card = { steps: ['Open the box.'], from: { steps: 'screen' as const } }
  const written = doThisOf(facts({ kind: 'errand', id: 'errand_8', host: 'portal', card }))
  expect(written.steps.slice(0, 2)).toEqual(['Open the box.', 'The factory wrote the steps above for you.'])
  const given = doThisOf(facts({ kind: 'errand', id: 'errand_9', card: { ...card, from: { steps: 'raiser' } } }))
  expect(given.steps).toHaveLength(2)
})

test('a review is a verdict in the Console and never ends by itself', () => {
  expect(parsed(doThisOf(facts({ kind: 'review', id: 'artifact_1' })))).toMatchObject({
    machine: 'console',
    command: null,
    ends: null,
  })
})

test('a comment ask says nothing waits and when its author may take its defaults', () => {
  const ahead = parsed(
    doThisOf(facts({ kind: 'comment', id: 'artifact_2', defaultAt: new Date('2026-12-10T08:00:00Z') })),
  )
  expect(ahead.machine).toBe('console')
  expect(ahead.steps[0]).toStartWith('Nothing waits on you')
  expect(ahead.ends).toBe(
    `Its author may take its defaults from ${dayWords('2026-12-10')}, 08:00; opening the page clears this line.`,
  )
  expect(doThisOf(facts({ kind: 'comment', id: 'artifact_2', defaultAt: new Date('2026-12-08T08:00:00Z') })).ends).toBe(
    `Its author may have taken its defaults since ${dayWords('2026-12-08')}, 08:00; your comment still counts.`,
  )
})

test('an owner gate with answers leaves each answer its command; one with none gives the command to fill in, from the mini', () => {
  const withDefault = parsed(
    doThisOf(
      facts({
        kind: 'gate',
        id: 'gate_12',
        defaultAnswer: 'the second arena',
        defaultAt: new Date('2026-12-09T18:00:00Z'),
        answers: [{ answer: 'the second arena' }, { answer: 'keep the grid' }],
      }),
    ),
  )
  expect(withDefault).toMatchObject({
    machine: 'mini',
    command: null,
    ends: `The default "the second arena" is taken on ${dayWords('2026-12-09')}, 18:00.`,
  })
  const none = parsed(doThisOf(facts({ kind: 'gate', id: 'gate_13' })))
  expect(none).toMatchObject({ machine: 'mini', command: gateCommand('gate_13', null), ends: null })
  expect(gateCommand('gate_13', null)).toBe('factory gate answer gate_13 --answer <answer>')
  expect(none.steps[0]).toStartWith('Write your answer')
  // a legacy gate with a default and no answers: the command already holds the default
  const legacy = doThisOf(facts({ kind: 'gate', id: 'gate_14', defaultAnswer: 'yes' }))
  expect(legacy.command).toBe(gateCommand('gate_14', 'yes'))
  expect(legacy.steps[0]).toStartWith('The command gives the default "yes"')
})

test('the place is worded once: the header and the steps come from one table, and a gate answer has one composer', () => {
  expect(doThisOf(facts({ kind: 'errand', id: 'errand_7', host: 'portal' }))).toMatchObject({
    machine: 'portal',
    where: 'In the web portal it names',
  })
  expect(doThisOf(facts({ kind: 'review', id: 'artifact_1' })).where).toBe('In the Console')
  expect(gateCommand('gate_12', "it's the grid")).toBe("factory gate answer gate_12 --answer 'it'\\''s the grid'")
  // with answers each carries its own command; the block gives one only for a gate with none
  expect(
    doThisOf(facts({ kind: 'gate', id: 'gate_12', defaultAnswer: 'a', answers: [{ answer: 'a' }] })).command,
  ).toBeNull()
  expect(doThisOf(facts({ kind: 'gate', id: 'gate_12', defaultAnswer: 'a' })).command).toBe(gateCommand('gate_12', 'a'))
})

test('an Errand names the machine its words name, and an approval is the Console button', () => {
  const mac = parsed(
    doThisOf(facts({ kind: 'errand', id: 'errand_1', host: 'macbook', command: 'make secrets-seed', need: 'secret' })),
  )
  expect(mac).toMatchObject({ machine: 'macbook', command: 'make secrets-seed', ends: null })
  expect(mac.steps[0]).toBe('On the MacBook, run the command.')
  const phone = parsed(doThisOf(facts({ kind: 'errand', id: 'errand_2', host: 'iphone', need: 'hands' })))
  expect(phone).toMatchObject({ machine: 'iphone', command: null })
  expect(phone.steps[0]).toBe('On the iPhone, do what the detail says.')
  expect(doThisOf(facts({ kind: 'errand', id: 'errand_3', host: 'portal' })).machine).toBe('portal')
  // a request that names no place but needs his MacBook or a secret is done there
  expect(doThisOf(facts({ kind: 'errand', id: 'errand_4', host: 'any', need: 'place' })).machine).toBe('macbook')
  expect(doThisOf(facts({ kind: 'errand', id: 'errand_5', host: 'any', need: 'hands' })).machine).toBe('anywhere')
  const approval = parsed(
    doThisOf(facts({ kind: 'errand', id: 'errand_6', host: 'any', need: 'approval', command: 'make rollback' })),
  )
  expect(approval).toMatchObject({ machine: 'console', command: null })
  expect(approval.steps[0]).toBe('Check the command shown, then press Approve.')
})

test('a quarantined signal gives the verb that promotes it, with the repo it names or the one the screen proposes', () => {
  expect(parsed(doThisOf(facts({ kind: 'held_signal', id: 'signal_1', repo: 'argo' })))).toMatchObject({
    machine: 'console',
    command: 'factory signal promote signal_1 --repo argo',
  })
  const unrouted = parsed(
    doThisOf(facts({ kind: 'held_signal', id: 'signal_2', repo: null, unrouted: { proposal: 'harbor' } })),
  )
  expect(unrouted.command).toBe('factory signal promote signal_2 --repo harbor')
  expect(unrouted.steps[0]).toBe('Press Promote to route it to harbor, or Dismiss it with a reason.')
  expect(
    doThisOf(facts({ kind: 'held_signal', id: 'signal_3', repo: null, unrouted: { proposal: null } })).command,
  ).toBe('factory signal promote signal_3 --repo <repo>')
})

test('a long wait says nothing is to be done, gives the look at it and says when the pass wakes it', () => {
  expect(
    parsed(
      doThisOf(
        facts({ kind: 'long_wait', id: 'issue_9', issue: 'issue_9', wait: { until: '2026-12-09T08:00:00Z', held: 2 } }),
      ),
    ),
  ).toMatchObject({
    machine: 'mini',
    command: 'factory issue show 9 --format plain',
    ends: `The planning pass wakes it once its time (${dayWords('2026-12-09')}, 08:00) has passed; 2 open Issues wait behind it.`,
  })
})

test('what he set himself is lifted by a command from the mini, with the date it ends by itself', () => {
  expect(
    parsed(liftOf({ kind: 'switch', repo: 'argo', issue: null, until: '2026-12-10T06:00:00Z' }, false)),
  ).toMatchObject({
    machine: 'mini',
    command: 'factory queue set run --project argo',
    ends: `The drain ends by itself on ${dayWords('2026-12-10')}, 06:00.`,
  })
  expect(liftOf({ kind: 'switch', repo: null, issue: null, until: null }, false)).toMatchObject({
    command: 'factory queue set run',
    ends: null,
  })
  expect(liftOf({ kind: 'switch', repo: 'argo', issue: null, until: '2026-12-09T06:00:00Z' }, true).ends).toBeNull()
  expect(liftOf({ kind: 'pause', repo: 'argo', issue: 'issue_301', until: null }, false)).toMatchObject({
    machine: 'mini',
    command: "factory issue note 301 'go on' --wake",
    ends: null,
  })
  expect(liftOf({ kind: 'pause', repo: 'argo', issue: 'issue_301', until: '2026-12-11T09:00:00Z' }, false).ends).toBe(
    `It wakes by itself on ${dayWords('2026-12-11')}, 09:00.`,
  )
})

test('the redacted block names no command, machine or date', () => {
  expect(parsed(REDACTED_DO_THIS)).toMatchObject({ machine: null, where: 'Not shown here', command: null, ends: null })
})
