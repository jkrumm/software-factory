import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type SocketListener, listenOnSocket } from '../../src/adapters/socket/listener.ts'
import { healthOf } from '../../src/read/health.ts'
import { ok } from '../../src/kernel/result.ts'

const NOW = new Date('2026-11-07T12:00:00Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms)

describe('what /health makes of its facts', () => {
  test('a stale tick is unhealthy with the heartbeat names unchanged; the database still comes first', () => {
    const stale = healthOf({
      version: 'v',
      databaseFailure: null,
      tickAt: ago(120_000).toISOString(),
      queueMovedAt: null,
      tickFailure: 'the last successful tick was 120 s ago',
    })
    expect(stale).toEqual({
      status: 'unhealthy',
      version: 'v',
      reason: 'the last successful tick was 120 s ago',
      heartbeat: {
        ok: false,
        reason: 'the last successful tick was 120 s ago',
        tickAt: ago(120_000).toISOString(),
        queueMovedAt: null,
      },
      lines: [],
      loops: [],
    })
    expect(
      healthOf({ version: 'v', databaseFailure: 'down', tickAt: null, queueMovedAt: null, tickFailure: 'x' }).reason,
    ).toBe('down')
    expect(healthOf({ version: 'v', databaseFailure: null, tickAt: null, queueMovedAt: null }).status).toBe('ok')
  })

  test('a notice is the reason of a factory that is still ok; a failure outranks it', () => {
    const starting = healthOf({
      version: 'v',
      databaseFailure: null,
      tickAt: null,
      queueMovedAt: null,
      notice: 'starting',
    })
    expect(starting.status).toBe('ok')
    expect(starting.reason).toBe('starting')
    expect(starting.heartbeat).toEqual({ ok: true, reason: 'starting', tickAt: null, queueMovedAt: null })
    expect(
      healthOf({ version: 'v', databaseFailure: null, tickAt: null, queueMovedAt: null, notice: 'n', tickFailure: 'f' })
        .reason,
    ).toBe('f')
  })

  test('door lines and loops inform: the status stays ok and the heartbeat names are the same', () => {
    const health = healthOf({
      version: 'v',
      databaseFailure: null,
      tickAt: null,
      queueMovedAt: null,
      lines: [{ source: 'door', text: 'a monitor is unrouted', since: null }],
      loops: [{ name: 'leads', ok: false, lastOkAt: null, lastError: 'boom', intervalMs: 10_000 }],
    })
    expect(health.status).toBe('ok')
    expect(Object.keys(health.heartbeat).sort()).toEqual(['ok', 'queueMovedAt', 'reason', 'tickAt'])
    expect(health.lines).toHaveLength(1)
    expect(health.loops?.[0]?.lastError).toBe('boom')
  })
})

describe('the hook socket', () => {
  let dir = ''
  let listener: SocketListener | undefined
  afterEach(async () => {
    await listener?.stop()
    listener = undefined
    if (dir) rmSync(dir, { recursive: true, force: true })
  })
  const handlers = {
    event: async () => ok({ recorded: true, reacted: null }),
    stopCheck: async () => ok({ sendBack: false, message: null }),
  }

  test('is mode 0600 in a directory of its own, and is removed when it stops', async () => {
    dir = mkdtempSync('/tmp/factory-sock-')
    const path = join(dir, 'state', 'hook.sock')
    listener = await listenOnSocket(path, handlers)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(statSync(join(dir, 'state')).mode & 0o777).toBe(0o700)
    await listener.stop()
    listener = undefined
    expect(existsSync(path)).toBe(false)
  })

  test('a line of a kind a release removed is answered 200 and never reaches the handler', async () => {
    dir = mkdtempSync('/tmp/factory-sock-')
    const path = join(dir, 'hook.sock')
    let reached = 0
    listener = await listenOnSocket(path, {
      ...handlers,
      event: async () => {
        reached++
        return ok({ recorded: true, reacted: null })
      },
    })
    const post = (kind: string) =>
      fetch('http://localhost/events', {
        unix: path,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'k', session: 'lead-1-1', kind, at: '2026-11-07T12:00:00Z' }),
      })
    const retired = await post('prompt_idle')
    expect(retired.status).toBe(200)
    expect(await retired.json()).toEqual({ recorded: false, reacted: null })
    expect((await post('not_a_kind')).status).toBe(400)
    expect(reached).toBe(0)
  })

  test('a socket file nothing answers on is replaced; one that answers is never taken over', async () => {
    dir = mkdtempSync('/tmp/factory-sock-')
    const path = join(dir, 'hook.sock')
    writeFileSync(path, '')
    chmodSync(path, 0o600)
    listener = await listenOnSocket(path, handlers)
    const answer = await fetch('http://localhost/sessions/lead-1-1/stop-check', {
      unix: path,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stopHookActive: false, backgroundTasks: false }),
    })
    expect(await answer.json()).toEqual({ sendBack: false, message: null })
    const refused = await listenOnSocket(path, handlers).then(
      () => 'listened',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    )
    expect(refused).toMatch(/not taking it over/)
    // the first listener still answers
    const again = await fetch('http://localhost/events', {
      unix: path,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'k', session: 'lead-1-1', kind: 'turn_started', at: '2026-11-07T12:00:00Z' }),
    })
    expect(again.status).toBe(200)
  })
})
