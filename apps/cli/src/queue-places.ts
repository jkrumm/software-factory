import { parseArgs } from 'node:util'
import { ErrorBody, QueueLendReply, QueuePlacesReply, whenWords } from '@software-factory/contract'
import { EXIT, noticeLine, usage } from './exit.ts'
import { onHisWord } from './fix.ts'
import { sayNotice } from './held.ts'
import { type Io, type Operation, runOperation } from './operation.ts'
import { type Format, render } from './output.ts'

/**
 * `factory queue places` and `factory queue lend`: the CLI's own, since `--clear` and `on|off` are two calls of one verb,
 * so the routes are hidden from the generator. Each call is an operation like a generated one.
 */
const PLACES_USAGE =
  'factory queue places <n> --project <name> --until <time> [--why <words>] | --clear --project <name> [--format json|plain]'
const LEND_USAGE = 'factory queue lend on|off [--project <name>] [--why <words>] [--format json|plain]'

const answers = (ok: Operation['responses'][number]): Operation['responses'] => ({
  200: ok,
  400: ErrorBody,
  401: ErrorBody,
  403: ErrorBody,
  404: ErrorBody,
  422: ErrorBody,
  503: ErrorBody,
})

const operation = (
  verb: 'places' | 'lend',
  id: string,
  fields: Pick<Operation, 'method' | 'path' | 'pathParams' | 'body' | 'responses'>,
): Operation => ({
  operationId: `queue.${id}`,
  command: ['queue', verb],
  summary: `queue ${verb}`,
  queryParams: [],
  queryFlags: [],
  bodyFields: [],
  args: [],
  ...fields,
})

const SET = operation('places', 'places-set', {
  method: 'PUT',
  path: '/v1/queue/places/{project}',
  pathParams: ['project'],
  body: true,
  responses: answers(QueuePlacesReply),
})
const CLEAR = operation('places', 'places-clear', {
  method: 'DELETE',
  path: '/v1/queue/places/{project}',
  pathParams: ['project'],
  body: false,
  responses: answers(QueuePlacesReply),
})
const LEND = operation('lend', 'lend', {
  method: 'PUT',
  path: '/v1/queue/lend',
  pathParams: [],
  body: true,
  responses: answers(QueueLendReply),
})

async function answer(op: Operation, args: string[], flags: Record<string, string>, io: Io): Promise<unknown> {
  let out = ''
  await runOperation(op, { args, flags, order: [], format: 'json' }, { ...io, out: (text) => (out += text) })
  return JSON.parse(out)
}

const parse = (verb: string, usageLine: string, argv: readonly string[]) => {
  try {
    return parseArgs({
      args: [...argv],
      options: {
        project: { type: 'string' },
        until: { type: 'string' },
        why: { type: 'string' },
        clear: { type: 'boolean' },
        format: { type: 'string' },
        sentences: { type: 'string' },
      },
      allowPositionals: true,
      strict: true,
    })
  } catch (error) {
    throw usage(`queue ${verb}: ${error instanceof Error ? error.message : String(error)}`, usageLine)
  }
}

export const parseQueuePlacesArgs = (argv: readonly string[]) => parse('places', PLACES_USAGE, argv)
export const parseQueueLendArgs = (argv: readonly string[]) => parse('lend', LEND_USAGE, argv)

const formatOf = (given: string): Format => {
  if (given !== 'json' && given !== 'plain') throw usage(`--format must be json or plain, got: ${given}`)
  return given
}

export async function queuePlacesVerb(argv: readonly string[], io: Io): Promise<number> {
  const { values, positionals } = parseQueuePlacesArgs(argv)
  const { project, until, why, clear, sentences, format = 'plain' } = values
  const meant: Record<string, string> = sentences === undefined ? {} : { sentences }
  const [given, ...more] = positionals
  const as = formatOf(format)
  if (more.length > 0) throw usage('queue places takes one number', PLACES_USAGE)
  if (project === undefined) throw usage('queue places: --project names the product', PLACES_USAGE)
  if (clear && (given !== undefined || until !== undefined || why !== undefined))
    throw usage('--clear takes --project alone', PLACES_USAGE)
  const places = Number(given)
  if (!clear && (given === undefined || !Number.isInteger(places) || places < 1))
    throw usage('queue places: give the number of places, 1 or more', PLACES_USAGE)
  const call = clear
    ? answer(CLEAR, [project], meant, io)
    : answer(SET, [project], { ...meant, body: JSON.stringify({ places, until: until ?? null, why: why ?? null }) }, io)
  const reply = QueuePlacesReply.parse(
    await call.catch((error: unknown) => {
      throw onHisWord(error, ['queue', 'places', ...argv])
    }),
  )
  if (reply.notice) sayNotice(io, `${noticeLine({ kind: 'correction', message: reply.notice, fix: '' })}\n`)
  const word = reply.override
    ? `${reply.project} has ${reply.override.places} places until ${whenWords(reply.override.until)}`
    : reply.stored
      ? `${reply.project} has its own places again`
      : `${reply.project} had no override`
  io.out(render(as, io.held ? io.held.into(reply) : reply, word))
  return EXIT.ok
}

export async function queueLendVerb(argv: readonly string[], io: Io): Promise<number> {
  const { values, positionals } = parseQueueLendArgs(argv)
  const { project, until, why, clear, sentences, format = 'plain' } = values
  const meant: Record<string, string> = sentences === undefined ? {} : { sentences }
  const [given, ...more] = positionals
  const as = formatOf(format)
  if (until !== undefined || clear) throw usage('queue lend takes on or off, --project and --why', LEND_USAGE)
  if (more.length > 0 || (given !== 'on' && given !== 'off')) throw usage('queue lend: on or off', LEND_USAGE)
  const body = JSON.stringify({ on: given === 'on', project: project ?? null, why: why ?? null })
  const reply = QueueLendReply.parse(await answer(LEND, [], { ...meant, body }, io))
  io.out(render(as, reply, `lending is ${reply.on ? 'on' : 'off'} for ${reply.project ?? 'every project'}`))
  return EXIT.ok
}
