import { parseArgs } from 'node:util'
import { ErrorBody, QueueNextList, QueueNextReply } from '@software-factory/contract'
import { issueIdOf } from './body-schema.ts'
import { EXIT, noticeLine, usage } from './exit.ts'
import { onHisWord } from './fix.ts'
import { sayNotice } from './held.ts'
import { type Io, type Operation, runOperation } from './operation.ts'
import { type Format, render } from './output.ts'

/**
 * `factory queue next`: one verb, three calls (list, put first, undo), so it is the CLI's own and the routes are hidden
 * from the generator. Each call is an operation like a generated one: its credential, retries and errors are every verb's.
 */
const USAGE = 'factory queue next [<issue> --why <words> | --undo <issue>] [--format json|plain]'

type Own = Pick<Operation, 'method' | 'path' | 'pathParams' | 'body' | 'responses'>

/** The answers the server declares, by status (`apps/server/src/api/queue-next.ts`). */
const answers = (ok: Operation['responses'][number]): Operation['responses'] => ({
  200: ok,
  400: ErrorBody,
  401: ErrorBody,
  403: ErrorBody,
  404: ErrorBody,
  409: ErrorBody,
  422: ErrorBody,
  503: ErrorBody,
})

const operation = (verb: string, fields: Own): Operation => ({
  operationId: `queue.${verb}`,
  command: ['queue', 'next'],
  summary: 'queue next',
  queryParams: [],
  queryFlags: [],
  bodyFields: [],
  args: [],
  ...fields,
})

const PATH = '/v1/queue/next'
const LIST = operation('next-list', {
  method: 'GET',
  path: PATH,
  pathParams: [],
  body: false,
  responses: answers(QueueNextList),
})
const ADD = operation('next-add', {
  method: 'POST',
  path: PATH,
  pathParams: [],
  body: true,
  responses: answers(QueueNextReply),
})
const UNDO = operation('next-undo', {
  method: 'DELETE',
  path: `${PATH}/{issue}`,
  pathParams: ['issue'],
  body: false,
  responses: answers(QueueNextReply),
})

export function parseQueueNextArgs(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: {
      why: { type: 'string' },
      undo: { type: 'boolean' },
      format: { type: 'string' },
      sentences: { type: 'string' },
    },
    allowPositionals: true,
    strict: true,
  })
}

/** What the server answered to one operation. */
async function answer(op: Operation, args: string[], flags: Record<string, string>, io: Io): Promise<unknown> {
  let out = ''
  await runOperation(op, { args, flags, order: [], format: 'json' }, { ...io, out: (text) => (out += text) })
  return JSON.parse(out)
}

export async function queueNextVerb(argv: readonly string[], io: Io): Promise<number> {
  let parsed: ReturnType<typeof parseQueueNextArgs>
  try {
    parsed = parseQueueNextArgs(argv)
  } catch (error) {
    throw usage(`queue next: ${error instanceof Error ? error.message : String(error)}`, USAGE)
  }
  const { why, undo, sentences, format = 'plain' } = parsed.values
  const meant: Record<string, string> = sentences === undefined ? {} : { sentences }
  const [given, ...more] = parsed.positionals
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  if (more.length > 0) throw usage('queue next takes one Issue', USAGE)
  const out = (value: unknown, plain: string): number => {
    io.out(render(format satisfies Format, io.held ? io.held.into(value) : value, plain))
    return EXIT.ok
  }
  if (given === undefined) {
    if (why !== undefined || undo) throw usage('name the Issue', USAGE)
    const list = QueueNextList.parse(await answer(LIST, [], {}, io))
    const lines = list.entries.map((e) => `${e.issue}\t${e.at}\t${e.by}\t${e.why}`)
    return out(list, lines.join('\n') || 'nothing is next')
  }
  const issue = issueIdOf(given)
  if (undo && why !== undefined) throw usage('--undo takes no --why', USAGE)
  if (!undo && why === undefined) throw usage('queue next: --why says why it goes first', USAGE)
  const call = undo
    ? answer(UNDO, [issue], meant, io)
    : answer(ADD, [], { ...meant, body: JSON.stringify({ issue, why }) }, io)
  const reply = QueueNextReply.parse(
    await call.catch((error: unknown) => {
      throw onHisWord(error, ['queue', 'next', ...argv])
    }),
  )
  const word = undo
    ? reply.stored
      ? `${issue} is no longer next`
      : `${issue} was not next`
    : reply.stored
      ? `${issue} is next`
      : `${issue} was next already`
  if (reply.notice) sayNotice(io, `${noticeLine({ kind: 'correction', message: reply.notice, fix: '' })}\n`)
  return out(reply, word)
}
