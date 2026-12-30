import { afterAll, describe, expect, test } from 'bun:test'
import { checkRoomVerb } from '../src/check-room.ts'
import type { Io } from '../src/operation.ts'

/** What the server answers for a host: the probes of a run, red where one failed. */
const answer = (probes: { name: string; ok: boolean; said: string }[]) => ({
  host: 'vps',
  ok: probes.every((p) => p.ok),
  kit: 'a'.repeat(40),
  image: 'factory-lead:abc',
  probes,
})

let reply: { status: number; body: unknown } = { status: 200, body: {} }
const asked: string[] = []
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    asked.push(`${request.method} ${new URL(request.url).pathname}`)
    return Response.json(reply.body, { status: reply.status })
  },
})
afterAll(() => server.stop(true))

async function verb(argv: string[]) {
  let out = ''
  const io = {
    env: { FACTORY_URL: `http://127.0.0.1:${server.port}`, FACTORY_TOKEN: 'token' },
    out: (text: string) => void (out += text),
    err: () => {},
  } as unknown as Io
  return { code: await checkRoomVerb(argv, io), out }
}

describe('factory lead check-room', () => {
  test('a green host prints every probe ok and exits 0', async () => {
    reply = { status: 200, body: answer([{ name: 'tool git', ok: true, said: '' }]) }
    expect(await verb(['--host', 'vps'])).toEqual({ code: 0, out: 'ok   tool git\n' })
    expect(asked.at(-1)).toBe('POST /v1/lead-hosts/vps/check')
  })

  test('a missing tool, an unlinked rule and a reachable private address each make it exit 1 and name the probe', async () => {
    for (const [name, said] of [
      ['tool ripgrep', 'exit 127'],
      ['global files linked', 'rules is not linked'],
      ['private addresses are closed', '192.0.2.1:22 answers'],
    ] as const) {
      reply = { status: 200, body: answer([{ name, ok: false, said }]) }
      expect(await verb(['--host', 'vps'])).toEqual({ code: 1, out: `RED  ${name}: ${said}\n` })
    }
  })

  test('a refusal is its sentence, and a missing host is a usage error', async () => {
    reply = { status: 409, body: { error: 'no step host named x takes leads', code: 'refused' } }
    await expect(verb(['--host', 'x'])).rejects.toThrow('no step host named x takes leads')
    await expect(verb([])).rejects.toThrow('--host')
  })
})
