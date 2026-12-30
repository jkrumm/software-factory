// scans: apps/console/src/routeTree.gen.ts
import { expect, test } from 'bun:test'
import { thingAt } from '../src/lib/thing.ts'

/** A route whose address holds a name or a number is a thing with acts, or it says here why it is none. */
const NONE: Record<string, string> = {
  '/agents/$id': 'an agent has no acts of its own: its chat or change has them',
  '/checkpoints/$id': 'a checkpoint is answered on its page',
  '/artifacts/collections/$id': 'a collection is pinned from Find',
  '/results/changes/$id': "the machine's own change has no acts",
  '/limits/machines/$place': 'machines and subscriptions have no menu yet (plan row dn-status)',
  '/chats/$id/machines/$place': 'machines and subscriptions have no menu yet (plan row dn-status)',
  '/chats/$id/bottleneck': 'a room beside a chat is a part of its page',
  '/chats/$id/delivery': 'a room beside a chat is a part of its page',
  '/chats/$id/flow': 'a room beside a chat is a part of its page',
  '/chats/$id/impact': 'a room beside a chat is a part of its page',
  '/chats/$id/machines': 'a room beside a chat is a part of its page',
  '/chats/$id/overview': 'a room beside a chat is a part of its page',
  '/chats/$id/queue': 'a room beside a chat is a part of its page',
  '/chats/$id/subscriptions': 'a room beside a chat is a part of its page',
  '/products/$name/documents': "a part of the product's page",
  '/products/$name/plans/': "a part of the product's page",
  '/products/$name/setup': "a part of the product's page",
  '/products/$name/work': "a part of the product's page",
  '/projects/$name': 'a repo is not a product: it has no acts',
  '/projects/$name/': 'a repo is not a product: it has no acts',
  '/projects/$name/health': 'a repo is not a product: it has no acts',
  '/projects/$name/hygiene': 'a repo is not a product: it has no acts',
  '/projects/$name/marks': 'a repo is not a product: it has no acts',
  '/projects/$name/plan': 'a repo is not a product: it has no acts',
  '/projects/$name/setup': 'a repo is not a product: it has no acts',
  '/projects/$name/shipped': 'a repo is not a product: it has no acts',
  '/projects/$name/work': 'a repo is not a product: it has no acts',
}

test('every route with a parameter has a kind of thing or a named exception', async () => {
  const tree = await Bun.file(new URL('../src/routeTree.gen.ts', import.meta.url)).text()
  const block = /interface FileRoutesByFullPath \{([\s\S]*?)\n\}/.exec(tree)?.[1] ?? ''
  const routes = [...block.matchAll(/'([^']*\$[^']*)':/g)].map((match) => match[1] as string)
  expect(routes.length).toBeGreaterThan(10)
  const path = (route: string) => route.replaceAll(/\$[a-z]+/g, '1')
  const unnamed = routes.filter((route) => (thingAt(path(route)) === null) !== Object.hasOwn(NONE, route))
  expect(unnamed).toEqual([])
  expect(Object.keys(NONE).filter((route) => !routes.includes(route))).toEqual([])
})
