import { WENT_ON, type ThreadListItemView, type ThreadSayTarget } from '@software-factory/contract'
import type * as z from 'zod'

/**
 * What can be done to a change, a chat and a product: one list per kind, drawn alike in the right-click menu, "...", a
 * panel's foot and Find. An act is a write the Console listener forwards (its way back beside it), a sentence said into a
 * chat, or a way to another place. Pure: `components/acts` runs them. Every other kind of thing joins this file with the
 * page that builds it.
 */

/** A write by its policy route: `:name` in the route is taken from `params`; `fresh` is an id made at the click. */
export interface Write {
  method: 'POST' | 'DELETE'
  route: string
  params?: Readonly<Record<string, string | number>>
  body?: Readonly<Record<string, unknown>>
  fresh?: 'call' | 'id'
  /** the body field that takes the number of the chat's newest message, read as the write is sent */
  newest?: 'n'
}

export interface Say {
  to: z.input<typeof ThreadSayTarget>
  text: string
}

/** A way to another place or a dialog of the page: nothing is written by choosing it. */
export type Way =
  | { go: 'open' | 'open-tab'; path: string }
  | { go: 'copy'; text: string; said: string }
  | { go: 'ask'; label: string; value: string; read: string; args: string[]; path: string; product: string | null }
  | { go: 'agent'; path: string }
  | { go: 'look'; url: string }
  | { go: 'beside'; thread: number; change: number }
  | { go: 'new-chat'; product: string }
  | { go: 'queue'; product: string }
  | { go: 'rename' | 'join' | 'move' }

export type Does =
  | {
      kind: 'write'
      write: Write
      done: string
      failed: string
      undo?: Write
      reads?: 'stop-chat'
      /** offered in the toast only while helpers of the stopped agent still run */
      rest?: { label: string; say: Say }
    }
  | { kind: 'say'; say: Say }
  /** a sentence that waits for his words: the chat's box opens with the start of it, nothing is sent */
  | { kind: 'box'; thread: number | null; product: string | null; text: string }
  | { kind: 'way'; way: Way }

export type ActId =
  | 'build-next'
  | 'drop'
  | 'write'
  | 'stop'
  | 'go-on'
  | 'live-page'
  | 'beside'
  | 'differently'
  | 'order-again'
  | 'pin'
  | 'unpin'
  | 'rename'
  | 'mark-new'
  | 'mark-read'
  | 'stop-answering'
  | 'end'
  | 'move'
  | 'join'
  | 'notes'
  | 'its-agent'
  | 'open-again'
  | 'put-away'
  | 'continue'
  | 'new-chat'
  | 'fresh-chat'
  | 'what-waits'
  | 'stop-work'
  | 'work-again'
  | 'its-plans'
  | 'copy-go-on'
  | 'copy-stop'
  | 'ask'
  | 'open'
  | 'copy-link'
  | 'open-tab'
  | 'copy-command'
  | 'later-tomorrow'
  | 'later-monday'
  | 'later-macbook'

export interface Act {
  id: ActId
  label: string
  does: Does
  /** why it cannot be done now, at most eight words: the line stays, grey */
  grey?: string | undefined
  /** its key on a focused row and in the open menu */
  key?: 'a' | 'u' | 's' | 'n' | 'b' | undefined
  /** stands under More */
  more?: boolean | undefined
}

const pageWay = (id: ActId, label: string, way: Way, extra: Partial<Act> = {}): Act => ({
  id,
  label,
  does: { kind: 'way', way },
  ...extra,
})

/** The end of every menu: ask, open, copy the link; a new tab and the command under More. */
function theEnd(of: {
  path: string
  command: string
  ask: { label: string; value: string; read: string; args: string[] }
  /** whose thing it is, by the product's key, name or a repo of it: what is asked stays with it; null: none is known */
  product: string | null
  installed: boolean
}): Act[] {
  return [
    pageWay('ask', 'Ask about it', { go: 'ask', ...of.ask, path: of.path, product: of.product }, { key: 'a' }),
    pageWay('open', 'Open', { go: 'open', path: of.path }),
    pageWay('copy-link', 'Copy link', { go: 'copy', text: of.path, said: 'Link copied' }),
    ...(of.installed
      ? []
      : [pageWay('open-tab', 'Open in new tab', { go: 'open-tab', path: of.path }, { more: true })]),
    pageWay('copy-command', 'Copy command', { go: 'copy', text: of.command, said: 'Command copied' }, { more: true }),
  ]
}

export interface ChangeFacts {
  /** the repo it changes */
  repo: string | null
  /** `issue_<n>` */
  issue: string
  number: number
  title: string
  state: 'settling' | 'queued' | 'working' | 'waiting' | 'watching' | 'closed'
  waitReason: string | null
  outcome: string | null
  /** it is put next already */
  next: boolean
  /** why it cannot start yet, in words; null: it can, or it is not in line */
  hold: string | null
  /** the session of the lead that can be written to, asleep ones too; null: its agent has ended */
  session: string | null
  /** the chat that ordered it */
  orderedBy: number | null
  /** where it can be looked at once live */
  look: string | null
  /** the chat it can stand beside: the one that ordered it, else an open talk; null: none; 'unread': no list yet, 'failed': not read */
  beside: number | 'unread' | 'failed' | null
  installed: boolean
}

const PUT_NEXT = 'put next in the Console'

const sentence = (id: ActId, label: string, to: Say['to'], text: string, extra: Partial<Act> = {}): Act => ({
  id,
  label,
  does: { kind: 'say', say: { to, text } },
  ...extra,
})

export function changeActs(change: ChangeFacts): Act[] {
  const { issue, number, title, state, waitReason } = change
  const beside: Act = {
    id: 'beside',
    label: 'Open beside a chat',
    key: 'b',
    grey:
      change.beside === null
        ? 'No chat to stand beside'
        : change.beside === 'unread'
          ? 'The chats are not read yet'
          : change.beside === 'failed'
            ? 'The chats could not be read'
            : undefined,
    does: { kind: 'way', way: { go: 'beside', thread: Number(change.beside) || 0, change: number } },
  }
  const end = [
    beside,
    ...theEnd({
      path: `/issues/${number}`,
      command: `factory issue show ${number}`,
      ask: { label: title, value: `change #${number}`, read: 'issue show', args: [String(number)] },
      product: change.repo,
      installed: change.installed,
    }),
  ]
  const to = { issue }
  const drop = sentence('drop', 'Drop it', to, `Drop ${title}`)
  const params = { id: number }
  const stopWrite: Write = {
    method: 'POST',
    route: '/issues/:id/pause',
    params,
    body: { reason: 'stopped on the page', now: true },
    fresh: 'call',
  }
  const goOnWrite: Write = {
    method: 'POST',
    route: '/issues/:id/note',
    params,
    body: { text: 'Go on.', wake: true },
    fresh: 'call',
  }

  if (state === 'settling' || state === 'queued') {
    const buildNext: Act = {
      id: 'build-next',
      label: 'Build it next',
      key: 'u',
      grey: change.next ? 'It is next already' : (change.hold ?? undefined),
      does: {
        kind: 'write',
        write: { method: 'POST', route: '/v1/queue/next', body: { issue, why: PUT_NEXT } },
        undo: { method: 'DELETE', route: '/v1/queue/next/:issue', params: { issue } },
        done: 'It is built next',
        failed: 'Not put next',
      },
    }
    return [buildNext, drop, ...end]
  }

  if (state === 'closed') {
    if (change.outcome === 'dropped' || change.outcome === 'cancelled')
      return [sentence('order-again', 'Order it again', to, `Do it after all: ${title}`), ...end]
    return [
      ...(change.look === null ? [] : [pageWay('live-page', 'Open the real page', { go: 'look', url: change.look })]),
      {
        id: 'differently',
        label: 'Do it differently',
        does: { kind: 'box', thread: change.orderedBy, product: null, text: `Do ${title} differently: ` },
      },
      ...end,
    ]
  }

  if (state === 'waiting' && waitReason === 'paused') {
    return [
      {
        id: 'go-on',
        label: 'Go on',
        does: {
          kind: 'write',
          write: goOnWrite,
          undo: stopWrite,
          done: 'It goes on',
          failed: 'Not let go on',
        },
      },
      drop,
      ...end,
    ]
  }

  return [
    pageWay(
      'write',
      'Write to its agent',
      { go: 'agent', path: `/agents/${change.session}` },
      { grey: change.session === null ? 'Its agent has ended' : undefined },
    ),
    {
      id: 'stop',
      label: 'Stop',
      key: 's',
      grey: state === 'working' ? undefined : 'It waits, there is nothing to stop',
      does: {
        kind: 'write',
        write: stopWrite,
        undo: goOnWrite,
        done: 'Stopped. It waits for Go on',
        failed: 'Not stopped',
      },
    },
    ...end,
  ]
}

/**
 * The acts of a panel's foot, the first drawn as its button: a working change's Stop, the one press it needs, else the
 * first that works. Dropping a change is never that button. `asked`: a change in line waits for his word, the panel's
 * own card holds the button then, and the foot has only "..." (null).
 */
export function footActs(acts: readonly Act[], asked: boolean): Act[] | null {
  // only a change in line is put next
  if (asked && acts.some((act) => act.id === 'build-next')) return null
  const stop = acts.find((act) => act.id === 'stop' && act.grey === undefined)
  const first = stop ?? acts.find((act) => act.grey === undefined && act.id !== 'open' && act.id !== 'drop')
  return first ? [first, ...acts.filter((act) => act !== first && act.id !== 'open')] : [...acts]
}

/** The page of "Just talk" is no one chat: it begins one first. */
export const talkActs = (installed: boolean): Act[] => [
  pageWay('fresh-chat', 'New chat', { go: 'new-chat', product: '' }, { key: 'n' }),
  ...theEnd({
    path: '/chats/talk',
    command: 'factory thread list',
    ask: { label: 'Just talk', value: 'the talks', read: 'thread list', args: [] },
    product: null,
    installed,
  }),
]

export type ChatFacts = Pick<
  ThreadListItemView,
  'thread' | 'title' | 'state' | 'pinned' | 'product' | 'newProduct' | 'new' | 'endWhy' | 'endedAt' | 'held'
> & { installed: boolean }

export interface DocumentFacts {
  /** its repo or product; null: it names none */
  product: string | null
  id: string
  title: string
  revision: number
  installed: boolean
}

export function documentActs(document: DocumentFacts): Act[] {
  const { id, title, revision } = document
  return [
    {
      id: 'mark-read',
      label: 'Mark as read',
      does: {
        kind: 'write',
        write: { method: 'POST', route: '/v1/artifacts/:id/read', params: { id }, body: {} },
        done: 'Marked as read',
        failed: 'It could not be marked as read',
      },
    },
    ...theEnd({
      path: `/artifacts/${id}`,
      command: `factory artifact show ${id}`,
      ask: { label: title, value: `revision ${revision}`, read: 'library', args: [] },
      product: document.product,
      installed: document.installed,
    }),
  ]
}

export function chatActs(chat: ChatFacts): Act[] {
  const { thread, title } = chat
  const params = { thread }
  const verb = (name: string, body: Record<string, unknown> = {}): Write => ({
    method: 'POST',
    route: `/v1/threads/:thread/${name}`,
    params,
    body,
  })
  const end = theEnd({
    path: `/chats/${thread}`,
    command: `factory thread show ${thread}`,
    ask: { label: title, value: `chat ${thread}`, read: 'thread show', args: [String(thread)] },
    product: chat.product,
    installed: chat.installed,
  })
  const pinned = chat.pinned
  const pin: Act = {
    id: pinned ? 'unpin' : 'pin',
    label: pinned ? 'Unpin' : 'Pin',
    does: {
      kind: 'write',
      write: verb(pinned ? 'unpin' : 'pin'),
      undo: verb(pinned ? 'pin' : 'unpin'),
      done: pinned ? 'Unpinned' : 'Pinned to the list',
      failed: pinned ? 'Not unpinned' : 'Not pinned',
    },
  }
  const move = pageWay('move', 'Move to', { go: 'move' }, { more: true })
  // by `endedAt`: an ended chat whose question is open reads as asking
  if (chat.endedAt !== null)
    return [
      ...(chat.held
        ? [
            {
              id: 'put-away' as const,
              label: 'Put away',
              does: {
                kind: 'write' as const,
                write: verb('put-away'),
                undo: verb('put-back'),
                done: 'Put away',
                failed: 'Not put away',
              },
            },
          ]
        : []),
      {
        id: 'open-again',
        label: 'Open again',
        // a chat that was joined into another is refused a reopen: the join's own Undo puts it back
        grey: chat.endWhy?.startsWith(WENT_ON) ? 'It went on in another chat' : undefined,
        does: {
          kind: 'write',
          write: verb('reopen'),
          undo: verb('end'),
          done: 'Opened again',
          failed: 'Not opened again',
        },
      },
      pageWay('continue', 'Continue in a new chat', { go: 'new-chat', product: chat.product ?? '' }),
      // an ended chat keeps a pin he set and offers no new one
      ...(pinned ? [pin] : []),
      ...end.filter((act) => act.id !== 'ask'),
      move,
    ]
  return [
    pin,
    pageWay('rename', 'Rename', { go: 'rename' }),
    {
      id: 'mark-new',
      label: 'Mark as new',
      more: true,
      grey: chat.new ? 'It is new already' : undefined,
      does: {
        kind: 'write',
        write: verb('unread'),
        undo: { ...verb('read'), newest: 'n' },
        done: 'Marked as new',
        failed: 'Not marked',
      },
    },
    {
      id: 'stop-answering',
      label: 'Stop answering',
      key: 's',
      grey: chat.state === 'works' ? undefined : 'It is not answering',
      does: {
        kind: 'write',
        write: verb('stop'),
        done: 'It stopped answering',
        failed: 'Not stopped',
        reads: 'stop-chat',
        rest: { label: 'Stop them too', say: { to: { thread }, text: 'Stop the helpers you still have running too.' } },
      },
    },
    {
      id: 'end',
      label: 'End',
      does: {
        kind: 'write',
        write: verb('end'),
        undo: verb('reopen'),
        done: 'Ended. A message opens it again',
        failed: 'Not ended',
      },
    },
    ...end,
    move,
    pageWay('join', 'Join with', { go: 'join' }, { more: true }),
    // the notes have no tab until someone wrote, and the chat's agent has its own page
    pageWay('notes', 'Notes', { go: 'open', path: `/chats/${thread}?tab=notes` }, { more: true }),
    pageWay('its-agent', 'Its agent', { go: 'agent', path: `/agents/thread-${thread}` }, { more: true }),
  ]
}

export interface PlanActFacts {
  product: string | null
  /** `<project>/<plan>` */
  plan: string
  name: string
  /** its page */
  path: string
  /** what a stop or a go on would do; null: a finished or later plan, or one the roadmap does not list */
  hold: 'stop' | 'go-on' | null
  installed: boolean
}

export function planActs({ plan, name, path, hold, product, installed }: PlanActFacts): Act[] {
  const write = (verb: 'pause' | 'resume'): Write => ({
    method: 'POST',
    route: `/v1/plans/${verb}`,
    body: { plan, reason: verb === 'pause' ? 'stopped on the page' : 'went on on the page' },
  })
  return [
    ...(hold === 'stop'
      ? [
          {
            id: 'stop-work' as const,
            label: 'Stop the plan',
            does: {
              kind: 'write' as const,
              write: write('pause'),
              undo: write('resume'),
              done: 'Stopped. No new step starts',
              failed: 'Not stopped',
            },
          },
        ]
      : []),
    ...(hold === 'go-on'
      ? [
          {
            id: 'work-again' as const,
            label: 'Go on',
            does: {
              kind: 'write' as const,
              write: write('resume'),
              undo: write('pause'),
              done: 'Its steps may start again',
              failed: 'Not resumed',
            },
          },
        ]
      : []),
    ...theEnd({
      path,
      command: `factory read plan-roadmap --plan ${plan} --format plain`,
      ask: { label: name, value: 'plan', read: 'plan-roadmap', args: ['--plan', plan] },
      product,
      installed,
    }),
  ]
}

export interface ProductFacts {
  /** the slug its page and chats stand under */
  slug: string
  name: string
  /** a chat may be said to about it now */
  hasChat: boolean
  /** the sentences of its switch (`switchActs`), null where nothing of it runs or nothing is stopped */
  stop: string | null
  goOn: string | null
  /** the commands of the same switch, for a product no chat takes */
  stopCommand: string | null
  goOnCommand: string | null
  /** he keeps it in the rail; null: not read, so neither pin nor unpin is offered */
  pinned: boolean | null
  repos: readonly string[]
  installed: boolean
}

export function productActs(product: ProductFacts): Act[] {
  const { slug, name } = product
  const to = { product: slug }
  const noChat = product.hasChat ? undefined : 'No chat takes it'
  // a product may have no repo the factory knows: no project then answers for it
  const repo = product.repos[0]
  const read = repo === undefined ? { read: 'read product-heads', args: [] } : { read: 'project show', args: [repo] }
  return [
    pageWay('new-chat', 'New chat for it', { go: 'new-chat', product: slug }, { key: 'n' }),
    pageWay('what-waits', 'What waits', { go: 'queue', product: name }),
    ...(product.goOn === null
      ? []
      : [
          product.hasChat || product.goOnCommand === null
            ? sentence('work-again', 'Let it work again', to, product.goOn, { grey: noChat })
            : pageWay('copy-go-on', 'Copy the command to go on', {
                go: 'copy',
                text: product.goOnCommand,
                said: 'Command copied',
              }),
        ]),
    ...(product.pinned === null ? [] : [pinAct(slug, product.pinned)]),
    ...theEnd({
      path: `/products/${slug}`,
      command: ['factory', read.read, ...read.args].join(' '),
      ask: { label: name, value: 'product', ...read },
      product: slug,
      installed: product.installed,
    }),
    product.hasChat || product.stopCommand === null
      ? sentence('stop-work', 'Stop its work', to, product.stop ?? `Stop all work on ${name}.`, {
          grey:
            noChat ??
            (product.stop === null
              ? repo === undefined
                ? 'It has no repo to stop'
                : 'It is stopped already'
              : undefined),
          more: true,
        })
      : pageWay(
          'copy-stop',
          'Copy the command to stop it',
          { go: 'copy', text: product.stopCommand, said: 'Command copied' },
          { more: true },
        ),
    pageWay('its-plans', 'Its plans', { go: 'open', path: `/products/${slug}/plans` }, { more: true }),
  ]
}

/** Keeps a product in the rail, the same on every device, and takes it out again. */
function pinAct(key: string, pinned: boolean): Act {
  const verb = (name: 'pin' | 'unpin'): Write => ({
    method: 'POST',
    route: `/v1/products/:key/${name}`,
    params: { key },
    body: {},
  })
  return {
    id: pinned ? 'unpin' : 'pin',
    label: pinned ? 'Unpin' : 'Pin',
    does: {
      kind: 'write',
      write: verb(pinned ? 'unpin' : 'pin'),
      undo: verb(pinned ? 'pin' : 'unpin'),
      done: pinned ? 'Unpinned' : 'Pinned to the rail',
      failed: pinned ? 'Not unpinned' : 'Not pinned',
    },
  }
}

export interface MatterFacts {
  product: string | null
  /** the matter's id, as `?item=` holds it */
  id: string
  title: string
  /** what puts it off, by its label; empty where it cannot be: a held signal and a chat's question */
  later: readonly {
    id: 'later-tomorrow' | 'later-monday' | 'later-macbook'
    label: string
    body: Record<string, unknown>
  }[]
  installed: boolean
}

export function matterActs(matter: MatterFacts): Act[] {
  const route = '/v1/matters/:id/later'
  const params = { id: matter.id }
  return [
    ...matter.later.map(({ id, label, body }): Act => ({
      id,
      label,
      does: {
        kind: 'write',
        write: { method: 'POST', route, params, body },
        undo: { method: 'POST', route, params, body: { now: true } },
        done: 'Stored: it comes back',
        failed: 'Not put off',
      },
    })),
    ...theEnd({
      path: `/yours?item=${encodeURIComponent(matter.id)}`,
      command: 'factory read yours',
      ask: { label: matter.title, value: matter.title, read: 'read yours', args: [] },
      product: matter.product,
      installed: matter.installed,
    }),
  ]
}
