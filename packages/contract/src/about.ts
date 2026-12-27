import * as z from 'zod'
import { isStorable } from './storable.ts'

/** The most chips a message holds. */
export const THREAD_ABOUT_MAX = 5

/** One line of a chip: nothing in it may start a line of its own in what an agent is told. */
const Line = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(isStorable, 'holds a NUL or a lone surrogate')
    .refine((text) => !/[\p{Cc}\u2028\u2029]/u.test(text), 'holds a line break or a control character')

/**
 * What a message is about: the words on the screen, the figure there, the read behind it with its arguments, when it
 * was read, and the address of the place.
 */
export const ThreadAbout = z
  .strictObject({
    label: Line(200),
    value: Line(300),
    /** the name of a `factory read` verb; an unknown one is stored and gets no command */
    read: Line(60),
    args: z.array(Line(200)).max(8),
    at: z.iso.datetime(),
    /** a path of the Console */
    address: Line(600).refine((path) => path.startsWith('/') && !path.startsWith('//'), 'is a path of the Console'),
  })
  .meta({ id: 'ThreadAbout' })
export type ThreadAbout = z.infer<typeof ThreadAbout>

/** The reads a chip may name, each with the arguments it takes. */
export const CHIP_READS: Readonly<Record<string, readonly string[]>> = {
  now: ['--window', '--from', '--to'],
  'plan-graph': ['--plan'],
  'plan-roadmap': [],
  library: ['--product'],
  // opening a result marks it looked at, so only `--seen` still lists it
  'look-at': ['--seen'],
}

/** A value that stands in a command as it is. */
const PLAIN_ARG = /^[A-Za-z0-9_.,:/@-]+$/

/** The command that reads a chip's figure now; null for a read or an argument the factory does not know. */
export function aboutCommand({ read, args }: Pick<ThreadAbout, 'read' | 'args'>): string | null {
  const flags = Object.hasOwn(CHIP_READS, read) ? CHIP_READS[read] : undefined
  if (!flags) return null
  for (let i = 0; i < args.length; i += 2) {
    const [flag = '', value = ''] = args.slice(i, i + 2)
    if (!flags.includes(flag) || !PLAIN_ARG.test(value)) return null
  }
  return ['factory read', read, ...args].join(' ')
}
