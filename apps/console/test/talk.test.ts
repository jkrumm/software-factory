import { describe, expect, test } from 'bun:test'
import type { PlanGraphModel, PlanGraphNode, PlanRoadmapModel, ThreadView } from '@software-factory/contract'
import {
  placeIn,
  type TalkItem,
  actKey,
  agentWords,
  blockersInOrder,
  commentsWords,
  drawnSteps,
  heldWords,
  issueWords,
  landedWords,
  mergeThread,
  openPlan,
  planEnd,
  planFigures,
  plansInOrder,
  ifStartedWords,
  legendOf,
  planStand,
  planWords,
  takesWords,
  waitingWords,
  stateWords,
  stepLine,
  talkItems,
  underOf,
  endingLines,
  actLine,
  endingParts,
  toldParts,
  orderWords,
  questionParts,
} from '../src/lib/talk.ts'
import { cutAtWord } from '../src/lib/plain.ts'
import { format } from '../src/lib/format.ts'

describe('why a message waits', () => {
  test("the server's time is shown as written, today's and another day's", () => {
    expect(heldWords('no account until 14:30')).toBe('Goes on at 14:30')
    expect(heldWords('no account until 2026-12-28 09:00')).toBe('Goes on at 2026-12-28 09:00')
    expect(heldWords('no account')).toBe('No account is free. It goes on once one is.')
  })
})

describe('the line under a message', () => {
  test('leaves a turn at work to the line over the box', () => {
    const under = (state: string) => stateWords({ state } as ThreadView['messages'][number])
    expect([under('received'), under('reading'), under('answered')]).toEqual(['Received', null, null])
  })
})

describe('the line over the box', () => {
  const open = { takenAt: null, heldWhy: null }
  test('says nothing where the message itself says why nothing picks it up', () => {
    expect(agentWords({ agent: null, open, heardAt: null, now: 0 })).toBe('Starting an agent')
    expect(agentWords({ agent: null, open: { ...open, heldWhy: 'stuck: no login' }, heardAt: null, now: 0 })).toBeNull()
    expect(agentWords({ agent: null, open: null, heardAt: null, now: 0 })).toBeNull()
  })
})

describe('a newer page put into the held chat', () => {
  const view = (ns: number[], more: boolean) =>
    ({ messages: ns.map((n) => ({ n, acts: [] })), own: [], renewals: [], more }) as unknown as ThreadView
  const numbers = (chat: ThreadView) => chat.messages.map((m) => m.n)

  test('keeps the older ones it overlaps', () => {
    expect(numbers(mergeThread(view([1, 2, 3], false), view([3, 4], true)))).toEqual([1, 2, 3, 4])
  })

  test('drops one the newest page no longer has: it was taken back', () => {
    expect(numbers(mergeThread(view([1, 2, 3], false), view([1, 2], false)))).toEqual([1, 2])
    expect(numbers(mergeThread(view([1], false), view([], false)))).toEqual([])
  })

  test('takes the page alone when more came than it holds, so no gap stays', () => {
    const merged = mergeThread(view([1, 2], false), view([60, 61], true))
    expect([numbers(merged), merged.more]).toEqual([[60, 61], true])
  })

  test('drops one the newest page no longer lists: it moved away', () => {
    expect(numbers(mergeThread(view([1, 2, 3, 4], false), view([2, 4], true)))).toEqual([1, 2, 4])
  })

  test('takes the page alone at the join, and keeps what he scrolled up to afterwards', () => {
    const joined = (ns: number[]) =>
      ({ ...view(ns, true), ended: { why: null, lines: null, joinedInto: 7 } }) as ThreadView
    expect(numbers(mergeThread(view([1, 2, 3], false), joined([3])))).toEqual([3])
    expect(numbers(mergeThread(joined([1, 3]), joined([3])))).toEqual([1, 3])
  })
})

describe('the cards under a turn', () => {
  const card = { name: 'Phone', outcome: null, now: null, built: 1, total: 12, atWork: 2 }
  const act = (over: Record<string, unknown>) =>
    ({
      act: 'plan.landed',
      target: 'argo/phone@abc',
      title: null,
      state: 'active',
      wait: null,
      stops: false,
      detail: { plan: 'argo/phone', added: 12, changed: 0, dropped: 0 },
      at: '2026-12-27T10:00:00.000Z',
      ...over,
    }) as ThreadView['own'][number]
  const message = (acts: ThreadView['own'][number][]) => ({ n: 1, acts }) as unknown as ThreadView['messages'][number]

  test('a plan is one card where it first landed, and a later landing is a line under it', () => {
    const first = act({ plan: card })
    const again = act({
      plan: card,
      target: 'argo/phone@def',
      at: '2026-12-27T11:00:00.000Z',
      detail: { plan: 'argo/phone', added: 2, changed: 0, dropped: 1 },
    })
    const under = underOf([message([first])], [again])
    expect(under.get(actKey(first))).toMatchObject({ kind: 'plan', later: ['2 steps added, 1 dropped'] })
    expect(under.get(actKey(again))).toBeNull()
  })

  test('a landing nothing reads stays a line, a filed Issue is a card', () => {
    const unread = act({})
    const filed = act({ act: 'issue.new', target: 'issue_7', state: 'working', detail: {} })
    const under = underOf([message([unread, filed])], [])
    expect(under.get(actKey(unread))?.kind).toBe('line')
    expect(under.get(actKey(filed))).toMatchObject({ kind: 'issue', number: '7' })
    expect(landedWords({})).toBe('Landed again')
  })

  test('says what a stop leaves running, and that a plan held before its first step waits for his start', () => {
    expect(planWords(card, planStand(card, 'active'))).toBeNull()
    expect(planStand(card, 'paused')).toBe('stopped')
    expect(planWords(card, 'stopped')).toBe('Stopped. Agents at work finish what they have: 2 steps')
    expect(planStand({ built: 0, total: 12, atWork: 0 }, 'paused')).toBe('proposed')
    expect(planWords(card, planStand({ ...card, built: 12 }, 'active'))).toBeNull()
  })

  test('the key under a plan counts the open steps by look', () => {
    const kinds = ['shipped', 'at_work', 'at_work', 'can_start', 'cannot_yet'].map((kind) => ({ kind }))
    expect(legendOf(kinds).map((one) => one.words)).toEqual(['2 at work', '1 can start', '1 cannot start yet'])
  })

  test('a held plan says when it would end and how wide it runs', () => {
    const now = new Date('2026-12-29T09:39:00').getTime()
    const end = { endsAt: new Date('2026-12-29T18:00:00').toISOString(), why: null }
    expect(ifStartedWords(end, now)).toBe('About 18:00 today, if it starts now')
    expect(takesWords(8.2, 6)).toBe('About 8 hours, up to 6 agents at once')
    expect(takesWords(null, 0)).toBeNull()
  })

  test('the line over the box says what an idle chat waits for, and nothing with no agent at work', () => {
    const now = new Date('2026-12-29T09:42:00').getTime()
    const since = new Date('2026-12-29T09:40:00').toISOString()
    const work = [{ group: 'atWork', since }]
    expect(waitingWords({ workCounts: { atWork: 3 }, work }, now)).toBe('3 agents at work, longest 2 min')
    expect(waitingWords({ workCounts: { atWork: 0 }, work: [] }, now)).toBeNull()
  })

  test('an Issue says where it stands, and a hold reaches the card on an older page', () => {
    expect([issueWords('waiting', 'paused'), issueWords('watching', null)]).toEqual(['Paused by you', 'Proving'])
    const filed = (state: string, stops: boolean) =>
      act({ act: 'issue.new', target: 'issue_7', detail: {}, state, stops })
    const at = (n: number, acts: ThreadView['own'], own: ThreadView['own'] = []) =>
      ({ messages: [{ n, acts }], own, renewals: [], more: false }) as unknown as ThreadView
    const merged = mergeThread(at(1, [filed('working', true)]), at(2, [], [filed('waiting', false)]))
    expect(merged.messages.flatMap((m) => m.acts.map((one) => one.stops))).toEqual([false])
  })

  test('every card of a plan says where the newest read says it stands', () => {
    const view = (n: number, built: number) =>
      ({
        messages: [{ n, acts: [act({ plan: { ...card, built }, at: `2026-12-27T1${n}:00:00.000Z` })] }],
        own: [],
        renewals: [],
        more: false,
      }) as unknown as ThreadView
    const merged = mergeThread(view(1, 1), view(2, 5))
    expect(merged.messages.flatMap((m) => m.acts.map((one) => one.plan?.built))).toEqual([5, 5])
  })
})

const chatPlan = (ref: string, since = '2026-12-01T00:00:00Z') => ({ plan: ref, name: ref, outcome: null, since })
const message = (plan: string | null, at: string) => ({ plan, storedAt: at, acts: [] })
const chat = (plans: ReturnType<typeof chatPlan>[], messages: unknown[] = [], own: unknown[] = []) =>
  ({ plans, messages, own }) as unknown as ThreadView

describe('the plan the Plan tab opens', () => {
  const refs = (view: ThreadView) => plansInOrder(view).map((plan) => plan.plan)
  const two = [chatPlan('app/old', '2026-12-01T00:00:00Z'), chatPlan('app/new', '2026-12-02T00:00:00Z')]

  test('is the one held last while the talk names none', () => {
    expect(refs(chat(two))).toEqual(['app/new', 'app/old'])
    expect(openPlan(plansInOrder(chat(two)), '')?.plan).toBe('app/new')
  })

  test('is the one named last: by a message, or by what the agent did', () => {
    const said = chat(two, [message('app/new', '2026-12-03T00:00:00Z'), message('app/old', '2026-12-04T00:00:00Z')])
    expect(refs(said)).toEqual(['app/old', 'app/new'])
    const landed = {
      act: 'plan.landed',
      target: 'app/new@abc',
      detail: { plan: 'app/new' },
      at: '2026-12-05T00:00:00Z',
    }
    expect(refs(chat(two, said.messages, [landed]))).toEqual(['app/new', 'app/old'])
    const paused = { act: 'plan.pause', target: 'app/old', detail: {}, at: '2026-12-06T00:00:00Z' }
    expect(refs(chat(two, said.messages, [landed, paused]))).toEqual(['app/old', 'app/new'])
  })

  test('is the one the address names, and none of a plan the chat does not hold', () => {
    const ordered = plansInOrder(chat(two))
    expect(openPlan(ordered, 'app/old')?.plan).toBe('app/old')
    expect(openPlan(ordered, 'app/gone')?.plan).toBe('app/new')
    expect(openPlan([], '')).toBeNull()
  })

  test('is none for 56 plans, which stand as rows until one is picked', () => {
    const many = Array.from({ length: 56 }, (_, i) => chatPlan(`app/p${i}`))
    const ordered = plansInOrder(chat(many))
    expect(ordered).toHaveLength(56)
    expect(openPlan(ordered, '')).toBeNull()
    expect(openPlan(ordered, 'app/p40')?.plan).toBe('app/p40')
    expect(openPlan(ordered.slice(0, 6), '')).not.toBeNull()
  })
})

const NOW = Date.parse('2026-12-27T12:00:00Z')
const soon = {
  state: 'building',
  holder: null,
  since: null,
  until: null,
  sentence: 'One step is being built.',
} as const

describe('how far a plan is and when it ends', () => {
  const end = { endsAt: '2027-01-08T12:00:00Z', hoursLeft: 12, by: 'pace', why: null } as const
  const figures = { built: 14, total: 18, now: soon, end }
  const day = (iso: string) => format.date(new Date(iso), 'long', { year: undefined })

  test('the end the read says, in one wording; none for a plan that is over or says nothing', () => {
    expect(planEnd(figures, NOW)).toBe(`about ${day(end.endsAt)}`)
    expect(planEnd({ ...figures, end: { endsAt: null, hoursLeft: null, by: 'unknown', why: 'Paused' } }, NOW)).toBe(
      'Paused',
    )
    expect(planEnd({ ...figures, end: null }, NOW)).toBeNull()
    expect(planEnd({ ...figures, now: { ...soon, state: 'over' } }, NOW)).toBeNull()
  })

  test('comes from the roadmap: open, finished lately, later, else unknown', () => {
    const roadmap = {
      entries: [{ plan: 'app/open', built: 14, buildTotal: 18, now: soon, end }],
      recent: [{ plan: 'app/done', shipped: 7, built: 5, total: 5, now: soon }],
      later: [{ plan: 'app/later', rows: 3, now: soon }],
    } as unknown as PlanRoadmapModel
    expect(planFigures(roadmap, 'app/open')).toMatchObject({ built: 14, total: 18, end })
    expect(planFigures(roadmap, 'app/done')).toMatchObject({ built: 5, total: 5 })
    expect(planFigures(roadmap, 'app/later')).toMatchObject({ built: 0, total: 3 })
    expect(planFigures(roadmap, 'app/old')).toEqual({ built: null, total: null, steps: null, now: null, end: null })
  })
})

const node = (id: string, over: Partial<PlanGraphNode> = {}): PlanGraphNode => ({
  id,
  key: id,
  repo: 'app',
  title: `Step ${id}`,
  short: `Step ${id}`,
  issue: 1,
  state: 'queued',
  closed: false,
  outcome: null,
  closedAt: null,
  seat: null,
  root: null,
  gates: [],
  minutes: 1,
  ...over,
})
const root = (cls: 'work' | 'gate' | 'owner' | 'held', over: object = {}) =>
  ({ class: cls, why: 'its file is invalid', ref: 'x', since: null, gate: null, ...over }) as PlanGraphNode['root']
const graph = (nodes: PlanGraphNode[], waits: [string, string][] = []): PlanGraphModel => ({
  at: '2026-12-27T12:00:00Z',
  plan: 'app/demo',
  nodes,
  edges: waits.map(([from, to]) => ({ from, to, kind: 'after', days: null, held: false, satisfied: false })),
  chunks: {},
  critical: [],
})

describe('the line under a step', () => {
  const line = (one: PlanGraphNode, waits: [string, string][] = []) =>
    stepLine(one, graph([node('before', { title: 'undo' }), one], waits), NOW)

  test('built with its time: the clock today, the day before that', () => {
    const at = '2026-12-27T08:00:00Z'
    const closed = { closed: true, state: 'closed', outcome: 'done' }
    expect(line(node('a', { ...closed, closedAt: at }))).toBe(
      `shipped, ${format.time(new Date(at), { hour: '2-digit', minute: '2-digit' })}`,
    )
    expect(line(node('a', { ...closed, closedAt: '2026-12-20T08:00:00Z' }))).toStartWith('shipped, ')
    expect(line(node('a', { closed: true, issue: null }))).toBe('shipped')
    expect(line(node('a', { ...closed, outcome: 'dropped' }))).toBe('dropped')
  })

  test('at work, you, waits for a step, waits until a day, else what stops it or next', () => {
    expect(line(node('a', { state: 'working' }))).toBe('at work')
    expect(line(node('a', { root: root('owner') }))).toBe('you')
    expect(line(node('a', { gates: ['owner'] }))).toBe('you')
    expect(line(node('a', { root: root('work') }), [['before', 'a']])).toBe('waits for undo')
    const gate = { kind: 'date', ref: null, nextCheck: '2027-01-04T00:00:00Z' }
    expect(line(node('a', { root: root('gate', { gate }) }))).toBe(
      `waits until ${format.date(new Date(gate.nextCheck), 'long', { year: undefined })}`,
    )
    expect(line(node('a', { root: root('held') }))).toBe('its file is invalid')
    expect(line(node('a', { root: root('work') }))).toBe('next')
  })

  test('its blockers stand with the furthest down the chain first, so the narrow list nests it there', () => {
    const view = graph(
      ['a', 'b', 'c', 'd'].map((id) => node(id)),
      [
        ['a', 'b'],
        ['b', 'c'],
        ['a', 'd'],
        ['c', 'd'],
      ],
    )
    expect(blockersInOrder(view).get('d')).toEqual(['c', 'a'])
  })

  test('over 40 open steps the built ones are counted and not drawn', () => {
    const built = [node('done', { closed: true })]
    const open = (n: number) => Array.from({ length: n }, (_, i) => node(`o${i}`))
    expect(drawnSteps(graph([...built, ...open(40)]))).toMatchObject({ counted: 0 })
    const big = drawnSteps(graph([...built, ...open(41)]))
    expect([big.steps.length, big.counted]).toEqual([41, 1])
  })
})

describe('his comments on a document in the talk', () => {
  const comment = (n: number, over: Record<string, unknown> = {}) =>
    ({
      n,
      id: `annotation:${n}`,
      kind: 'comment',
      to: null,
      state: 'received',
      acts: [],
      storedAt: `2026-12-27T10:0${n}:00.000Z`,
      text: `Too long.\n\n--- page ---\ndocument: The plan\nartifact: artifact_01a2, revision 1\nquoted: x`,
      ...over,
    }) as unknown as ThreadView['messages'][number]

  test('those that follow one another on one document are one line, another document is its own', () => {
    const answer = comment(3, { id: 'thread:reply:1', kind: 'answer', to: 1, state: null, text: 'Done.' })
    const other = comment(4, { text: 'No.\n\n--- page ---\ndocument: Other\nartifact: artifact_02b3, revision 2' })
    const items = talkItems([comment(1), comment(2), answer, other], [], [])
    expect(
      items.map((item) =>
        item.kind === 'comments'
          ? [item.document.id, item.messages.length, item.notes.map((note) => note.n)]
          : item.kind,
      ),
    ).toEqual([
      ['artifact_01a2', 2, [3]],
      ['artifact_02b3', 1, []],
    ])
  })

  test('one answered in the chat, passed on or carrying a verdict is its own message', () => {
    const said = comment(2, { id: 'thread:answer:1', kind: 'answer', to: 1, state: null, text: 'Why?' })
    const verdict = comment(3, { id: 'verdict:artifact_01a2:1' })
    const passed = comment(4, { passed: { thread: 9, title: 'Elsewhere' } })
    const items = talkItems([comment(1), said, verdict, passed], [], [])
    expect(items.map((item) => item.kind)).toEqual(['message', 'message', 'message'])
  })

  test('the line says what became of them', () => {
    const line = (states: string[], latest: number | null) =>
      commentsWords(
        {
          document: { id: 'artifact_01a2', title: 'The plan', revision: 1 },
          messages: states.map((state, n) => comment(n, { state })),
        },
        latest,
      )
    expect(line(['received', 'reading'], 1)).toBe('2 comments on The plan')
    expect(line(['answered', 'reading'], 2)).toBe('2 comments on The plan, 1 answered, revision 2')
    expect(
      line(
        Array.from({ length: 5 }, () => 'answered'),
        2,
      ),
    ).toBe('5 comments answered, revision 2')
    expect(line(['answered'], null)).toBe('1 comment answered')
  })
})

describe('acts of its own idea', () => {
  const act = (minute: number, target = `issue_${minute}`) =>
    ({
      act: 'issue.note',
      target,
      at: new Date(Date.UTC(2026, 11, 27, 10, minute)).toISOString(),
    }) as unknown as ThreadView['own'][number]
  const shape = (items: ReturnType<typeof talkItems>) =>
    items.map((item) => (item.kind === 'act' ? item.acts.length : item.kind))
  const message = {
    n: 1,
    id: 'msg:1',
    kind: 'message',
    to: null,
    state: 'answered',
    author: 'owner',
    acts: [],
    storedAt: '2026-12-27T10:02:30.000Z',
    text: 'And now?',
  } as unknown as ThreadView['messages'][number]

  test('four in a row are one line with four acts', () => {
    expect(shape(talkItems([], [act(0), act(1), act(2), act(3)], []))).toEqual([4])
  })

  test('a message or a line across the talk between them splits them', () => {
    const own = [act(1), act(2), act(3), act(4)]
    expect(shape(talkItems([message], own, []))).toEqual([2, 'message', 2])
    expect(shape(talkItems([], own, [], { tidied: [Date.UTC(2026, 11, 27, 10, 2, 30)] }))).toEqual([2, 'tidied', 2])
  })

  test('one eleven minutes after the first of a line begins its own', () => {
    expect(shape(talkItems([], [act(0), act(10), act(11)], []))).toEqual([2, 1])
  })
})

describe('the lines of an ending', () => {
  test('a heading with nothing is left out, and so is an old copy of an answer', () => {
    const answer = '**All nine.**\nMessage #119 named every open plan.'
    const old = 'Out: **All nine.** Message #119…\nWaits: nothing\nYours: nothing'
    expect(endingLines(old, [answer])).toEqual([])
    expect(endingLines('Out: nothing\nWaits: a reading\nYours: nothing')).toEqual([
      { key: 'waits', value: 'a reading' },
    ])
    expect(endingLines('Yours: Pick one')).toEqual([{ key: 'yours', value: 'Pick one' }])
    expect(endingLines('All nine are open.')).toBeNull()
  })

  test('single asterisks and a list mark go too', () => {
    expect(endingParts('* Pick *one* of the two')).toEqual([{ text: 'Pick one of the two', link: null }])
  })

  test('results are links and no sign of Markdown is left', () => {
    expect(endingParts('**Done:** [Read the queue](/issues/7), [Talk](/projects/argo/plan) built, `x`')).toEqual([
      { text: 'Done: ', link: null },
      { text: 'Read the queue', link: { to: 'issue', id: '7' } },
      { text: ', ', link: null },
      { text: 'Talk', link: { to: 'plan', id: 'argo' } },
      { text: ' built, x', link: null },
    ])
    expect(endingParts('[Talk](/products/argo/plans/talk)')).toEqual([
      { text: 'Talk', link: { to: 'plan', id: 'argo/talk' } },
    ])
    const landed = { act: 'plan.landed', target: 'argo/talk@abc123', title: null, state: null, at: '', detail: {} }
    expect(actLine(landed as unknown as Parameters<typeof actLine>[0]).link).toEqual({ to: 'plan', plan: 'argo/talk' })
  })
})

describe('an answer to a follow-up message', () => {
  const said = (n: number, over: Record<string, unknown> = {}) =>
    ({
      n,
      id: `msg:${n}`,
      kind: 'message',
      to: null,
      state: 'answered',
      author: 'owner',
      acts: [],
      storedAt: `2026-12-27T10:0${n}:00.000Z`,
      text: `text ${n}`,
      ...over,
    }) as unknown as ThreadView['messages'][number]

  test('an answer to an edited comment is shown under the message the chain starts from', () => {
    const first = said(1)
    const edit = said(2, { id: 'annotation:1:1', to: 1, text: 'edited' })
    const answerToFirst = said(3, { id: 'thread:reply:1', kind: 'answer', to: 1, state: null, text: 'First answer' })
    const answerToEdit = said(4, { id: 'thread:reply:2', kind: 'answer', to: 2, state: null, text: 'Edit answer' })
    const items = talkItems([first, edit, answerToFirst, answerToEdit], [], [])
    expect(
      items.map((item) => (item.kind === 'message' ? item.replies.map((reply) => reply.text) : item.kind)),
    ).toEqual([['edited', 'First answer', 'Edit answer']])
  })
})

describe('what the agent was told', () => {
  const linked = (text: string) => toldParts(text).filter((part) => part.link !== null)

  test('names each Issue by its title, as a link, without its id', () => {
    const text = [
      'Everything you filed on message #436 has ended:',
      '- done: The line (the thin one) (issue_12544)',
      '- still open beside it: issue_12 The walk',
      '- open errand of issue_7: plug it in',
    ].join('\n')
    expect(linked(text).map((part) => [part.text, part.link?.id])).toEqual([
      ['The line (the thin one)', '12544'],
      ['The walk', '12'],
      ['this Issue', '7'],
    ])
    expect(
      toldParts(text)
        .map((part) => part.text)
        .join(''),
    ).not.toContain('issue_')
  })

  test('keeps a text without them whole', () => {
    const text = 'Rhythm: every 1h until 2026-12-31. Look now: the queue\nIf there is nothing to tell, say so.'
    expect(
      toldParts(text)
        .map((part) => part.text)
        .join(''),
    ).toBe(text)
  })
})

describe('the place he reads a chat at', () => {
  const line = (id: string) => ({ id, kind: 'tidied' }) as unknown as TalkItem
  const said = (id: string, n: number) => ({ id, kind: 'message', message: { n } }) as unknown as TalkItem
  const items = [line('a'), said('b', 4), line('c'), said('d', 9)]

  test('is kept with the number of its message, a line with the one before it', () => {
    expect(placeIn(items, { id: 'd', offset: 3 })).toEqual({ id: 'd', offset: 3, n: 9 })
    expect(placeIn(items, { id: 'c', offset: 0 })).toEqual({ id: 'c', offset: 0, n: 4 })
    // above every message held: one further back than the first after it
    expect(placeIn(items, { id: 'a', offset: 0 })).toEqual({ id: 'a', offset: 0, n: 3 })
    expect(placeIn(items, null)).toBeNull()
  })
})

describe('what the orders of a turn came to', () => {
  const act = (name: string, detail: Record<string, unknown> = {}) => ({ act: name, detail }) as never
  test('counts changes and steps, and the other acts apart', () => {
    expect(orderWords([act('issue.new'), act('issue.new'), act('issue.new')])).toBe('3 changes ordered')
    expect(orderWords([act('plan.landed', { added: 7 })])).toBe('7 steps ordered')
    expect(orderWords([act('issue.new'), act('plan.landed', { added: 1 }), act('issue.note')])).toBe(
      '1 change and 1 step ordered, 1 other act',
    )
    expect(orderWords([act('issue.note'), act('issue.prio')])).toBe('2 acts')
    expect(orderWords([])).toBeNull()
  })
})

describe('what a question card asks', () => {
  test('a question first is asked alone, the rest is why', () => {
    expect(questionParts('Which plan shall I pause? I recommend the dense one. Nothing is paused yet.')).toEqual({
      question: 'Which plan shall I pause?',
      why: 'I recommend the dense one. Nothing is paused yet.',
    })
  })
  test('a closing question is asked, what stands before it is why', () => {
    expect(questionParts('The cores are busy. Ten jobs improve the factory.\n\nMay the rebuild go first?')).toEqual({
      question: 'May the rebuild go first?',
      why: 'The cores are busy. Ten jobs improve the factory.',
    })
  })
  test('without a question mark the first sentence is asked', () => {
    expect(questionParts('Say which one. Nothing starts before that.')).toEqual({
      question: 'Say which one.',
      why: 'Nothing starts before that.',
    })
    expect(questionParts('Say which one')).toEqual({ question: 'Say which one', why: undefined })
  })
  test('Markdown with bold and a list reads as plain sentences', () => {
    const text = '**Which way?** Two are open:\n\n1. Keep the order\n- Put [the rebuild](/plans) first'
    expect(questionParts(text)).toEqual({
      question: 'Which way?',
      why: 'Two are open: Keep the order Put the rebuild first',
    })
  })
  test('a one-paragraph message asks only its closing questions', () => {
    expect(questionParts('Two plans are open. Shall I pick the dense one? Or the other?')).toEqual({
      question: 'Shall I pick the dense one? Or the other?',
      why: 'Two plans are open.',
    })
  })
  test('a long why is cut at a word', () => {
    expect(cutAtWord('All cores are busy, and ten jobs wait.', 22)).toBe('All cores are busy…')
    expect(cutAtWord('Short.', 22)).toBe('Short.')
  })
})
