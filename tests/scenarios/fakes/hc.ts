#!/usr/bin/env bun
// The fake herdr-core CLI the scenarios put on PATH as `hc`: `hc connect` speaks line-delimited JSON-RPC on stdin and
// stdout, as the runner expects, over a state file the scenario can read and change (`hc-state.ts`). Every request is
// logged to FACTORY_FAKE_LOG as `{tool: 'hc', args: [method, params as JSON]}`.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { type FakeTerminal, openCodeScreen, readState, statePathOf, withState } from './hc-state.ts'

const log = process.env.FACTORY_FAKE_LOG ?? ''
const path = statePathOf(log || '/tmp/hc-fake/calls.jsonl')

interface Request {
  id: number
  method: string
  params: Record<string, unknown>
}

class Refusal extends Error {
  constructor(
    readonly kind: string,
    message: string,
  ) {
    super(message)
  }
}

const labelsMatch = (terminal: FakeTerminal, want: unknown): boolean =>
  Object.entries((want ?? {}) as Record<string, string>).every(([k, v]) => terminal.labels[k] === v)

async function handle(request: Request): Promise<unknown> {
  const p = request.params
  const address = String(p.terminal ?? '')
  if (request.method === 'terminal.interrupt' && readState(path).terminals[address]?.keepsWorking) {
    await Bun.sleep(Number(p.timeout ?? 10) * 1000)
    return { outcome: 'still_working', key: 'esc' }
  }
  return withState(path, (state) => {
    const terminal = state.terminals[address]
    switch (request.method) {
      case 'terminal.list': {
        const all = p.all === true
        const found = Object.values(state.terminals).filter(
          (t) => (all || t.state === 'live') && labelsMatch(t, p.labels),
        )
        return { terminals: found }
      }
      case 'terminal.run': {
        if (state.failRun) {
          const failure = state.failRun
          state.failRun = null
          throw new Refusal(failure.kind, failure.message)
        }
        const made: FakeTerminal = {
          address: `t${state.next++}`,
          labels: (p.labels ?? {}) as Record<string, string>,
          state: 'live',
          status: { state: 'idle' },
          reported: true,
          turn: 0,
          exit_code: null,
          argv: (p.argv ?? []) as string[],
          cwd: String(p.cwd ?? ''),
          env: (p.env ?? {}) as Record<string, string>,
          name: String(p.name ?? ''),
          screen: '',
          sent: [],
        }
        if (state.runDialogs?.length) {
          const [screen = '', ...rest] = state.runDialogs
          Object.assign(made, { status: { state: 'blocked' }, screen, dialogs: rest })
          state.runDialogs = undefined
        }
        if (state.runEnds) {
          state.runEnds = false
          Object.assign(made, { state: 'finished', status: null, reported: false, exit_code: 1 })
        }
        state.terminals[made.address] = made
        return made
      }
      case 'terminal.get':
        if (!terminal) throw new Refusal('not_found', `no terminal ${address}`)
        return terminal
      case 'terminal.read':
        if (!terminal) throw new Refusal('not_found', `no terminal ${address}`)
        return { text: terminal.screen }
      case 'terminal.send': {
        if (terminal?.state !== 'live') throw new Refusal('not_found', `no live terminal ${address}`)
        const guard = p.if
        if (typeof guard === 'string' && terminal.status?.state !== guard) {
          throw new Refusal('status_mismatch', `the terminal is ${terminal.status?.state}, not ${guard}`)
        }
        // The core refuses a blocked program unless forced: typing would answer its dialog.
        if ((terminal.status?.state === 'blocked' || terminal.status?.state === 'error') && p.force !== true) {
          throw new Refusal('blocked', `${address} is blocked: typing would answer its dialog`)
        }
        terminal.sent.push(String(p.text ?? ''))
        if (p.force === true) (terminal.forced ??= []).push(terminal.sent.length - 1)
        if (terminal.openCodeBox) terminal.screen = openCodeScreen(String(p.text ?? ''))
        return {}
      }
      case 'terminal.keys': {
        if (terminal?.state !== 'live') throw new Refusal('not_found', `no live terminal ${address}`)
        ;(terminal.keys ??= []).push((p.keys ?? []) as string[])
        if (terminal.openCodeBox?.keysRefused) throw new Refusal('blocked', `${address} is blocked`)
        if (terminal.openCodeBox) {
          if (!terminal.openCodeBox.keysIgnored) {
            terminal.screen = openCodeScreen('')
            terminal.turn += 1
          }
          return {}
        }
        if (terminal.dialogs) {
          const next = terminal.dialogs.shift()
          if (next === undefined)
            Object.assign(terminal, { status: { state: 'working' }, screen: '', dialogs: undefined })
          else terminal.screen = next
        }
        return {}
      }
      case 'terminal.put': {
        if (terminal?.state !== 'live') throw new Refusal('not_found', `no live terminal ${address}`)
        // beside the state file, one folder per terminal: what the scenario reads back
        const folder = join(dirname(path), 'put', address)
        mkdirSync(folder, { recursive: true })
        const bytes = Buffer.from(String(p.data ?? ''), 'base64')
        const landed = join(folder, basename(String(p.name ?? 'file')))
        writeFileSync(landed, bytes)
        return { path: landed, bytes: bytes.length }
      }
      case 'terminal.interrupt': {
        if (terminal?.state !== 'live') throw new Refusal('finished', `${address} has finished`)
        ;(terminal.keys ??= []).push(['interrupt'])
        const stopped = terminal.status !== null
        if (stopped) terminal.status = { state: 'idle' }
        return { outcome: stopped ? 'stopped' : 'unknown', key: stopped ? 'esc' : 'ctrl+c' }
      }
      case 'terminal.kill':
        if (!terminal) throw new Refusal('not_found', `no terminal ${address}`)
        terminal.state = 'finished'
        terminal.exit_code = 137
        terminal.status = null
        return {}
      case 'terminal.rm':
        if (!terminal) throw new Refusal('not_found', `no terminal ${address}`)
        delete state.terminals[address]
        return {}
      case 'doc.get':
        if (!state.doc) throw new Refusal('not_found', 'no such document')
        return state.doc
      case 'doc.set': {
        const version = state.doc?.version ?? 0
        if (p.version !== version) throw new Refusal('conflict', 'the document moved')
        state.doc = { value: p.value, version: version + 1 }
        return { version: version + 1 }
      }
      default:
        throw new Refusal('unsupported', `fake hc: nothing scripted for ${request.method}`)
    }
  })
}

const reply = (line: unknown) => process.stdout.write(`${JSON.stringify(line)}\n`)

const input = await Bun.stdin.text()
for (const raw of input.split('\n')) {
  if (!raw.trim()) continue
  const request = JSON.parse(raw) as Request & { jsonrpc: string }
  if (request.method === 'hello') {
    reply({ jsonrpc: '2.0', id: request.id, result: {} })
    continue
  }
  if (log)
    appendFileSync(log, `${JSON.stringify({ tool: 'hc', args: [request.method, JSON.stringify(request.params)] })}\n`)
  if (request.method === 'terminal.run' && readState(path).hangRun) {
    while (readState(path).hangRun) await Bun.sleep(50)
    process.exit(1)
  }
  try {
    reply({ jsonrpc: '2.0', id: request.id, result: await handle(request) })
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    reply({
      jsonrpc: '2.0',
      id: request.id,
      error: { code: -32000, message: error.message, data: { kind: error.kind } },
    })
  }
}
