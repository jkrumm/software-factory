import { Loading } from '@/components/loading'
import { Link, type LinkProps } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { useNow } from 'basalt-ui'
import type { ComponentProps, ReactNode } from 'react'
import { InfoHint, type InfoHintProps } from '@/components/kit/info-hint'
import { Answer } from '@/components/page'
import { open, type Reading, readWords } from '@/lib/sealed'

/** "read 14:10": when an old figure was read. */
export function ReadAt({ at, className }: { at: string; className?: string }) {
  return (
    <span className={cn('text-xs text-muted-foreground tabular-nums', className)}>{readWords(at, useNow(30_000))}</span>
  )
}

/** ", read 14:10" behind the words that name a reading, once it is old; its Part then takes `stamp={false}`. */
export function OldStamp({ reading }: { reading: Reading<unknown> }) {
  return reading.state === 'old' && reading.readAt ? (
    <>
      , <ReadAt at={reading.readAt} />
    </>
  ) : null
}

/**
 * The one place a room's reading is opened. A live value draws as it is; an old one turns grey with "read 14:10" under it; one
 * that was never read is a dash with "not read", never zero and never blank. A component of a room hands its reading here
 * (a sheet or a dialog too: it opens outside the page, so it takes the reading and holds a Part of its own)
 * and draws the value inside `children`, so no figure is on screen without its age (`test/rooms-parts.test.ts`).
 */
export function Part<T>({
  reading,
  height,
  children,
  stamp = true,
  className,
  name,
}: {
  reading: Reading<T>
  /** the loaded height in px, so nothing jumps when the value arrives */
  height: number
  /** `old`: offer nothing that needs the figure */
  children: (value: T, state: { old: boolean }) => ReactNode
  /** false: the part around it already says when it was read */
  stamp?: boolean
  className?: string
  name?: string
}) {
  if (reading.state === 'loading')
    return (
      <div aria-busy="true" className="min-w-0">
        <Loading height={height} />
      </div>
    )
  const value = open(reading)
  if (value === null)
    return (
      <p data-part={name} data-reading="failed" className={cn('text-muted-foreground', className)}>
        – <span className="text-xs">not read</span>
      </p>
    )
  const old = reading.state === 'old'
  return (
    <div
      data-part={name}
      data-reading={reading.state}
      className={cn('min-w-0', old && 'text-muted-foreground', className)}
    >
      {children(value, { old })}
      {old && stamp && reading.readAt ? <ReadAt at={reading.readAt} /> : null}
    </div>
  )
}

/** The `Answer` of a room, out of its reading: grey with its time once old, and it waits as an `Answer` does before. */
export function HeadPart<T>({
  reading,
  name = 'head',
  testId,
  children,
}: {
  reading: Reading<T>
  name?: string
  testId?: string
  children: (
    value: T,
    state: { old: boolean },
  ) => Pick<ComponentProps<typeof Answer>, 'sentence' | 'facts' | 'aside' | 'actions' | 'kept'> & {
    /** what stands under the whole head, its facts included */
    after?: ReactNode
  }
}) {
  if (reading.state === 'loading') return <Answer loading {...(testId ? { testId } : {})} />
  return (
    <Part name={name} reading={reading} height={56} stamp={false}>
      {(value, state) => {
        const { facts = [], after = null, ...said } = children(value, state)
        const read = state.old && reading.readAt ? <ReadAt at={reading.readAt} /> : null
        return (
          <>
            <Answer {...said} facts={[...facts, read]} old={state.old} {...(testId ? { testId } : {})} />
            {after}
          </>
        )
      }}
    </Part>
  )
}

/** One of the figures beside the sentence: its word, the number, and what it splits into. */
export function Figure({
  label,
  word,
  reading,
  list,
  children,
}: {
  label: string
  word: InfoHintProps['word']
  reading: Reading<string>
  /** where the list the number counted opens: a number of it is a link */
  list?: LinkProps
  children: ReactNode
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="flex items-center gap-1 text-sm text-muted-foreground">
        {label} <InfoHint word={word} />
      </p>
      <Part name={word} reading={reading} height={36} className="flex flex-col">
        {(value) =>
          list ? (
            <Link
              {...list}
              className="w-fit rounded-sm text-display font-semibold tabular-nums focus-ring hover:underline pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            >
              {value}
            </Link>
          ) : (
            <span className="text-display font-semibold tabular-nums">{value}</span>
          )
        }
      </Part>
      <div className="flex flex-col text-xs text-muted-foreground tabular-nums">{children}</div>
    </div>
  )
}
