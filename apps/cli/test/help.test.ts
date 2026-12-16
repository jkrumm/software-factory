import { describe, expect, test } from 'bun:test'
import { FACTS_KEYS, NewIssueBody } from '@software-factory/contract'
import { bodyJsonSchema } from '../src/body-schema.ts'
import { OPERATION_EXTENSIONS } from '../src/filing.ts'
import { OPERATIONS } from '../src/generated/operations.ts'
import { HAND_WRITTEN, run } from '../src/run.ts'

const MAX_BYTES = 2048
const MAX_GROUP_BYTES = 6144

async function cli(argv: string[], env: Record<string, string> = {}) {
  let out = ''
  let err = ''
  const code = await run(argv, {
    env,
    out: (text) => {
      out += text
    },
    err: (text) => {
      err += text
    },
    stdin: () => Promise.resolve(''),
    readFile: (path) => Bun.file(path).text(),
  })
  return { code, out, err }
}

/** The words of a usage line before its first flag or placeholder. */
const commandOf = (usage: string): string[] => {
  const words = usage.split(' ')
  const stop = words.findIndex((word) => /^[<[-]/.test(word))
  return stop === -1 ? words : words.slice(0, stop)
}

const VERBS = [...OPERATIONS.map((op) => [...op.command] as string[]), ...HAND_WRITTEN.map(([u]) => commandOf(u))]
const AGENT_VERBS = new Set(OPERATIONS.filter((op) => op.callers?.includes('agent')).map((op) => op.command.join(' ')))
const HAND_VERBS = new Set(HAND_WRITTEN.map(([usage]) => commandOf(usage).join(' ')))
const GROUPS = [...new Set(VERBS.filter((verb) => verb.length > 1).map((verb) => verb[0] ?? ''))].filter(
  (group) => group !== 'hook' && group !== 'health',
)

describe('verb help', () => {
  test('every verb answers --help in at most 2 KB with an example', async () => {
    const problems: string[] = []
    for (const verb of VERBS) {
      const { code, out } = await cli([...verb, '--help'])
      const bytes = Buffer.byteLength(out)
      if (code !== 0) problems.push(`${verb.join(' ')}: exit ${code}`)
      if (bytes > MAX_BYTES) problems.push(`${verb.join(' ')}: ${bytes} bytes`)
      if (!/^example: factory /m.test(out)) problems.push(`${verb.join(' ')}: no example line`)
    }
    expect(problems).toEqual([])
  })

  test('--help --full holds the whole text of the long verbs', async () => {
    for (const id of ['issue.new', 'issue.ask', 'errand.raise', 'artifact.submit', 'artifact.revise']) {
      const op = OPERATIONS.find((o) => o.operationId === id)
      if (!op) throw new Error(`no operation ${id}`)
      const { code, out } = await cli([...op.command, '--help', '--full'])
      expect(code).toBe(0)
      expect(out).toContain(op.summary)
      const text = OPERATION_EXTENSIONS[id]?.help
      expect(text).toBeDefined()
      expect(out).toContain(text ?? '')
    }
  })

  test('issue schema --help is short and --full is the filing contract', async () => {
    expect((await cli(['issue', 'schema', '--help'])).out).not.toContain('Example facts:')
    expect((await cli(['issue', 'schema', '--help', '--full'])).out).toContain('Example facts:')
  })

  test('--full without --help is a usage error naming the call', async () => {
    const { code, err } = await cli(['issue', 'show', '12', '--full'])
    expect(code).toBe(2)
    expect(JSON.parse(err).error.fix).toBe('factory issue show --help --full')
  })

  test('the rules the lead brief stated are in the short help', async () => {
    const defer = (await cli(['issue', 'defer', '--help'])).out
    expect(defer).toContain('24 h')
    expect(defer).toContain('30 days')
    expect((await cli(['issue', 'ship', '--help'])).out).toContain('ship-<attempt>')
  })

  test('a JSON flag prints its shape', async () => {
    const ask = (await cli(['issue', 'ask', '--help'])).out
    expect(ask).toContain('--options <json array of 2 to 4 {label, leadsTo, cost, reversible}>')
    expect(ask).toContain('--no-answer <json object {consequence, default, waitMinutes}>')
    expect(ask).toContain('--exhibit <json object {kind: before_after|pictures|diagram|table|numbers, ...}>')
  })

  test('the stated facts shape names the keys of the filing contract', () => {
    const op = OPERATIONS.find((o) => o.operationId === 'issue.new')
    if (!op) throw new Error('no issue.new')
    expect(op.bodySchema).toBe(NewIssueBody)
    const { properties } = bodyJsonSchema(op) as { properties: { facts: Record<string, unknown> } }
    expect(properties.facts['x-shape']).toBe(`{${FACTS_KEYS.map((k) => k.key).join(', ')}}`)
  })

  test('every group help fits 6 KB, lists each verb its caller may call, and names the one-verb help', async () => {
    const problems: string[] = []
    const agentGroups = GROUPS.filter((group) =>
      [...AGENT_VERBS, ...HAND_VERBS].some((command) => command.split(' ')[0] === group),
    )
    for (const group of GROUPS) {
      for (const caller of ['owner', 'agent'] as const) {
        if (caller === 'agent' && !agentGroups.includes(group)) continue
        const { code, out } = await cli([group, '--help'], caller === 'agent' ? { FACTORY_SESSION: 'x' } : {})
        const bytes = Buffer.byteLength(out)
        if (code !== 0) problems.push(`${caller} ${group}: exit ${code}`)
        if (bytes > MAX_GROUP_BYTES) problems.push(`${caller} ${group}: ${bytes} bytes`)
        if (!out.includes(`factory ${group} <verb> --help: one verb in full`))
          problems.push(`${caller} ${group}: no one-verb line`)
        const lines = out.split('\n').map((line) => line.trim())
        for (const verb of VERBS.filter((v) => v[0] === group && v.length > 1)) {
          const command = verb.join(' ')
          if (caller === 'agent' && !AGENT_VERBS.has(command) && !HAND_VERBS.has(command)) continue
          if (!lines.some((line) => line === command || line.startsWith(`${command} `)))
            problems.push(`${caller}: ${command} not listed`)
        }
      }
    }
    expect(problems).toEqual([])
  })

  test('every noun has a group help', async () => {
    for (const noun of new Set(VERBS.map((verb) => verb[0] ?? ''))) {
      const { code, out } = await cli([noun, '--help'])
      expect(code, noun).toBe(0)
      expect(out, noun).toContain(`usage: factory ${noun}`)
    }
    const slot = (await cli(['slot', '--help'])).out
    expect(slot).toContain('slot run')
    expect(slot).toContain('example: factory slot run')
  })
})
