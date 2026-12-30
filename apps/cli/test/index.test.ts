import { describe, expect, test } from 'bun:test'
import { callersOfVerb, listedVerbs, VERB_CALLERS, VERB_DOCS } from '@software-factory/contract'
import * as z from 'zod'
import { OPERATIONS } from '../src/generated/operations.ts'
import { commandList, run } from '../src/run.ts'

/** One offline invocation: nothing here may reach a server. */
async function cli(argv: string[], env: Record<string, string> = {}) {
  let out = ''
  let err = ''
  const code = await run(argv, {
    env: { FACTORY_URL: 'http://127.0.0.1:1', ...env },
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

const LEAD = { FACTORY_SESSION: 'lead-1-1' }

/** The verbs taken out of a lead's index: under 1 % of leads use them, and `factory --help --all` still lists them. */
const LEAD_OUT_OF_INDEX = [
  'artifact collection-new',
  'artifact retire',
  'artifact revise',
  'errand request',
  'issue withdraw',
  'read flow',
  'plan new',
  'plan split',
]

/** What a chat reads and files beside its own verbs. */
const CHAT_READS = [
  'issue show',
  'issue list',
  'issue new',
  'plan show',
  'plan list',
  'read now',
  'read shipped',
  'read needs',
  'read product',
]

const commandsFor = (caller: 'agent' | 'owner' | 'orchestrator' | 'member' | 'read' | 'hermes') =>
  listedVerbs({ caller, docs: VERB_DOCS, callers: VERB_CALLERS }).map((doc) => doc.command)

/** One noun's line in a noun index, its wrapped continuation lines included. */
const nounEntry = (help: string, noun: string): string => {
  const lines = help.split('\n')
  const start = lines.findIndex((line) => line.startsWith(`  ${noun} `))
  if (start < 0) return ''
  const block = [lines[start]]
  for (const line of lines.slice(start + 1)) {
    if (!/^ {3,}\S/.test(line)) break
    block.push(line)
  }
  return block.join('\n')
}

const callsIn = (help: string): string[] => help.split('\n').filter((line) => /^ {2}\S.* {2}# /.test(line))

describe('factory --help', () => {
  test("a lead's index is its verbs by task, each an example call, in at most 4,000 bytes", async () => {
    const { code, out } = await cli(['--help'], LEAD)
    expect(code).toBe(0)
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(4000)
    const calls = callsIn(out)
    expect(calls.length).toBeGreaterThanOrEqual(25)
    expect(calls.length).toBe(commandsFor('agent').length)
    expect(out).toContain('\nstop:\n')
    expect(out).toContain('\n  issue show 5128 5101 --format plain  # ')
    expect(out).not.toContain('issue new')
  })

  test('the agent index names none of the eight verbs few leads use, in at most 3,500 bytes', async () => {
    const { out } = await cli(['--help'], LEAD)
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(3500)
    const agentCommands = commandsFor('agent')
    for (const command of LEAD_OUT_OF_INDEX) {
      expect(agentCommands).not.toContain(command)
    }
    const all = (await cli(['--help', '--all'], LEAD)).out
    for (const command of LEAD_OUT_OF_INDEX) {
      const [noun = '', verb = ''] = command.split(' ')
      expect(nounEntry(all, noun)).toMatch(new RegExp(`\\b${verb}\\b`))
      const doc = VERB_DOCS.find((entry) => entry.command === command)
      expect(doc && callersOfVerb(doc, VERB_CALLERS).includes('agent')).toBe(true)
    }
  })

  test('a session is an agent whatever FACTORY_CALLER says', async () => {
    const lead = (await cli(['--help'], LEAD)).out
    expect((await cli(['--help'], { ...LEAD, FACTORY_CALLER: 'owner' })).out).toBe(lead)
    expect((await cli(['--help'], { FACTORY_CALLER: 'agent' })).out).toBe(lead)
  })

  test('with no caller the index is the owner by noun, in at most 4,000 bytes', async () => {
    const { out } = await cli(['--help'])
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(4000)
    expect(out).toMatch(/^ {2}issue +.*cancel <id>.* new,/m)
    expect(out).not.toContain('ship <id>')
    expect(callsIn(out)).toEqual([])
  })

  test('a class with no entries, or no class at all, reads the owner index', async () => {
    const owner = (await cli(['--help'])).out
    expect((await cli(['--help'], { FACTORY_CALLER: 'nobody' })).out).toBe(owner)
  })

  test("the orchestrator's index leaves out what only the owner may call", async () => {
    const { out } = await cli(['--help'], { FACTORY_CALLER: 'orchestrator' })
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(4000)
    expect(out).toContain('verdict <id>')
    expect(out).not.toContain('annotate <id>')
  })

  test('shared verbs appear in both owner and orchestrator indexes', async () => {
    for (const caller of ['owner', 'orchestrator'] as const) {
      const { out } = await cli(['--help'], caller === 'owner' ? {} : { FACTORY_CALLER: caller })
      const commands = commandsFor(caller)
      for (const command of ['issue list', 'issue show', 'queue get', 'read chain', 'signal file']) {
        expect(commands).toContain(command)
        const [group, verb] = command.split(' ')
        const groupLines = out.match(new RegExp(`^  ${group} +[^\\n]*(?:\\n {12}[^\\n]*)*`, 'm'))?.[0] ?? ''
        expect(groupLines).toMatch(new RegExp(`\\b${verb}\\b`))
      }
    }
  })

  test("a chat's index names the reads and the filing of Issues and plans, in at most 4,000 bytes", async () => {
    const { out } = await cli(['--help'], { FACTORY_THREAD: '7', FACTORY_SESSION: 'thread-7' })
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(4000)
    for (const command of CHAT_READS) expect(out).toContain(`\n  ${command} `)
  })

  test("a member's session reads a member's index by task, in at most 4,000 bytes", async () => {
    const member = { FACTORY_CALLER: 'member', FACTORY_SESSION: 'team-x' }
    const { out } = await cli(['--help'], member)
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(4000)
    expect(callsIn(out).length).toBeGreaterThanOrEqual(25)
    expect(out).toContain('\n  team log ')
    expect(out).not.toContain('issue ship')
    expect((await cli(['issue', '--help'], member)).out).not.toContain('issue ship')
  })

  test('an index with no one-word verb has no empty row for them', async () => {
    expect((await cli(['--help'], { FACTORY_CALLER: 'machine' })).out).not.toMatch(/^ {2}also/m)
  })

  test("the read caller's index lists the read verbs it may call, in at most 4,000 bytes", async () => {
    const { out } = await cli(['--help'], { FACTORY_CALLER: 'read' })
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(4000)
    expect(nounEntry(out, 'read')).toMatch(/\boverview\b/)
    expect(nounEntry(out, 'read')).toMatch(/\bneeds\b/)
  })

  test('the hermes index lists the verbs Hermes may call, in at most 4,000 bytes', async () => {
    const { out } = await cli(['--help'], { FACTORY_CALLER: 'hermes' })
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(4000)
    expect(nounEntry(out, 'decision')).toMatch(/\banswer\b/)
    expect(nounEntry(out, 'read')).toMatch(/\boverview\b/)
    expect(commandsFor('hermes')).not.toContain('artifact verdict')
  })

  test.each(['read', 'hermes'] as const)('the %s index lists every read verb its class may call', (caller) => {
    const granted = VERB_DOCS.filter(
      (doc) => doc.task === 'read' && callersOfVerb(doc, VERB_CALLERS).includes(caller),
    ).map((doc) => doc.command)
    expect(granted.length).toBeGreaterThan(0)
    expect(commandsFor(caller)).toEqual(expect.arrayContaining(granted))
  })

  test('--all lists every verb, in a session too', async () => {
    const all = (await cli(['--help', '--all'], LEAD)).out
    expect(all).toBe((await cli(['--help', '--all'])).out)
    for (const op of OPERATIONS) expect(all).toContain(op.command[1])
    expect(all).toContain('aliases')
  })
})

describe('factory schema --index', () => {
  const Line = z.strictObject({
    command: z.string().min(1),
    summary: z.string().min(1),
    usage: z.string().startsWith('factory '),
    example: z.string(),
    task: z.string(),
    callers: z.array(z.string()),
  })

  test('one JSON line per verb', async () => {
    const { code, out } = await cli(['schema', '--index'])
    expect(code).toBe(0)
    const lines = out
      .trimEnd()
      .split('\n')
      .map((line) => Line.parse(JSON.parse(line)))
    expect(lines.length).toBe(commandList().length)
    expect(new Set(lines.map((line) => line.command)).size).toBe(lines.length)
    expect(lines.find((line) => line.command === 'issue show')).toMatchObject({
      usage: 'factory issue show <id>',
      task: 'read',
      callers: VERB_CALLERS['issue show'],
    })
  })

  test('takes nothing else', async () => {
    expect((await cli(['schema', '--index', 'x'])).code).toBe(2)
  })
})
