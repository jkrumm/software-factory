import { describe, expect, test } from 'bun:test'
import { loadOwnersLine, makeNotifier } from '../src/adapters/ntfy/ntfy.ts'
import { answerLink, decisionPage, deepLink } from '../src/domains/checkpoints/page.ts'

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

  test('the checkpoint link defaults to the Console listener on its port, which serves the page at its root', () => {
    const { consoleUrl } = loadOwnersLine({})
    expect(consoleUrl).toBe('http://127.0.0.1:7795')
    expect(deepLink(consoleUrl, 'errand_1')).toBe('http://127.0.0.1:7795/checkpoints/errand_1')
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
