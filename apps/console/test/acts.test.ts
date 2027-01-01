import { WENT_ON } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { ruleFor } from '../../server/src/api/policy.ts'
import { requestOf } from '../src/lib/act-request.ts'
import {
  type Act,
  type ChangeFacts,
  changeActs,
  footActs,
  type ChatFacts,
  chatActs,
  talkActs,
  planActs,
  type ProductFacts,
  productActs,
} from '../src/lib/acts.ts'
import { thingAt } from '../src/lib/thing.ts'

const change: ChangeFacts = {
  issue: 'issue_7',
  number: 7,
  title: 'Names are short',
  state: 'queued',
  waitReason: null,
  outcome: null,
  next: false,
  hold: null,
  session: 'lead-7-1',
  orderedBy: 3,
  look: 'https://example.com',
  beside: 4,
  installed: false,
  repo: 'argo',
}
const chat: ChatFacts = {
  thread: 3,
  title: 'Clear Console',
  state: 'works',
  pinned: false,
  product: 'argo',
  newProduct: null,
  new: false,
  endWhy: null,
  endedAt: null,
  held: false,
  installed: false,
}
const ended = { ...chat, state: 'ended' as const, endedAt: '2026-12-25T10:00:00.000Z' }
const product: ProductFacts = {
  slug: 'argo',
  name: 'Argo',
  hasChat: true,
  stop: 'Stop all work on Argo: pause the queue of argo.',
  goOn: 'Go on with Argo: run the queue of argo again.',
  stopCommand: 'factory queue set drain --project argo --paused',
  goOnCommand: 'factory queue set run --project argo',
  pinned: false,
  repos: ['argo'],
  installed: false,
}

/** Every list there is: each state a thing can be in. */
const LISTS: Record<string, Act[]> = {
  queued: changeActs(change),
  held: changeActs({ ...change, hold: 'You paused Argo' }),
  working: changeActs({ ...change, state: 'working' }),
  waiting: changeActs({ ...change, state: 'waiting', waitReason: 'review', session: null }),
  setAside: changeActs({ ...change, state: 'waiting', waitReason: 'paused' }),
  live: changeActs({ ...change, state: 'closed', outcome: 'done' }),
  dropped: changeActs({ ...change, state: 'closed', outcome: 'dropped' }),
  chat: chatActs(chat),
  quietChat: chatActs({ ...chat, state: 'quiet', pinned: true }),
  endedChat: chatActs(ended),
  heldChat: chatActs({ ...ended, held: true }),
  askingEndedChat: chatActs({ ...ended, state: 'asks' }),
  joinedChat: chatActs({ ...ended, endWhy: `${WENT_ON}Fix the import` }),
  talkPage: talkActs(false),
  product: productActs(product),
  stoppedProduct: productActs({ ...product, stop: null }),
  pinnedProduct: productActs({ ...product, pinned: true }),
  silentProduct: productActs({ ...product, hasChat: false, goOn: null }),
}

const all = Object.values(LISTS).flat()

describe('every list', () => {
  test('an act is a write the Console listener forwards, a sentence with words, or a way to a place', () => {
    for (const act of all) {
      const does = act.does
      if (does.kind === 'write') {
        for (const write of [does.write, does.undo].filter((one) => one !== undefined)) {
          expect([write.route, ruleFor(write.method, write.route)?.callers]).toEqual([
            write.route,
            expect.arrayContaining(['console']),
          ])
          // no param of the route is left unfilled
          expect(requestOf(write, 'id').path).not.toContain('undefined')
        }
      } else if (does.kind === 'say') expect(does.say.text.length).toBeGreaterThan(0)
      else if (does.kind === 'box') expect(does.text.endsWith(': ')).toBe(true)
    }
  })

  test('no act stands twice in a list, and none goes under two names', () => {
    const names = new Map<string, Set<string>>()
    for (const [list, acts] of Object.entries(LISTS)) {
      expect([list, new Set(acts.map((act) => act.label)).size]).toEqual([list, acts.length])
      for (const act of acts) names.set(act.id, (names.get(act.id) ?? new Set()).add(act.label))
    }
    for (const [id, labels] of names) expect([id, labels.size]).toEqual([id, 1])
    const byName = new Map(all.map((act) => [act.label, new Set<string>()]))
    for (const act of all) byName.get(act.label)?.add(act.id)
    for (const [label, ids] of byName) expect([label, ids.size]).toEqual([label, 1])
  })

  test('a chat that went on in another is not offered to open again', () => {
    expect(LISTS.joinedChat?.find((act) => act.id === 'open-again')?.grey).toBe('It went on in another chat')
    expect(LISTS.endedChat?.find((act) => act.id === 'open-again')?.grey).toBeUndefined()
  })

  test('no two acts of one list do the same thing under two names', () => {
    for (const [list, acts] of Object.entries(LISTS)) {
      const does = acts.map((act) => JSON.stringify(act.does))
      expect([list, new Set(does).size]).toEqual([list, does.length])
    }
  })

  test('at most seven lines stand before More, and a grey act says why in at most eight words', () => {
    for (const [list, acts] of Object.entries(LISTS)) {
      expect([list, acts.filter((act) => !act.more).length <= 7]).toEqual([list, true])
      for (const act of acts) expect((act.grey ?? '').split(' ').length).toBeLessThanOrEqual(8)
    }
  })

  test('an act that cannot be done now stays, grey', () => {
    const grey = (list: string, id: string) => LISTS[list]?.find((act) => act.id === id)?.grey
    expect(grey('held', 'build-next')).toBe('You paused Argo')
    expect(grey('waiting', 'stop')).toBeDefined()
    expect(grey('waiting', 'write')).toBe('Its agent has ended')
    expect(grey('quietChat', 'stop-answering')).toBe('It is not answering')
    expect(grey('stoppedProduct', 'stop-work')).toBe('It is stopped already')
    // no chat takes it: the command is copied instead
    expect(grey('silentProduct', 'copy-stop')).toBeUndefined()
  })
})

test('an ended chat that still asks has the acts of an ended one', () => {
  expect(LISTS.askingEndedChat).toEqual(LISTS.endedChat)
})

test('an ended chat not yet put away carries the act that puts it away, with its way back', () => {
  expect(LISTS.heldChat?.[0]).toMatchObject({
    id: 'put-away',
    label: 'Put away',
    does: { write: { route: '/v1/threads/:thread/put-away' }, undo: { route: '/v1/threads/:thread/put-back' } },
  })
  expect(LISTS.endedChat?.map((act) => act.id)).not.toContain('put-away')
})

test('a product with no repo names no project and says why it cannot be stopped', () => {
  const none = productActs({ ...product, repos: [], stop: null, goOn: null })
  expect(none.find((act) => act.id === 'stop-work')?.grey).toBe('It has no repo to stop')
  expect(none.find((act) => act.id === 'copy-command')?.does).toMatchObject({
    way: { text: 'factory read product-heads' },
  })
  expect(none.find((act) => act.id === 'its-plans')?.does).toMatchObject({
    way: { path: '/products/argo/plans' },
  })
})

test("a product's plans are its own Plans tab, of one repo or several", () => {
  const plans = (repos: string[]) => productActs({ ...product, repos }).find((act) => act.id === 'its-plans')
  for (const repos of [['argo'], ['argo', 'argo-mail']]) {
    expect(plans(repos)?.does).toEqual({ kind: 'way', way: { go: 'open', path: '/products/argo/plans' } })
    expect(plans(repos)?.grey).toBeUndefined()
  }
})

test('stopping a chat offers to stop its helpers by a sentence to that chat', () => {
  const stop = LISTS.chat?.find((act) => act.id === 'stop-answering')?.does
  if (stop?.kind !== 'write') throw new Error('stop is a write')
  expect(stop.rest?.say.to).toEqual({ thread: 3 })
})

test('a write names its params in the route and takes the click id', () => {
  const stop = LISTS.working?.find((act) => act.id === 'stop')?.does
  if (stop?.kind !== 'write') throw new Error('stop is a write')
  expect(requestOf(stop.write, 'click')).toEqual({
    path: '/issues/7/pause',
    body: { reason: 'stopped on the page', now: true, call: 'click' },
  })
})

test('a link to a change, a chat or a product has a menu; a part of its page or a list has none', () => {
  expect(thingAt('/issues/7')).toEqual({ kind: 'change', number: 7 })
  expect(thingAt('/chats/3')).toEqual({ kind: 'chat', thread: 3 })
  expect(thingAt('/chats/talk')).toEqual({ kind: 'talk' })
  expect(thingAt('/products/argo')).toEqual({ kind: 'product', slug: 'argo' })
  for (const path of [
    '/chats',
    '/chats/3/flow',
    '/products/argo/plans/x/more',
    '/queue',
    '/results/changes/act-3',
    '/artifacts/collections/c',
  ])
    expect(thingAt(path)).toBeNull()
  expect(thingAt('/artifacts/a')).toEqual({ kind: 'document', id: 'a' })
})

test('a plan stops and goes on by a write the Console listener takes, each with its way back', () => {
  const path = '/products/argo/plans/sites'
  const facts = { plan: 'argo/sites', name: 'Sites', path, product: 'argo', installed: false }
  for (const hold of ['stop', 'go-on'] as const) {
    const [first] = planActs({ ...facts, hold })
    if (first?.does.kind !== 'write') throw new Error('not a write')
    for (const write of [first.does.write, first.does.undo]) {
      if (!write) throw new Error('no way back')
      const { path } = requestOf(write, 'x')
      expect(ruleFor(write.method, path)?.callers).toContain('console')
    }
  }
  expect(planActs({ ...facts, hold: null }).map((act) => act.id)).not.toContain('stop-work')
})

test('"Ask about it" says whose thing it asks about, so what it puts stays with that product', () => {
  for (const list of [changeActs(change), chatActs(chat), productActs(product)]) {
    const ask = list.find((act) => act.id === 'ask')
    expect(ask?.does).toMatchObject({ way: { go: 'ask', product: 'argo' } })
  }
})

describe('the foot of a panel', () => {
  const ids = (facts: ChangeFacts, asked = false) => footActs(changeActs(facts), asked)?.map((act) => act.id) ?? null

  test('dropping a change is never its button', () => {
    expect(ids({ ...change, hold: 'Waits on another change' })?.[0]).toBe('beside')
    expect(ids(change)?.[0]).toBe('build-next')
    expect(ids({ ...change, state: 'waiting', waitReason: 'paused' })?.[0]).toBe('go-on')
    expect(ids({ ...change, hold: 'Waits on another change' })).toContain('drop')
  })

  test('a change in line that asks him has no button beside its card', () => {
    expect(ids(change, true)).toBeNull()
    // one with an agent keeps its own
    expect(ids({ ...change, state: 'working' }, true)?.[0]).toBe('stop')
  })
})
