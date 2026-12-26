import { THREAD_SAY_KINDS } from '@software-factory/contract'
import { parseArgs } from 'node:util'
import { usage } from './exit.ts'
import { exampleLine } from './help.ts'
import { type Io, type Operation, runOperation } from './operation.ts'
import type { Format } from './output.ts'

/**
 * `factory thread take|say|notes|name`, what the agent behind a chat types: the chat's number is `FACTORY_THREAD`, the
 * text of a say and of the notes comes on stdin, and all print plain text that is never cut.
 */

const USAGE = {
  take: 'factory thread take [<thread>] [--format json|plain]',
  say: 'factory thread say [<thread>] --kind question|news [--to <n>] [--format json|plain], the text on stdin',
  notes: 'factory thread notes [<thread>] [--write] [--format json|plain], with --write the whole page on stdin',
  name: 'factory thread name [<thread>] "<title>" [--format json|plain]',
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
      ...(verb === 'say' ? { kind: { type: 'string' }, to: { type: 'string' } } : {}),
      ...(verb === 'notes' ? { write: { type: 'boolean' } } : {}),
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

const rhythmFlags = (values: Record<string, string | boolean | undefined>) =>
  Object.fromEntries(
    ['every', 'until', 'from', 'to', 'do', 'off'].flatMap((name) =>
      values[name] === undefined ? [] : [[name, values[name]]],
    ),
  )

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
    to?: string
    write?: boolean
    every?: string
    until?: string
    from?: string
    do?: string
    off?: boolean
  }
  if (values.help) return io.out(`usage: ${shape}\n${exampleLine(`thread ${verb}`)}\n`)
  // the title is the last argument of `name`, the chat before it where it is given
  const title = verb === 'name' ? parsed.positionals.at(-1) : undefined
  const [named, ...more] = verb === 'name' ? parsed.positionals.slice(0, -1) : parsed.positionals
  const thread = named ?? io.env.FACTORY_THREAD
  if (verb === 'name' && title === undefined) throw usage('thread name: give the title', shape)
  if (more.length > 0) throw usage(`thread ${verb}: the text is read from stdin, not from the arguments`, shape)
  if (!thread) throw usage(`thread ${verb}: no chat: FACTORY_THREAD is not set`, shape)
  const format = values.format ?? 'plain'
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  if (verb === 'rhythm' && !values.off && (values.every === undefined || values.until === undefined || !values.do))
    throw usage('thread rhythm: give --every, --until and --do, or --off', shape)
  if (verb === 'say') {
    if (values.kind === 'answer') throw usage('thread say: write the answer as your closing text', shape)
    if (!(THREAD_SAY_KINDS as readonly string[]).includes(values.kind ?? '')) {
      throw usage(`thread say: --kind is ${THREAD_SAY_KINDS.join(' or ')}`, shape)
    }
  }
  const id = verb === 'notes' && values.write ? 'thread.write-notes' : `thread.${verb}`
  const operation = operations.find((op) => op.operationId === id)
  if (!operation) throw usage(`thread ${verb}: not in this CLI`)
  await runOperation(
    operation,
    {
      args: [thread],
      flags: {
        all: true,
        ...(verb === 'say' ? { kind: values.kind, text: '-', ...(values.to ? { to: values.to } : {}) } : {}),
        ...(id === 'thread.write-notes' ? { text: '-' } : {}),
        ...(title === undefined ? {} : { title }),
        ...(verb === 'rhythm' ? rhythmFlags(values) : {}),
      },
      format: format satisfies Format,
    },
    io,
  )
}
