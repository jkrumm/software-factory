import { describe, expect, test } from 'bun:test'
import {
  CALLER_CLASSES,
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
const UNDOCUMENTED: readonly string[] = [
  'accounts mode',
  'accounts status',
  'artifact annotate',
  'artifact annotation-reply',
  'artifact collection-edit',
  'artifact collection-list',
  'artifact collection-new',
  'artifact collection-pin',
  'artifact collection-read',
  'artifact collection-show',
  'artifact link',
  'artifact list',
  'artifact new',
  'artifact read',
  'artifact retire',
  'artifact revise',
  'artifact show',
  'artifact submit',
  'artifact verdict',
  'capacity admit',
  'capacity get',
  'capacity refresh',
  'decision answer',
  'decision list',
  'decision show',
  'decision take-default',
  'deploy-lock',
  'desk push',
  'door report',
  'door route-remove',
  'door route-set',
  'door routes',
  'door token new',
  'errand approve',
  'errand check',
  'errand done',
  'errand list',
  'errand raise',
  'errand request',
  'errand turn-back',
  'follow',
  'health get',
  'hook',
  'issue amend',
  'issue answer',
  'issue ask',
  'issue block',
  'issue cancel',
  'issue close',
  'issue defer',
  'issue list',
  'issue new',
  'issue note',
  'issue pause',
  'issue prio',
  'issue quality',
  'issue reopen',
  'issue replan',
  'issue schema',
  'issue seat',
  'issue ship',
  'issue show',
  'issue withdraw',
  'land',
  'lead get',
  'loop list',
  'loop run',
  'merge-lock',
  'plan after',
  'plan check',
  'plan context',
  'plan merge',
  'plan pass',
  'plan replan',
  'plan schema',
  'plan settle',
  'plan show',
  'plan unafter',
  'project check',
  'project list',
  'project schema',
  'project show',
  'project sync',
  'queue get',
  'queue order',
  'queue prio',
  'queue set',
  'read capacity-loop',
  'read chain',
  'read decided',
  'read done',
  'read endeavours',
  'read finders',
  'read fix-follow',
  'read flow',
  'read flow-trend',
  'read follow-ups',
  'read friction',
  'read health',
  'read host',
  'read judgments',
  'read kpis',
  'read machine',
  'read machines',
  'read needs',
  'read overview',
  'read project-digests',
  'read project-hygiene',
  'read project-index',
  'read project-page',
  'read project-setup',
  'read pulse',
  'read retro',
  'read roadmap',
  'read seats',
  'read session',
  'read sessions',
  'read since',
  'read since-visit',
  'read stale-waits',
  'read test-failures',
  'read throughput',
  'retro',
  'role get',
  'role list',
  'schema project',
  'session note',
  'signal dismiss',
  'signal file',
  'signal list',
  'signal promote',
  'slot run',
  'team decline',
  'team log',
  'team note',
  'team pause',
  'team refer',
  'team resume',
  'team take',
  'version',
]

/** The words of a command line, honouring single and double quotes. */
function words(line: string): string[] {
  return [...line.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? '')
}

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
    expect(UNDOCUMENTED.length).toBeLessThanOrEqual(140)
  })

  test('the allowlist is sorted and without duplicates', () => {
    expect([...UNDOCUMENTED]).toEqual([...new Set(UNDOCUMENTED)].sort())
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
  const docs: VerbDoc[] = [
    entry('issue show', { index: ['agent', 'owner'] }),
    entry('issue ship', { task: 'land', index: ['agent'] }),
    entry('queue order', { task: 'steer', index: ['agent', 'owner'] }),
    entry('land', { task: 'land', index: ['agent'], callers: ['owner', 'agent'] }),
    entry('merge-lock', { task: 'land', index: ['agent'] }),
    entry('issue list'),
  ]
  const callers = { 'issue show': ['owner', 'agent'], 'issue ship': ['owner', 'agent'], 'queue order': ['owner'] }

  test("an agent's index is by task and leaves out what policy refuses it", () => {
    expect(verbIndex({ caller: 'agent', docs, callers })).toEqual([
      'read:',
      '  issue show: one line',
      'land:',
      '  issue ship: one line',
      '  land: one line',
    ])
  })

  test("an owner's index is by noun and only lists what its entries name", () => {
    expect(verbIndex({ caller: 'owner', docs, callers })).toEqual([
      'issue:',
      '  issue show: one line',
      'queue:',
      '  queue order: one line',
    ])
  })

  test('a hand-written verb follows the callers of the generated verb it names', () => {
    const like: VerbDoc[] = [entry('retro', { index: ['agent', 'read'], callersLike: 'read retro' })]
    const retro = { 'read retro': ['owner', 'read'] }
    expect(verbIndex({ caller: 'agent', docs: like, callers: retro })).toEqual([])
    expect(verbIndex({ caller: 'read', docs: like, callers: retro })).toEqual(['retro:', '  retro: one line'])
  })

  test('a hand-written verb with no source of callers is listed to nobody', () => {
    const lines = verbIndex({ caller: 'agent', docs, callers })
    expect(lines).not.toContain('  merge-lock: one line')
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
