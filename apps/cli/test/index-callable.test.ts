import { describe, expect, test } from 'bun:test'
import { type CallerClass, VERB_DOCS, type VerbDoc } from '@software-factory/contract'
import { type Caller, CALLERS, ruleFor } from '@software-factory/server/policy'
import { lockArgs } from '../src/deploy-lock.ts'
import { parseAboutList, parseAboutRender, parseAboutSchema } from '../src/about.ts'
import { parseArtifactCheck } from '../src/artifact-check.ts'
import { parseAwayCheck } from '../src/away-check.ts'
import { parseDoorToken } from '../src/door.ts'
import { parseFollow } from '../src/follow.ts'
import { OPERATIONS } from '../src/generated/operations.ts'
import { parseOptions as parseLand } from '../src/land.ts'
import { parseMarkDoctor } from '../src/mark-doctor.ts'
import { argumentsOf as parsePlanPromote, shelveArgumentsOf as parsePlanShelve } from '../src/plan-later.ts'
import { argumentsOf as parsePlanNew } from '../src/plan-new.ts'
import { argumentsOf as parsePlanPut } from '../src/plan-put.ts'
import { argumentsOf as parsePlanSplit } from '../src/plan-split.ts'
import { parseQueueNextArgs } from '../src/queue-next.ts'
import { parseQueueLendArgs, parseQueuePlacesArgs } from '../src/queue-places.ts'
import { parsePlanTidyArgs } from '../src/plan-tidy.ts'
import { parseGraphArgs, parsePlanArgs, parsePlanSchemaArgs } from '../src/plan.ts'
import { parseProjectCheck, parseProjectSchema } from '../src/project.ts'
import { parseRetro } from '../src/retro.ts'
import { parseThreadDoctor } from '../src/thread-doctor.ts'
import { parseIssueSchema, parseOperation, parseOwnVerb } from '../src/run.ts'
import { slotArgs } from '../src/slot.ts'
import { words } from './words.ts'

// The raw `index` of an entry is read here, not `listedVerbs`: that drops what policy refuses, which hides the mistake.
const indexOf = (caller: string, docs: readonly VerbDoc[] = VERB_DOCS): VerbDoc[] =>
  docs.filter((doc) => doc.index?.includes(caller as CallerClass))

/** Each hand-written verb's own flag parser, given the words of the example after `factory`. */
const HAND_PARSERS: Readonly<Record<string, (words: string[]) => unknown>> = {
  'about list': (words) => parseAboutList(words.slice(2)),
  'about render': (words) => parseAboutRender(words.slice(2)),
  'about schema': (words) => parseAboutSchema(words.slice(2)),
  'artifact check': (words) => parseArtifactCheck(words.slice(2)),
  'away check': (words) => parseAwayCheck(words.slice(2)),
  'deploy-lock': (words) => lockArgs(words.slice(1), 'deploy'),
  'merge-lock': (words) => lockArgs(words.slice(1), 'merge'),
  'door token new': (words) => parseDoorToken(words.slice(2)),
  follow: (words) => parseFollow(words.slice(1)),
  'issue schema': (words) => parseIssueSchema(words.slice(2)),
  land: (words) => parseLand(words.slice(1)),
  'mark doctor': (words) => parseMarkDoctor(words.slice(2)),
  'plan check': (words) => parsePlanArgs(words.slice(2)),
  'queue lend': (words) => parseQueueLendArgs(words.slice(2)),
  'queue next': (words) => parseQueueNextArgs(words.slice(2)),
  'queue places': (words) => parseQueuePlacesArgs(words.slice(2)),
  'plan graph': (words) => parseGraphArgs(words.slice(2)),
  'plan new': (words) => parsePlanNew(words.slice(2)),
  'plan promote': (words) => parsePlanPromote(words.slice(2)),
  'plan put': (words) => parsePlanPut(words.slice(2)),
  'plan schema': (words) => parsePlanSchemaArgs(words.slice(2)),
  'plan shelve': (words) => parsePlanShelve(words.slice(2)),
  'plan split': (words) => parsePlanSplit(words.slice(2)),
  'plan tidy': (words) => parsePlanTidyArgs(words.slice(2)),
  'project check': (words) => parseProjectCheck(words.slice(2)),
  'project schema': (words) => parseProjectSchema(words.slice(2)),
  retro: (words) => parseRetro(words.slice(1)),
  'role get': parseOwnVerb,
  'role list': parseOwnVerb,
  'thread doctor': (words) => parseThreadDoctor(words.slice(2)),
  'slot run': (words) => slotArgs(words.slice(1)),
  version: parseOwnVerb,
}

const operationOf = (command: string | undefined) => OPERATIONS.find((op) => op.command.join(' ') === command)

/** Whether the policy row of a generated verb's route lets `caller` in; undefined when the command is no generated verb. */
function policyAllows(command: string | undefined, caller: Caller): boolean | undefined {
  const op = operationOf(command)
  if (!op) return undefined
  const callers = ruleFor(op.method, op.path.replace(/\{([^}]+)\}/g, ':$1'))?.callers
  return callers === 'public' || callers?.includes(caller) === true
}

function parseProblem(doc: VerbDoc): string | null {
  const given = words(doc.example).slice(1)
  const op = operationOf(doc.command)
  const parse = op ? () => parseOperation(op, given) : HAND_PARSERS[doc.command]
  if (!parse) return `${doc.command}: no flag parser in HAND_PARSERS of index-callable.test.ts`
  try {
    parse(given)
    return null
  } catch (error) {
    return `${doc.command}: example does not parse: ${error instanceof Error ? error.message : String(error)}`
  }
}

/** What is wrong with one caller's index, one sentence per problem, naming the verb. */
function problemsOf(caller: Caller, docs: readonly VerbDoc[] = VERB_DOCS): string[] {
  const listed = indexOf(caller, docs)
  if (!listed.length) {
    return [
      `${caller}: no verb in its index; add "${caller}" to \`index\` of its verbs in packages/contract/src/verb-docs-lead.ts or verb-docs-owner.ts`,
    ]
  }
  return listed.flatMap((doc) => {
    // a generated verb by its route; a hand-written one by the callers it declares, or the verb it borrows them from
    const allowed =
      policyAllows(doc.command, caller) ??
      (doc.callers ? doc.callers.includes(caller) : policyAllows(doc.callersLike, caller) === true)
    const refused = allowed ? [] : [`${doc.command}: in the index of ${caller}, which may not call it`]
    const parse = parseProblem(doc)
    return parse ? [...refused, parse] : refused
  })
}

const entry = (command: string, over: Partial<VerbDoc> = {}): VerbDoc => ({
  command,
  task: 'read',
  line: 'one line',
  example: `factory ${command}`,
  index: ['agent'],
  ...over,
})

describe('every caller index', () => {
  // `console` is the Console listener's own token and `iris` the Iris server's (`policy.ts`): neither types a command
  test.each(CALLERS.filter((caller) => caller !== 'console' && caller !== 'iris'))(
    '%s may call each verb it lists, and each example parses',
    (caller) => {
      expect(problemsOf(caller)).toEqual([])
    },
  )

  test("the agent index holds none of the owner's steering verbs", () => {
    const listed = indexOf('agent').map((doc) => doc.command)
    const never = ['issue new', 'issue cancel', 'issue seat', 'queue set', 'capacity admit']
    expect(never.filter((command) => !operationOf(command))).toEqual([])
    expect(listed.filter((command) => never.includes(command))).toEqual([])
  })
})

describe('the check itself', () => {
  test('a verb its class may not call is named', () => {
    expect(problemsOf('agent', [entry('issue new')])).toEqual([
      'issue new: in the index of agent, which may not call it',
    ])
    expect(problemsOf('agent', [entry('retro', { callersLike: 'queue order' })])).toEqual([
      'retro: in the index of agent, which may not call it',
    ])
  })

  test('an example its flag parser refuses is named, hand-written verbs too', () => {
    const docs = [
      entry('issue show', { example: 'factory issue show 12 --nonsense x' }),
      entry('land', { example: 'factory land --nonsense', callers: ['agent'] }),
    ]
    expect(problemsOf('agent', docs).map((problem) => problem.split(': ').slice(0, 2).join(': '))).toEqual([
      'issue show: example does not parse',
      'land: example does not parse',
    ])
  })

  test('a class with no entry is named with the files to write it in', () => {
    const [problem] = problemsOf('member', [])
    expect(problem).toContain('verb-docs-lead.ts or verb-docs-owner.ts')
  })
})
