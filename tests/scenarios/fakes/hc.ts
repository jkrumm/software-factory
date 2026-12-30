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
    // What the real core refuses a terminal that is not there, or whose program ended.
    const liveOne = (): FakeTerminal => {
      if (!terminal) throw new Refusal('not_found', `no terminal ${address}`)
      if (terminal.state !== 'live') throw new Refusal('finished', `${address} has finished`)
      return terminal
    }
    switch (request.method) {
      case 'terminal.list': {
        const all = p.all === true
        const machines = state.machines ?? []
        // a machine that is not connected (or slow) is named, its terminals are left out
        const away = machines.filter((m) => m.state !== 'connected' || m.slow).map((m) => `${m.name}/`)
        const found = Object.values(state.terminals).filter(
          (t) =>
            (all || t.state === 'live') &&
            labelsMatch(t, p.labels) &&
            !away.some((prefix) => t.address.startsWith(prefix)),
        )
        return { terminals: found, machines }
      }
      case 'terminal.run': {
        if (state.failRun) {
          const failure = state.failRun
          state.failRun = null
          throw new Refusal(failure.kind, failure.message)
        }
        if (p.on && !state.machines?.some((m) => m.name === p.on)) {
          throw new Refusal('machine_unknown', `no machine ${String(p.on)}`)
        }
        const made: FakeTerminal = {
          address: `${p.on ? `${String(p.on)}/` : ''}t${state.next++}`,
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
          if (state.runLate) made.late = state.runLate
          state.runLate = undefined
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
        if (terminal.late && !terminal.dialogs && terminal.keys?.length && --terminal.late.afterGets <= 0) {
          Object.assign(terminal, {
            status: { state: 'blocked' },
            screen: terminal.late.screen,
            dialogs: [],
            late: undefined,
          })
        }
        return terminal
      case 'terminal.read':
        if (!terminal) throw new Refusal('not_found', `no terminal ${address}`)
        return { text: terminal.screen }
      case 'terminal.send': {
        const terminal = liveOne()
        // The core refuses a blocked program unless forced (typing would answer its dialog), before it reads the guard.
        if ((terminal.status?.state === 'blocked' || terminal.status?.state === 'error') && p.force !== true) {
          throw new Refusal('blocked', `${address} is blocked: typing would answer its dialog`)
        }
        const guard = p.if
        if (typeof guard === 'string' && terminal.status?.state !== guard) {
          throw new Refusal('status_mismatch', `the terminal is ${terminal.status?.state}, not ${guard}`)
        }
        terminal.sent.push(String(p.text ?? ''))
        if (p.force === true) (terminal.forced ??= []).push(terminal.sent.length - 1)
        if (terminal.openCodeBox) terminal.screen = openCodeScreen(String(p.text ?? ''))
        return {}
      }
      case 'terminal.keys': {
        const terminal = liveOne()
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
            Object.assign(terminal, {
              status: terminal.late ? null : { state: 'working' },
              screen: '',
              dialogs: undefined,
            })
          else terminal.screen = next
        }
        return {}
      }
      case 'terminal.put': {
        liveOne()
        // beside the state file, one folder per terminal: what the scenario reads back
        const folder = join(dirname(path), 'put', address)
        mkdirSync(folder, { recursive: true })
        const bytes = Buffer.from(String(p.data ?? ''), 'base64')
        const landed = join(folder, basename(String(p.name ?? 'file')))
        writeFileSync(landed, bytes)
        return { path: landed, bytes: bytes.length }
      }
      case 'terminal.interrupt': {
        const terminal = liveOne()
        ;(terminal.keys ??= []).push(['interrupt'])
        const stopped = terminal.status !== null
        if (stopped) terminal.status = { state: 'idle' }
        return { outcome: stopped ? 'stopped' : 'unknown', key: stopped ? 'esc' : 'ctrl+c' }
      }
      case 'terminal.kill':
        if (!terminal) throw new Refusal('not_found', `no terminal ${address}`)
        // Ended by a signal: the core reports no exit code.
        terminal.state = 'finished'
        terminal.exit_code = null
        terminal.status = null
        return terminal
      case 'terminal.rm':
        if (!terminal) throw new Refusal('not_found', `no terminal ${address}`)
        if (terminal.state === 'live') throw new Refusal('live', `${address} is still running`)
        delete state.terminals[address]
        return {}
      case 'machine.list':
        return { machines: state.machines ?? [] }
      case 'machine.add': {
        const made = { name: String(p.name), target: String(p.target) }
        ;(state.machines ??= []).push({ ...made, state: 'connected' })
        return made
      }
      case 'machine.connect':
        return state.machines?.find((m) => m.name === p.machine)
      case 'doc.get':
        return state.doc ?? { value: null, version: 0 }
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
