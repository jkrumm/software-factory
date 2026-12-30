import { describe, expect, test } from 'bun:test'
import { loadOwnersLine, makeNotifier } from '../src/adapters/ntfy/ntfy.ts'
import {
  answerLink,
  decisionPage,
  deepLink,
  errandPage,
  type Message,
  reviewPage,
  sittingPage,
} from '../src/domains/checkpoints/page.ts'

/** The headers each of the messages is published with, in order. */
async function publishedAs(messages: Message[]): Promise<Headers[]> {
  const seen: Headers[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => {
      seen.push(request.headers)
      return new Response('ok')
    },
  })
  try {
    const notifier = makeNotifier(loadOwnersLine({ FACTORY_NTFY_URL: server.url.href, NTFY_TOKEN: 'test' }))
    for (const message of messages) expect((await notifier.send(message)).ok).toBe(true)
    return seen
  } finally {
    await server.stop(true)
  }
}

describe("the owner's line", () => {
  test('the buttons go as a Latin-1 safe Actions header that holds the answer route', async () => {
    const seen: Headers[] = []
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) => {
        seen.push(request.headers)
        return new Response('ok')
      },
    })
    try {
      const line = loadOwnersLine({ FACTORY_NTFY_URL: server.url.href, NTFY_TOKEN: 'test' })
      const url = answerLink(line.consoleUrl, 'decision_1')
      const page = decisionPage({
        issue: { id: 'issue_3', repo: 'example' },
        link: deepLink(line.consoleUrl, 'decision_1'),
        answerUrl: url,
        decision: 'decision_1',
        question: 'Which one?',
        options: [{ label: 'Größe — “groß” 🎉' }, { label: 'klein, “knapp”; nein' }],
        default: null,
        form: 'f1',
      })
      expect((await makeNotifier(line).send(page)).ok).toBe(true)
      const header = seen[0]?.get('actions') ?? ''
      expect(header).toMatch(/^[\x20-\x7e]+$/)
      const actions = JSON.parse(header) as { url: string; body: string; label: string; action: string }[]
      expect(actions.map((action) => [action.action, action.url, action.label])).toEqual(
        page.actions.map((action) => ['http', url, action.label]),
      )
      expect(JSON.parse(actions[0]?.body ?? '')).toEqual({ answer: 'Größe — “groß” 🎉', form: 'f1' })
    } finally {
      await server.stop(true)
    }
  })

  const about = { issue: { id: 'issue_3', repo: 'example' }, link: 'http://127.0.0.1:7795/yours' }
  const errand = errandPage({
    link: about.link,
    errand: 'errand_1',
    act: 'Approve',
    minutes: 2,
    stops: null,
    endsAt: null,
  })

  test('an Errand and a Decision go at priority 4, a review and the sitting notice at 3, a letter at none', async () => {
    const seen = await publishedAs([
      decisionPage({
        ...about,
        decision: 'decision_1',
        question: 'Which one?',
        options: [],
        default: null,
        answerUrl: '',
        form: 'f1',
      }),
      errand,
      reviewPage({ ...about, artifact: 'artifact_1', revision: 2, kind: 'spec', title: 'Build' }),
      sittingPage({ consoleUrl: 'http://127.0.0.1:7795', minutes: 5, at: new Date(0) }),
      { kind: 'letter', title: 'Factory', body: 'Today', link: about.link, actions: [] },
    ])
    expect(seen.map((headers) => headers.get('priority'))).toEqual(['4', '4', '3', '3', null])
  })

  test('a checkpoint names the sequence a repeat replaces, where ntfy takes it', async () => {
    const seen = await publishedAs([
      decisionPage({
        ...about,
        decision: 'decision_1',
        question: 'Which one?',
        options: [],
        default: null,
        answerUrl: '',
        form: 'f1',
      }),
      errand,
      reviewPage({ ...about, artifact: 'artifact_1', revision: 2, kind: 'spec', title: 'Build' }),
      { ...errand, checkpoint: 'errand/1' },
      { kind: 'letter', title: 'Factory', body: 'Today', link: about.link, actions: [] },
    ])
    expect(seen.map((headers) => headers.get('x-sequence-id'))).toEqual([
      'decision_1',
      'errand_1',
      'artifact_1',
      null,
      null,
    ])
  })

  test('a clear is a PUT on the sequence with the bearer token; a refusal says so', async () => {
    const seen: string[] = []
    let status = 200
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) => {
        seen.push(`${request.method} ${new URL(request.url).pathname} ${request.headers.get('authorization')}`)
        return new Response('ok', { status })
      },
    })
    try {
      const notifier = makeNotifier(loadOwnersLine({ FACTORY_NTFY_URL: server.url.href, NTFY_TOKEN: 'test' }))
      expect((await notifier.clear('decision_1')).ok).toBe(true)
      expect(seen).toEqual(['PUT /factory/decision_1/clear Bearer test'])
      status = 401
      expect(await notifier.clear('decision_1')).toMatchObject({ ok: false, error: { detail: 'ntfy answered 401' } })
    } finally {
      await server.stop(true)
    }
  })

  test('the checkpoint link defaults to the Console listener on its port, which serves the page at its root', () => {
    const { consoleUrl } = loadOwnersLine({})
    expect(consoleUrl).toBe('http://127.0.0.1:7795')
    expect(deepLink(consoleUrl, 'errand_1')).toBe('http://127.0.0.1:7795/yours?item=errand_1')
  })

  test('the default follows FACTORY_CONSOLE_PORT', () => {
    expect(loadOwnersLine({ FACTORY_CONSOLE_PORT: '8080' }).consoleUrl).toBe('http://127.0.0.1:8080')
  })

  test('FACTORY_CONSOLE_URL overrides the default', () => {
    expect(
      loadOwnersLine({ FACTORY_CONSOLE_PORT: '8080', FACTORY_CONSOLE_URL: 'https://factory.example.com' }).consoleUrl,
    ).toBe('https://factory.example.com')
  })
})
