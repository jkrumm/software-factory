import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { unknownBodyKeys } from '../src/body-schema.ts'
import { OPERATIONS } from '../src/generated/operations.ts'
import { run } from '../src/run.ts'

const operation = (operationId: string) => {
  const op = OPERATIONS.find((one) => one.operationId === operationId)
  if (!op) throw new Error(`no operation ${operationId}`)
  return op
}

describe('unknownBodyKeys', () => {
  test('a body key the contract does not name is reported; the contract keys are not', () => {
    const ship = operation('issue.ship')
    expect(unknownBodyKeys(ship, { attempt: 1, call: 'ship-1', met: 'tests pass' })).toEqual(['met'])
    expect(unknownBodyKeys(ship, { attempt: 1, call: 'ship-1', acceptance: ['met: tests pass'] })).toEqual([])
  })

  test('a body that is not an object reports nothing', () => {
    expect(unknownBodyKeys(operation('issue.ship'), 'text')).toEqual([])
  })
})

describe('the ship notice on stderr', () => {
  let server: ReturnType<typeof Bun.serve>

  beforeAll(() => {
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () =>
        Response.json({
          status: 'ok',
          version: 'dev',
          reason: null,
          heartbeat: { ok: true, reason: null, tickAt: null, queueMovedAt: null },
        }),
    })
  })

  afterAll(async () => {
    await server.stop(true)
  })

  test('a dropped body key is named on stderr with its flag form', async () => {
    let err = ''
    await run(['issue', 'ship', 'issue_5321', '--attempt', '1', '--call', 'ship-1', '--body', '{"met":"tests pass"}'], {
      env: { FACTORY_URL: server.url.href },
      out: () => {},
      err: (text) => {
        err += text
      },
      stdin: () => Promise.resolve(''),
      readFile: (path) => Bun.file(path).text(),
    })
    const notice = (JSON.parse(err.split('\n')[0] ?? '') as { notice: { kind: string; message: string; fix: string } })
      .notice
    expect(notice.kind).toBe('correction')
    expect(notice.message).toContain('"met" is not a body key')
    expect(notice.message).toContain('nothing is stored for it')
    expect(notice.message).toContain('--met is the flag form')
    expect(notice.fix).toBe('')
  })
})
