import type { NowHead } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { externalHref } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { Heading } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Status } from 'basalt-ui/ui/status'
import { ArrowSquareOutIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Part } from '@/components/overview/part'
import { AskAbout } from '@/components/talk/ask-about'
import type { Reading } from '@/lib/sealed'

/**
 * The largest words of the page: what came out while he was away, else what holds the factory back and what it does about
 * it. They never change under a pointer: what he is about to press stays where it is.
 */
export function Sentence({ reading, readArgs }: { reading: Reading<NowHead>; readArgs: string[] }) {
  return (
    <div data-testid="overview-sentence" className="min-w-0">
      <Part name="sentence" reading={reading} height={40} className="flex flex-col gap-1">
        {(head, { old }) => <Head head={head} old={old} at={reading.readAt} readArgs={readArgs} />}
      </Part>
    </div>
  )
}

function Head({ head, old, at, readArgs }: { head: NowHead; old: boolean; at: string | null; readArgs: string[] }) {
  // what is held keeps its reading time: a chip never gives old words a newer one
  const [held, setHeld] = useState<{ head: NowHead; at: string | null } | null>(null)
  const shown = held ?? { head, at }
  const { title, line, under } = shown.head
  return (
    <div
      className="flex flex-col gap-1"
      onPointerEnter={() => setHeld({ head, at })}
      onPointerLeave={() => setHeld(null)}
    >
      <Heading level={1} size="headline">
        <span className={cn('text-display text-balance', old && 'text-muted-foreground')}>{title}</span>
      </Heading>
      <div className="flex flex-wrap items-center gap-x-4">
        {line === null ? null : <p className="text-sm text-muted-foreground tabular-nums">{line}</p>}
        <AskAbout label={title} value={line ?? title} read="now" args={readArgs} at={shown.at} />
      </div>
      {under === null ? null : <Under under={under} />}
    </div>
  )
}

/** Under an away head: the clock that needs him, amber, with what he presses; else the limit, quiet. */
function Under({ under: { words, needsHim, action } }: { under: NonNullable<NowHead['under']> }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      {needsHim ? <Status tone="warn">{words}</Status> : <p className="text-muted-foreground">{words}</p>}
      {action === null ? null : <Action {...action} />}
    </div>
  )
}

/** An address outside the Console opens beside it, a path of its own in place. */
function Action({ words, target }: NonNullable<NonNullable<NowHead['under']>['action']>) {
  return target.startsWith('/') ? (
    <Button size="sm" nativeButton={false} render={<Link to={target as never} />}>
      {words}
    </Button>
  ) : (
    <Button size="sm" nativeButton={false} render={<a href={externalHref(target)} target="_blank" rel="noreferrer" />}>
      <ArrowSquareOutIcon aria-hidden />
      {words}
    </Button>
  )
}
