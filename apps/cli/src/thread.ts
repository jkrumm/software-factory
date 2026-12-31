import { THREAD_AGENT_TITLE_RULE, THREAD_SAY_KINDS, THREAD_TELLS } from '@software-factory/contract'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { usage } from './exit.ts'
import { exampleLine } from './help.ts'
import { type Io, type Operation, runOperation } from './operation.ts'
import type { Format } from './output.ts'

/**
 * `factory thread take|say|notes|name|seat|end|pass`, what the agent behind a chat types: the chat's number is `FACTORY_THREAD`, the
 * text of a say and of the notes comes on stdin, and all print plain text that is never cut.
 */

const USAGE = {
  take: 'factory thread take [<thread>] [--format json|plain]',
  say: 'factory thread say [<thread>] --kind question|news [--tell risk] [--to <n>] [--option "<answer> | <what it means>"]... [--format json|plain], the text on stdin',
  notes: 'factory thread notes [<thread>] [--write] [--format json|plain], with --write the whole page on stdin',
  name: 'factory thread name [<thread>] "<title>" | --clear [--format json|plain]',
  seat: 'factory thread seat [<thread>] <tier> <effort> | --default [--format json|plain]; the tiers: factory thread tiers',
  end: 'factory thread end [<thread>] --out "<what came out>" --waits "<what waits>" --yours "<what is his>"',
  pass: 'factory thread pass <n> --to <chat> | --new [--format json|plain] (or pass <thread> --n <n>)',
  rhythm:
    'factory thread rhythm [<thread>] --every <10m..7d> --until <YYYY-MM-DD> [--from HH:MM --to HH:MM] --do "<what>" | --off',
} as const

type ThreadVerb = keyof typeof USAGE

export const isThreadVerb = (word: string | undefined): word is ThreadVerb =>
  word !== undefined && Object.hasOwn(USAGE, word)

function parseThreadVerb(verb: ThreadVerb, argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: {
      format: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      ...(verb === 'say'
        ? {
            kind: { type: 'string' },
            tell: { type: 'string' },
            to: { type: 'string' },
            option: { type: 'string', multiple: true },
          }
        : {}),
      ...(verb === 'notes' ? { write: { type: 'boolean' } } : {}),
      ...(verb === 'name' ? { clear: { type: 'boolean' } } : {}),
      ...(verb === 'seat' ? { default: { type: 'boolean' } } : {}),
      ...(verb === 'end' ? { out: { type: 'string' }, waits: { type: 'string' }, yours: { type: 'string' } } : {}),
      ...(verb === 'pass' ? { n: { type: 'string' }, to: { type: 'string' }, new: { type: 'boolean' } } : {}),
      ...(verb === 'rhythm'
        ? {
            every: { type: 'string' },
            until: { type: 'string' },
            from: { type: 'string' },
            to: { type: 'string' },
            do: { type: 'string' },
            off: { type: 'boolean' },
          }
        : {}),
    },
    allowPositionals: true,
    strict: true,
  })
}

const rhythmFlags = (values: Record<string, string | boolean | string[] | undefined>) =>
  Object.fromEntries(
    ['every', 'until', 'from', 'to', 'do', 'off'].flatMap((name) =>
      values[name] === undefined ? [] : [[name, values[name]]],
    ),
  )

const SHOW_USAGE = 'factory thread show <file> --title <t> | artifact_<n> | issue_<n> [--format json|plain]'

/**
 * `thread show <number>` reads a chat (the generated verb); `thread show <thing>` puts the thing in the agent's own chat:
 * a picture of a file, or the card of a document or a shipped Issue.
 */
export const showsThing = (argv: readonly string[]): boolean => {
  const { positionals } = parseArgs({
    args: [...argv],
    options: {
      format: { type: 'string' },
      title: { type: 'string' },
      before: { type: 'string' },
      limit: { type: 'string' },
    },
    allowPositionals: true,
    strict: false,
  })
  const [first] = positionals
  return first !== undefined && !/^\d+$/.test(first)
}

export async function showThing(argv: readonly string[], operations: readonly Operation[], io: Io): Promise<void> {
  let parsed
  try {
    parsed = parseArgs({
      args: [...argv],
      options: { format: { type: 'string' }, title: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
      allowPositionals: true,
      strict: true,
    })
  } catch (error) {
    throw usage(`thread show: ${error instanceof Error ? error.message : String(error)}`, SHOW_USAGE)
  }
  const { values, positionals } = parsed
  if (values.help) return io.out(`usage: ${SHOW_USAGE}\n${exampleLine('thread put')}\n`)
  const [thing, ...more] = positionals
  if (thing === undefined || more.length > 0) throw usage('thread show: name one thing', SHOW_USAGE)
  const thread = io.env.FACTORY_THREAD
  if (!thread) throw usage('thread show: no chat: FACTORY_THREAD is not set', SHOW_USAGE)
  const format = values.format ?? 'plain'
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  const operation = operations.find((op) => op.operationId === 'thread.put')
  if (!operation) throw usage('thread show: not in this CLI')
  const card = /^(artifact|issue)_[0-9a-f-]+$/.test(thing)
  if (!card && !values.title) throw usage('thread show: a picture needs --title', SHOW_USAGE)
  await runOperation(
    operation,
    {
      args: [thread],
      flags: {
        all: true,
        ...(card ? { ref: thing } : { file: resolve(io.cwd?.() ?? '.', thing), title: values.title }),
      },
      format: format satisfies Format,
    },
    io,
  )
}

/** The generated operation run with what the environment and stdin say. */
export async function threadVerb(
  verb: ThreadVerb,
  argv: readonly string[],
  operations: readonly Operation[],
  io: Io,
): Promise<void> {
  const shape = USAGE[verb]
  let parsed: ReturnType<typeof parseThreadVerb>
  try {
    parsed = parseThreadVerb(verb, argv)
  } catch (error) {
    throw usage(`thread ${verb}: ${error instanceof Error ? error.message : String(error)}`, shape)
  }
  const values = parsed.values as {
    format?: string
    help?: boolean
    kind?: string
    tell?: string
    to?: string
    option?: string[]
    write?: boolean
    clear?: boolean
    every?: string
    until?: string
    from?: string
    do?: string
    off?: boolean
    out?: string
    waits?: string
    yours?: string
    new?: boolean
    n?: string
    default?: boolean
  }
  const rule = verb === 'name' ? `${THREAD_AGENT_TITLE_RULE}\n` : ''
  if (values.help) return io.out(`usage: ${shape}\n${rule}${exampleLine(`thread ${verb}`)}\n`)
  // the title is the last argument of `name`, the chat before it where it is given
  const clear = verb === 'name' && values.clear === true
  const title = verb === 'name' && !clear ? parsed.positionals.at(-1) : undefined
  // the agent's `pass <n>` names a message of its own chat; `pass <thread> --n <n>` is the form every verb has
  const short = verb === 'pass' && values.n === undefined
  // the tier and effort are the last two arguments of `seat`, the chat before them where it is given
  const choice = verb === 'seat' && !values.default ? parsed.positionals.slice(-2) : []
  const [tier, effort] = choice
  if (verb === 'seat' && !values.default && (tier === undefined || effort === undefined))
    throw usage('thread seat: give a tier and an effort, or --default', shape)
  const words = short ? parsed.positionals.slice(1) : parsed.positionals
  const [named, ...more] =
    verb === 'name'
      ? words.slice(0, clear ? undefined : -1)
      : verb === 'seat'
        ? words.slice(0, words.length - choice.length)
        : words
  const thread = named ?? io.env.FACTORY_THREAD
  if (verb === 'name' && !clear && title === undefined) throw usage('thread name: give the title', shape)
  if (more.length > 0) throw usage(`thread ${verb}: the text is read from stdin, not from the arguments`, shape)
  if (!thread) throw usage(`thread ${verb}: no chat: FACTORY_THREAD is not set`, shape)
  const format = values.format ?? 'plain'
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  if (verb === 'rhythm' && !values.off && (values.every === undefined || values.until === undefined || !values.do))
    throw usage('thread rhythm: give --every, --until and --do, or --off', shape)
  const message = verb === 'pass' ? (values.n ?? parsed.positionals[0]) : undefined
  if (verb === 'pass' && (message === undefined || (values.to === undefined) === !values.new))
    throw usage('thread pass: give the message number and one of --to and --new', shape)
  if (verb === 'end' && (!values.out || !values.waits || !values.yours))
    throw usage('thread end: give --out, --waits and --yours', shape)
  if (verb === 'say') {
    if (values.kind === 'answer') throw usage('thread say: write the answer as your closing text', shape)
    if (!(THREAD_SAY_KINDS as readonly string[]).includes(values.kind ?? '')) {
      throw usage(`thread say: --kind is ${THREAD_SAY_KINDS.join(' or ')}`, shape)
    }
    if (values.tell !== undefined && !(THREAD_TELLS as readonly string[]).includes(values.tell))
      throw usage(`thread say: --tell is ${THREAD_TELLS.join(' or ')}`, shape)
  }
  const options = (values.option ?? []).map((given) => {
    const bar = given.indexOf('|')
    const answer = given.slice(0, bar).trim()
    const means = given.slice(bar + 1).trim()
    if (bar < 0 || answer === '' || means === '')
      throw usage(`thread say: --option is "<answer> | <what it means>", got: ${given}`, shape)
    return { answer, means }
  })
  const id = verb === 'notes' && values.write ? 'thread.write-notes' : `thread.${verb}`
  const operation = operations.find((op) => op.operationId === id)
  if (!operation) throw usage(`thread ${verb}: not in this CLI`)
  await runOperation(
    operation,
    {
      args: [thread],
      flags: {
        all: true,
        ...(verb === 'say'
          ? {
              kind: values.kind,
              text: '-',
              ...(values.to ? { to: values.to } : {}),
              ...(values.tell ? { tell: values.tell } : {}),
              ...(options.length > 0 ? { options: JSON.stringify(options) } : {}),
            }
          : {}),
        ...(id === 'thread.write-notes' ? { text: '-' } : {}),
        ...(title === undefined ? {} : { title }),
        // no name of its own again: a null no flag can say
        ...(clear ? { body: '{"title":null}' } : {}),
        ...(verb === 'seat' ? (values.default ? { default: true } : { tier, effort }) : {}),
        ...(verb === 'end' ? { out: values.out, waits: values.waits, yours: values.yours } : {}),
        ...(message === undefined
          ? {}
          : {
              n: message,
              ...(values.to === undefined ? {} : { to: values.to }),
              ...(values.new ? { new: true } : {}),
            }),
        ...(verb === 'rhythm' ? rhythmFlags(values) : {}),
      },
      format: format satisfies Format,
    },
    io,
  )
}
