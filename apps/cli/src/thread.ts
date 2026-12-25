import { THREAD_SAY_KINDS } from '@software-factory/contract'
import { parseArgs } from 'node:util'
import { usage } from './exit.ts'
import { exampleLine } from './help.ts'
import { type Io, type Operation, runOperation } from './operation.ts'
import type { Format } from './output.ts'

/**
 * `factory thread take|say`, what the agent behind a chat types: the chat's number is `FACTORY_THREAD`, the
 * text of a say comes on stdin, and both print plain text that is never cut.
 */

const USAGE = {
  take: 'factory thread take [<thread>] [--format json|plain]',
  say: 'factory thread say [<thread>] --kind question|news [--to <n>] [--format json|plain], the text on stdin',
} as const

type ThreadVerb = keyof typeof USAGE

export const isThreadVerb = (word: string | undefined): word is ThreadVerb => word === 'take' || word === 'say'

function parseThreadVerb(verb: ThreadVerb, argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: {
      format: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      ...(verb === 'say' ? { kind: { type: 'string' }, to: { type: 'string' } } : {}),
    },
    allowPositionals: true,
    strict: true,
  })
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
  const values = parsed.values as { format?: string; help?: boolean; kind?: string; to?: string }
  if (values.help) return io.out(`usage: ${shape}\n${exampleLine(`thread ${verb}`)}\n`)
  const [named, ...more] = parsed.positionals
  const thread = named ?? io.env.FACTORY_THREAD
  if (more.length > 0) throw usage(`thread ${verb}: the text is read from stdin, not from the arguments`, shape)
  if (!thread) throw usage(`thread ${verb}: no chat: FACTORY_THREAD is not set`, shape)
  const format = values.format ?? 'plain'
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  if (verb === 'say') {
    if (values.kind === 'answer') throw usage('thread say: write the answer as your closing text', shape)
    if (!(THREAD_SAY_KINDS as readonly string[]).includes(values.kind ?? '')) {
      throw usage(`thread say: --kind is ${THREAD_SAY_KINDS.join(' or ')}`, shape)
    }
  }
  const operation = operations.find((op) => op.operationId === `thread.${verb}`)
  if (!operation) throw usage(`thread ${verb}: not in this CLI`)
  await runOperation(
    operation,
    {
      args: [thread],
      flags: {
        all: true,
        ...(verb === 'say' ? { kind: values.kind, text: '-', ...(values.to ? { to: values.to } : {}) } : {}),
      },
      format: format satisfies Format,
    },
    io,
  )
}
