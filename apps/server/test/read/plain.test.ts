import { shortOf } from '../../src/read/short-name.ts'
import { describe, expect, test } from 'bun:test'
import type {
  ReadAsk,
  ReadHealthLine,
  ReadIssueCard,
  ReadIssueDetail,
  ReadSessionCard,
} from '@software-factory/contract'
import { describeEvent, stateSentence } from '../../src/read/describe.ts'
import { aboutOf, cut, fallbackWords, firstSentence, plainText } from '../../src/read/plain.ts'
import { plain } from '../../src/read/words.ts'
import {
  redactAsk,
  redactHealth,
  redactIssueCard,
  redactIssueDetail,
  redactSessionCard,
} from '../../src/read/surface.ts'

describe('plain words', () => {
  test('ids become words and a path its last segment', () => {
    expect(plainText('Issue 12 waits on lead-12-2 at /Users/me/code/argo/Makefile')).toBe(
      'An Issue waits on the lead at Makefile',
    )
    expect(plainText('decision_0192abc and 3f2a9c1d7e are gone')).toBe('And are gone')
    expect(plainText('see issue_7')).toBe('See an Issue')
  })

  test('a text that begins with a path keeps the first letter of what follows it; other starts are capitalised', () => {
    expect(plainText('/scenarios/expr-n67: broke')).toBe('expr-n67: broke')
    expect(plainText('  /Users/me/code/Makefile fails')).toBe('Makefile fails')
    expect(plainText('see /scenarios/expr-n67')).toBe('See expr-n67')
    expect(plainText('the lead waits')).toBe('The lead waits')
  })

  test('cut ends at a word, the first sentence stops at its full stop', () => {
    expect(cut('one two three four five six', 15)).toBe('one two three…')
    expect(firstSentence('Fix the login. Then more words follow.')).toBe('Fix the login.')
  })

  test('a line with only ids still has words', () => {
    expect(fallbackWords('lead-12-1', 'ask').short).toBe('The lead')
    expect(fallbackWords('', 'health').summary).toBe('A line that needs a look')
  })

  test('what an Issue is for skips a sentence that says where it came from', () => {
    expect(aboutOf('Login crashes', 'Filed from Hermes. The login page crashes on submit.')).toBe(
      'The login page crashes on submit.',
    )
    expect(aboutOf('Login crashes', null)).toBe('Login crashes')
  })

  test('an event reads as a sentence with no id and an unknown kind is never blank', () => {
    expect(describeEvent('verdict_given', { artifact: 'artifact_1', verdict: 'changes' })).toBe(
      'Reviewed: needs changes.',
    )
    expect(describeEvent('asked', { decision: { id: 'decision_1' } })).toBe('Asked the owner for a decision.')
    expect(
      describeEvent('ask_refused', { checkpoint: 'decision_1', kind: 'decision', reason: 'iris answered 400' }),
    ).toBe("Iris refused the owner's Decision question: Iris answered 400")
    expect(describeEvent('brand_new_kind', {})).toBe('Brand new kind.')
    expect(describeEvent('noted', { text: 'use staging' }, 'owner')).toMatch(/^A note for the lead was recorded: /)
    expect(describeEvent('noted', { text: 'use staging' }, 'owner')).not.toContain('reached')
    expect(describeEvent('paused', { reason: 'hold' }, 'owner')).toBe('Paused by the owner: Hold')
    expect(describeEvent('paused', { reason: 'check' }, 'thread:3')).toBe('Paused by the agent of a chat: Check')
    expect(describeEvent('paused', { reason: 'message 7: stop' }, 'thread:3')).toBe(
      "Paused by the agent of a chat on the owner's message 7: Stop",
    )
  })

  test('state and wait have sentences', () => {
    expect(stateSentence({ state: 'waiting', reason: 'decision', outcome: null })).toBe(
      'At work (waits for you): on the owner to decide.',
    )
  })

  test('a done change says the sentence of its ship', () => {
    const done = { state: 'closed', reason: null, outcome: 'done' }
    expect(stateSentence({ ...done, result: 'A chat shows its model.' })).toBe('A chat shows its model.')
    expect(stateSentence(done)).toBe('Closed as done.')
    expect(stateSentence({ ...done, outcome: 'dropped', result: 'A chat shows its model.' })).toBe('Dropped.')
  })

  test('a queued Issue names the reason the queue order gives', () => {
    const queued = { state: 'queued', reason: null, outcome: null }
    expect(stateSentence(queued)).toBe('Queued: waits only for its turn.')
    expect(
      stateSentence({
        ...queued,
        queue: {
          kind: 'drain',
          message: 'weatherorb is draining since 2026-11-22, set by the owner: see issue_12',
        },
      }),
    ).toBe('Queued (paused by you): weatherorb is draining since 2026-11-22, set by the owner: see an Issue.')
    expect(
      stateSentence({
        ...queued,
        queue: { kind: 'claim', message: 'the repo is full', repoName: 'argo', heldBy: 7 },
      }),
    ).toBe('Queued (agents at once): another Issue holds argo, it starts when that claim frees.')
    expect(stateSentence({ ...queued, queue: { kind: 'claim', message: 'the repo is full', repoName: 'argo' } })).toBe(
      'Queued (agents at once): the claims on argo are full, so it starts when one frees.',
    )
    // named by the primary hold, as the counts: the first reason's words are not said for it
    expect(stateSentence({ ...queued, queue: { kind: 'load', kinds: ['load', 'claim'], message: 'busy' } })).toBe(
      'Queued (agents at once): the claims on its repo are full, so it starts when one frees.',
    )
    expect(stateSentence({ ...queued, queue: { kind: 'chain', message: 'waits for Issue 3 to close' } })).toBe(
      'Queued (waits for a change): waits for an Issue to close.',
    )
    expect(
      stateSentence({
        ...queued,
        queue: { kind: 'tests', message: 'the test line is long: more steps wait than run' },
      }),
    ).toBe('Queued (its test place is taken): the test line is long: more steps wait than run.')
  })
})

const card = (visible: boolean): ReadIssueCard => ({
  id: 12,
  ref: 'issue_12',
  filedTitle: 'secret title',
  title: 'secret title',
  short: 'secret title',
  summary: 'secret summary',
  about: 'secret about',
  state: 'waiting',
  reason: 'decision',
  outcome: null,
  repo: 'chat',
  repoName: 'chat',
  visible,
  kind: 'bug',
  size: null,
  gate: false,
  leadSeat: null,
  filedBy: null,
  lead: 'lead-12-1',
  account: 'max1',
  quota: null,
  insights: {
    startedAt: '2026-11-07T10:00:00.000Z',
    endedAt: null,
    elapsedMs: 5,
    workingMs: 3,
    turns: 2,
    toolCalls: null,
    subagents: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    models: [],
    cost: null,
    windowPoints: null,
    attempts: 1,
    partial: true,
  },
  createdAt: '2026-11-07T10:00:00.000Z',
  updatedAt: '2026-11-07T10:00:00.000Z',
  closedAt: null,
  heldBy: null,
  waitingOnOwner: true,
  seat: null,
  lane: null,
})

const session = (visible: boolean): ReadSessionCard => ({
  id: 'lead-12-1',
  issue: 12,
  issueRef: 'issue_12',
  parent: null,
  role: 'lead',
  title: 'Issue lead: secret',
  short: 'Issue lead: secret',
  summary: 'secret',
  state: 'working',
  status: 'working',
  wait: null,
  account: 'max1',
  quota: null,
  model: null,
  program: 'claude-code',
  turn: 3,
  terminal: { id: 't1', name: 'lead-12-1', space: '/x/chat', tab: 'tab', workspace: null },
  address: 't1',
  tab: 'tab',
  transcriptPath: '/x/t.jsonl',
  repo: 'chat',
  visible,
  since: '2026-11-07T10:00:00.000Z',
  lastActivityAt: '2026-11-07T10:00:00.000Z',
  insights: card(visible).insights,
})

describe('the read token', () => {
  test('a work repo card loses its words and keeps ids, state, counts and times', () => {
    const red = redactIssueCard(card(true))
    expect(red).toMatchObject({
      id: 12,
      ref: 'issue_12',
      title: 'Issue #12',
      filedTitle: 'Issue #12',
      summary: 'Text of a work repository is not shown.',
      repo: 'visible',
      repoName: 'visible',
      state: 'waiting',
      lead: 'lead-12-1',
      updatedAt: '2026-11-07T10:00:00.000Z',
    })
    expect(JSON.stringify(red)).not.toContain('secret')
  })

  test('a work repo card loses its seat reason and its lane; another repo keeps both', () => {
    const seat: NonNullable<ReadIssueCard['seat']> = {
      tier: 'opus',
      effort: 'medium',
      role: 'architect',
      why: 'marked reason',
      moveUp: false,
    }
    const red = redactIssueCard({ ...card(true), seat, lane: 'marked-lane' })
    expect(red.seat).toEqual({ ...seat, why: null })
    expect(red.lane).toBeNull()
    expect(JSON.stringify(red)).not.toContain('marked')
    const plain = { ...card(false), seat, lane: 'marked-lane' }
    expect(redactIssueCard(plain)).toBe(plain)
  })

  test('another repo is left untouched', () => {
    const plain = card(false)
    expect(redactIssueCard(plain)).toBe(plain)
    expect(redactSessionCard(session(false))).toEqual(session(false))
  })

  test('a work session loses title, summary, repo, terminal and transcript', () => {
    const red = redactSessionCard(session(true))
    expect(JSON.stringify(red)).not.toContain('secret')
    expect(red).toMatchObject({
      terminal: null,
      address: null,
      tab: null,
      repo: null,
      transcriptPath: null,
      turn: 3,
      state: 'working',
    })
  })

  test('a detail loses timeline words, evidence notes and the text of its asks, and its sessions are redacted', () => {
    const detail: ReadIssueDetail = {
      ...card(true),
      orderedBy: { thread: 1, title: 'work words', message: null },
      why: 'secret why',
      filer: { session: 's-1', folder: 'work-repo-1' },
      plan: 'work-repo-1/upkeep',
      ranOn: null,
      edges: { after: [], before: [] },
      atOwner: { decisions: [], questions: [], review: null },
      shown: { look: 'https://secret', live: 'secret', tried: 'live', picture: true },
      errands: [
        {
          id: 'errand_1',
          summary: 'secret',
          state: 'open',
          raisedAt: '2026-11-07T10:00:00.000Z',
          closedAt: null,
          closedKind: null,
          answered: false,
          reachedOwner: true,
          hasCheck: true,
          lastCheckedAt: '2026-11-07T10:30:00.000Z',
          checkNote: 'secret',
          nextCheckAt: '2026-11-07T16:30:00.000Z',
        },
      ],
      timeline: [{ at: '2026-11-07T10:00:00.000Z', kind: 'asked', text: 'secret words', session: 'lead-12-1' }],
      evidence: [{ kind: 'review', link: 'https://secret', note: 'secret', at: '2026-11-07T10:00:00.000Z' }],
      asks: [
        {
          id: 'decision_1',
          question: 'secret?',
          options: ['secret'],
          default: 'secret',
          answer: 'secret',
          askedAt: '2026-11-07T10:00:00.000Z',
          recommendation: 'secret',
          checked: 'secret',
          status: 'answered',
          answeredAt: '2026-11-07T10:05:00.000Z',
          settledBy: 'owner',
        },
      ],
      triage: [
        {
          at: '2026-11-07T09:00:00.000Z',
          outcome: 'filed',
          title: 'secret',
          text: 'secret',
          origin: 'you',
          trust: 'owner',
          source: 'secret-source',
          kind: 'request',
          link: 'https://secret',
        },
      ],
      redBranchFix: null,
      notes: [{ at: '2026-11-07T10:01:00.000Z', text: 'secret', session: 'lead-12-1', delivered: true, typedAt: null }],
      artifacts: [
        {
          id: 'artifact_1',
          kind: 'spec',
          title: 'secret',
          revisions: 2,
          verdict: 'looks_good',
          verdictBy: 'owner',
          at: '2026-11-07T10:02:00.000Z',
          linked: false,
        },
      ],
      shipping: [
        {
          at: '2026-11-07T10:03:00.000Z',
          attempt: 1,
          result: 'accepted',
          detail: null,
          commits: ['secret'],
          review: { present: true, note: 'secret' },
          acceptance: [{ status: 'not_met', text: 'secret' }],
          decided: ['secret. Revert: secret'],
          idea: ['secret. Why: secret'],
          watch: {
            startedAt: '2026-11-07T10:03:00.000Z',
            windowMs: 60000,
            answer: 'passed',
            answeredAt: '2026-11-07T10:04:00.000Z',
          },
          checks: [{ at: '2026-11-07T10:04:00.000Z', result: 'green', summary: 'secret' }],
        },
        {
          at: '2026-11-07T10:02:30.000Z',
          attempt: 1,
          result: 'refused',
          detail: 'secret',
          commits: [],
          review: { present: false, note: null },
          acceptance: null,
          decided: [],
          idea: [],
          watch: null,
          checks: [],
        },
      ],
      sessions: [session(true)],
    }
    const red = redactIssueDetail(detail)
    expect(red.filer).toBeNull()
    expect(red.plan).toBeNull()
    expect(red.why).toBeNull()
    expect(redactIssueDetail({ ...detail, visible: false }).plan).toBeNull()
    // an open repo's Issue keeps its words, never its filer: the folder may be a work repo's name
    expect(redactIssueDetail({ ...detail, visible: false }).filer).toBeNull()
    expect(JSON.stringify(red)).not.toContain('secret')
    // whether it was tried is the lead's word on the change too
    expect(red.shown).toBeNull()
    expect(red.timeline[0]).toMatchObject({ kind: 'asked', text: 'asked', session: 'lead-12-1' })
    expect(red.asks[0]).toMatchObject({
      id: 'decision_1',
      askedAt: '2026-11-07T10:00:00.000Z',
      status: 'answered',
      settledBy: 'owner',
    })
    expect(red.triage[0]).toMatchObject({ outcome: 'filed', kind: 'request', origin: 'you', link: null })
    expect(red.notes[0]).toMatchObject({ text: '', delivered: true })
    expect(red.artifacts[0]).toMatchObject({ id: 'artifact_1', revisions: 2, verdict: 'looks_good' })
    expect(red.shipping[0]).toMatchObject({
      result: 'accepted',
      commits: [],
      decided: [],
      idea: [],
      watch: { answer: 'passed' },
    })
    expect(red.shipping[1]?.detail).toBe('')
    expect(red.errands[0]).toMatchObject({
      id: 'errand_1',
      state: 'open',
      checkNote: null,
      lastCheckedAt: '2026-11-07T10:30:00.000Z',
      nextCheckAt: '2026-11-07T16:30:00.000Z',
    })
  })

  test('an ask and a health line of a work repo get an opaque id and no text', () => {
    const ask: ReadAsk = {
      id: 'decision_1',
      kind: 'decision',
      source: 'decision',
      issue: 12,
      issueRef: 'issue_12',
      short: 'secret',
      summary: 'secret',
      text: 'secret',
      at: '2026-11-07T10:00:00.000Z',
      stale: false,
      repo: 'chat',
      session: 'lead-12-1',
      visible: true,
    }
    const red = redactAsk(ask)
    expect(red.id).toMatch(/^redacted:[0-9a-f]{12}$/)
    expect(JSON.stringify(red)).not.toContain('secret')
    expect(red).toMatchObject({ issue: 12, at: ask.at, stale: false, kind: 'decision' })
    const line: ReadHealthLine = {
      id: 'checkout:issue_12:1',
      kind: 'checkout',
      short: 'secret',
      summary: 'secret',
      text: 'secret',
      since: null,
      repo: 'chat',
      visible: true,
    }
    expect(JSON.stringify(redactHealth(line))).not.toContain('secret')
    expect(redactHealth({ ...line, visible: false })).toEqual({ ...line, visible: false })
  })
})

test('a word with an underscore is no id: an id needs a digit after it', () => {
  expect(plainText('the event_loop and the signal_handler stall')).toBe('The event_loop and the signal_handler stall')
  expect(plain('the issue_id column of errand_0199')).toBe('the issue_id column of an Errand')
})

test('a raw name of an unfiled row is cleaned like a stored one, and one with no words gives way to the title', () => {
  expect(shortOf('fix(mail): Mail saves', 'A title')).toBe('Mail saves')
  expect(shortOf(`Mail ${'saves '.repeat(30)}`, 'A title').length).toBeLessThanOrEqual(60)
  expect(shortOf('chore:', 'A title')).toBe('A title')
})
