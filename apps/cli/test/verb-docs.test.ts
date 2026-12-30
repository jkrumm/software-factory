import { describe, expect, test } from 'bun:test'
import {
  CALLER_CLASSES,
  callersOfVerb,
  listedVerbs,
  VERB_CALLERS,
  VERB_DOCS,
  VERB_LINE_MAX,
  VERB_TASKS,
  type VerbDoc,
  verbIndex,
} from '@software-factory/contract'
import { CALLERS } from '@software-factory/server/policy'
import { OPERATIONS } from '../src/generated/operations.ts'
import { HAND_WRITTEN, parseOperation } from '../src/run.ts'
import { words } from './words.ts'

/** The command words of a hand-written verb's usage line: the words before its first flag or placeholder. */
const handWrittenCommand = (usage: string): string => {
  const words = usage.split(' ')
  const stop = words.findIndex((word) => /^[<[-]/.test(word))
  return (stop === -1 ? words : words.slice(0, stop)).join(' ')
}

const GENERATED = OPERATIONS.map((op) => op.command.join(' '))
const HAND = HAND_WRITTEN.map(([usage]) => handWrittenCommand(usage))
const ALL = [...GENERATED, ...HAND]

/**
 * Verbs with no entry yet. It only shrinks: rows cli-verb-docs-lead and cli-verb-docs-owner write the entries and delete
 * the names here, and a name that has an entry fails the test. The list holds the verbs that existed, or that master added
 * while those rows were pending; once the rows land a new verb gets its entry, never a line here, and the cap below falls.
 */
const UNDOCUMENTED: readonly string[] = []

/** What is wrong with a table against the verbs that exist; one sentence per problem, naming the verb. */
function problemsOf(input: {
  docs: readonly VerbDoc[]
  verbs: readonly string[]
  undocumented: readonly string[]
}): string[] {
  const { docs, verbs, undocumented } = input
  const problems: string[] = []
  const documented = new Set(docs.map((doc) => doc.command))
  for (const verb of verbs) {
    if (!documented.has(verb) && !undocumented.includes(verb)) problems.push(`${verb}: no entry in verb-docs`)
  }
  for (const name of undocumented) {
    if (!verbs.includes(name)) problems.push(`${name}: on UNDOCUMENTED but no such verb`)
    else if (documented.has(name)) problems.push(`${name}: has an entry, remove it from UNDOCUMENTED`)
  }
  for (const doc of docs) {
    if (!verbs.includes(doc.command)) problems.push(`${doc.command}: an entry for a verb that does not exist`)
    if (doc.line.length > VERB_LINE_MAX)
      problems.push(`${doc.command}: line is ${doc.line.length} characters, at most ${VERB_LINE_MAX}`)
    if (!(VERB_TASKS as readonly string[]).includes(doc.task))
      problems.push(`${doc.command}: task "${doc.task}" is not one of ${VERB_TASKS.join(', ')}`)
    if ((doc.callersLike !== undefined && !GENERATED.includes(doc.callersLike)) || doc.callersLike === doc.command) {
      problems.push(`${doc.command}: callersLike "${doc.callersLike}" must name another generated verb`)
    }
    const sources = (doc.callersLike === undefined ? 0 : 1) + (doc.callers === undefined ? 0 : 1)
    if (GENERATED.includes(doc.command) && sources > 0) {
      problems.push(`${doc.command}: a generated verb takes its callers from policy, not from callers or callersLike`)
    }
    if (verbs.includes(doc.command) && !GENERATED.includes(doc.command) && sources !== 1) {
      problems.push(`${doc.command}: a hand-written verb names its callers or callersLike, one of the two`)
    }
    const prefix = `factory ${doc.command}`
    if (doc.example !== prefix && !doc.example.startsWith(`${prefix} `)) {
      problems.push(`${doc.command}: example must start with "${prefix}"`)
      continue
    }
    const op = OPERATIONS.find((o) => o.command.join(' ') === doc.command)
    if (!op) continue
    try {
      parseOperation(op, words(doc.example).slice(1))
    } catch (error) {
      problems.push(`${doc.command}: example does not parse: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return problems
}

const entry = (command: string, over: Partial<VerbDoc> = {}): VerbDoc => ({
  command,
  task: 'read',
  line: 'one line',
  example: `factory ${command}`,
  ...over,
})

describe('the verb table', () => {
  test('every verb has an entry or is on the shrinking allowlist', () => {
    expect(problemsOf({ docs: VERB_DOCS, verbs: ALL, undocumented: UNDOCUMENTED })).toEqual([])
  })

  test('the allowlist only shrinks', () => {
    expect(UNDOCUMENTED.length).toBeLessThanOrEqual(0)
  })

  test('the allowlist is sorted and without duplicates', () => {
    expect([...UNDOCUMENTED]).toEqual([...new Set(UNDOCUMENTED)].sort())
  })

  test('no agent-callable verb remains undocumented', () => {
    // a hand-written verb that borrows a generated verb's callers carries that verb's name: `retro` is `read retro`
    const callersOf = (command: string) => VERB_CALLERS[command] ?? VERB_CALLERS[`read ${command}`]
    expect(UNDOCUMENTED.filter((command) => callersOf(command)?.includes('agent'))).toEqual([])
  })

  test('a verb without an entry is named', () => {
    const docs = [entry('issue show', { example: 'factory issue show 12' })]
    const problems = problemsOf({ docs, verbs: ['issue show', 'issue close'], undocumented: [] })
    expect(problems).toEqual(['issue close: no entry in verb-docs'])
  })

  test('an entry that is on the allowlist, or for no verb, is named', () => {
    const problems = problemsOf({
      docs: [entry('issue show'), entry('issue gone')],
      verbs: ['issue show'],
      undocumented: ['issue show', 'issue nope'],
    })
    expect(problems).toEqual([
      'issue show: has an entry, remove it from UNDOCUMENTED',
      'issue nope: on UNDOCUMENTED but no such verb',
      'issue gone: an entry for a verb that does not exist',
    ])
  })

  test('a hand-written verb needs one source of callers, a generated one none', () => {
    const docs = [
      entry('retro'),
      entry('land', { callers: ['agent'], callersLike: 'read retro' }),
      entry('issue show', { callers: ['agent'] }),
    ]
    const problems = problemsOf({ docs, verbs: ['issue show', 'retro', 'land'], undocumented: [] })
    expect(problems.map((p) => p.split(':')[0])).toEqual(['retro', 'land', 'issue show'])
  })

  test('a callersLike that names no generated verb is named', () => {
    const docs = [entry('retro', { callersLike: 'read nothing' })]
    expect(problemsOf({ docs, verbs: ['retro'], undocumented: [] })).toEqual([
      'retro: callersLike "read nothing" must name another generated verb',
    ])
  })

  test('a long line, an unknown task and a foreign example are named', () => {
    const docs = [
      entry('issue show', { line: 'x'.repeat(VERB_LINE_MAX + 1) }),
      entry('issue list', { task: 'ponder' as VerbDoc['task'] }),
      entry('issue close', { example: 'factory issue show 12' }),
    ]
    const problems = problemsOf({ docs, verbs: ['issue show', 'issue list', 'issue close'], undocumented: [] })
    expect(problems.map((p) => p.split(':')[0])).toEqual(['issue show', 'issue list', 'issue close'])
  })

  test("an example the verb's flag parser refuses is named", () => {
    const docs = [entry('issue show', { example: 'factory issue show 12 --nonsense x' })]
    const [problem] = problemsOf({ docs, verbs: ['issue show'], undocumented: [] })
    expect(problem).toContain('issue show: example does not parse')
  })

  test('an example with quoted words parses', () => {
    const docs = [
      entry('issue close', {
        task: 'stop',
        example: 'factory issue close 12 --outcome dropped --reason "gone on master"',
      }),
    ]
    expect(problemsOf({ docs, verbs: ['issue close'], undocumented: [] })).toEqual([])
  })
})

describe('verbIndex', () => {
  test('the agent index fits its budget and only lists allowed verbs', () => {
    const lines = verbIndex({ caller: 'agent', docs: VERB_DOCS, callers: VERB_CALLERS })
    expect(Buffer.byteLength(lines.join('\n'))).toBeLessThanOrEqual(4000)
    for (const line of lines.filter((item) => item.startsWith('  '))) {
      const doc = VERB_DOCS.find((entry) => line.startsWith(`  ${entry.example.slice('factory '.length)}  # `))
      expect(doc && callersOfVerb(doc, VERB_CALLERS).includes('agent')).toBe(true)
    }
  })

  test('the agent index shows the more flags of issue ship, land and signal file within its budget', () => {
    const lines = verbIndex({ caller: 'agent', docs: VERB_DOCS, callers: VERB_CALLERS })
    const shown = lines.filter((line) => /^ {2}(issue ship|land|signal file) /.test(line))
    expect(shown.length).toBe(3)
    expect(shown.every((line) => line.includes('[also '))).toBe(true)
    expect(Buffer.byteLength(lines.join('\n'))).toBeLessThanOrEqual(4000)
  })

  // A lead's stop, file and decide verbs that its index leaves out: under 1 % of leads use them, and `factory --help --all` lists them.
  const NOT_LISTED = [
    'artifact collection-new',
    'artifact retire',
    'artifact revise',
    'errand request',
    'issue withdraw',
    // only a lead on a lead host needs it: its brief names it there (lh-brief), so a mini lead's brief stays as it is
    'lead to-mini',
  ]

  test('every agent-callable stop, wait, decide and file verb is in the agent index, but NOT_LISTED', () => {
    const lines = verbIndex({ caller: 'agent', docs: VERB_DOCS, callers: VERB_CALLERS })
    const commands = listedVerbs({ caller: 'agent', docs: VERB_DOCS, callers: VERB_CALLERS }).map((doc) => doc.command)
    expect(lines.filter((line) => line.startsWith('  ')).length).toBe(commands.length)
    const owed = VERB_DOCS.filter(
      (doc) =>
        ['stop', 'wait', 'decide', 'file'].includes(doc.task) &&
        !NOT_LISTED.includes(doc.command) &&
        (doc.callers ?? VERB_CALLERS[doc.callersLike ?? doc.command])?.includes('agent'),
    )
    expect(owed.map((doc) => doc.command).filter((command) => !commands.includes(command))).toEqual([])
  })

  const docs: VerbDoc[] = [
    entry('issue show', { index: ['agent', 'owner'] }),
    entry('issue ship', { task: 'land', index: ['agent'] }),
    entry('queue order', { task: 'steer', index: ['agent', 'owner'] }),
    entry('land', { task: 'land', index: ['agent'], callers: ['owner', 'agent'] }),
    entry('merge-lock', { task: 'land', index: ['agent'] }),
    entry('issue list'),
  ]
  const callers = { 'issue show': ['owner', 'agent'], 'issue ship': ['owner', 'agent'], 'queue order': ['owner'] }

  const commandsOf = (input: Parameters<typeof listedVerbs>[0]) => listedVerbs(input).map((doc) => doc.command)

  test("an agent's index is by task and leaves out what policy refuses it", () => {
    expect(verbIndex({ caller: 'agent', docs, callers })).toEqual([
      'read:',
      '  issue show  # one line',
      'land:',
      '  issue ship  # one line',
      '  land  # one line',
    ])
  })

  test("an owner's index only lists what its entries name", () => {
    expect(commandsOf({ caller: 'owner', docs, callers })).toEqual(['issue show', 'queue order'])
  })

  test('a hand-written verb follows the callers of the generated verb it names', () => {
    const like: VerbDoc[] = [entry('retro', { index: ['agent', 'read'], callersLike: 'read retro' })]
    const retro = { 'read retro': ['owner', 'read'] }
    expect(commandsOf({ caller: 'agent', docs: like, callers: retro })).toEqual([])
    expect(commandsOf({ caller: 'read', docs: like, callers: retro })).toEqual(['retro'])
  })

  test('a hand-written verb with no source of callers is listed to nobody', () => {
    expect(commandsOf({ caller: 'agent', docs, callers })).not.toContain('merge-lock')
  })

  test('a class no entry names gets nothing', () => {
    expect(verbIndex({ caller: 'read', docs, callers })).toEqual([])
  })
})

describe('the caller classes', () => {
  test("the contract names the classes of the server's policy table", () => {
    expect([...CALLER_CLASSES]).toEqual([...CALLERS])
  })

  test("VERB_CALLERS is the generated operations' callers", () => {
    const fromOperations = Object.fromEntries(OPERATIONS.map((op) => [op.command.join(' '), op.callers ?? []]))
    expect(VERB_CALLERS).toEqual(fromOperations)
  })
})
