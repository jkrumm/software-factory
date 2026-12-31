import type { ThreadView } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { navTarget } from 'basalt-ui/router'
import { Pressable } from 'basalt-ui/ui/button'
import { Card, CardLink } from 'basalt-ui/ui/card'
import { Lightbox } from 'basalt-ui/ui/lightbox'
import { useState } from 'react'
import { isStrip, pictureSrc, STRIP_FIT } from '@/lib/picture'

/**
 * What the agent puts in the talk to be looked at: a document with its minutes, a shipped Issue with its picture, or a
 * picture of its own. Title and state are the record's now; a click opens the thing.
 */

type Shown = NonNullable<ThreadView['messages'][number]['shown']>

const TRIED = { live: 'Tried live', tested: 'Tested, not tried live' } as const

/** A picture in a card: never wider than the card, a portrait or a very wide one whole, and one that cannot be read says so. */
function Shot({ src, alt, opens = false }: { src: string; alt: string; opens?: boolean }) {
  const [failed, setFailed] = useState(false)
  const [shape, setShape] = useState<'upright' | 'strip' | null>(null)
  if (failed) return <p className="text-sm text-muted-foreground">The picture could not be read.</p>
  return (
    <img
      src={src}
      alt={alt}
      onError={() => setFailed(true)}
      onLoad={({ currentTarget: it }) =>
        setShape(it.naturalHeight >= it.naturalWidth ? 'upright' : isStrip(it) ? 'strip' : null)
      }
      // a box of a fixed shape, so one that loads late moves no line he reads: a landscape picture fills it from its
      // top, a square, portrait or very wide one would lose most of itself that way and is contained
      className={cn(
        'aspect-video w-full max-w-full rounded-md',
        shape === 'upright' ? 'bg-muted object-contain' : shape === 'strip' ? STRIP_FIT : 'object-cover object-top',
        opens && 'transition-opacity group-hover:opacity-80',
      )}
    />
  )
}

function Words({ title, aside, line }: { title: string; aside: string | null; line: string | null }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-baseline justify-between gap-2">
        <span className="min-w-0 text-md font-semibold tracking-tight wrap-anywhere">{title}</span>
        {aside ? <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{aside}</span> : null}
      </div>
      {line ? <p className="min-w-0 text-sm wrap-anywhere text-muted-foreground">{line}</p> : null}
    </div>
  )
}

export function ShownCard({ shown, onLook }: { shown: Shown; onLook: (() => void) | null }) {
  const issue = shown.ref.startsWith('issue_') ? shown.ref.slice('issue_'.length) : null
  const { title } = shown
  const what = issue === null ? 'document' : 'change'
  return (
    <div
      className="min-w-0"
      data-testid="talk-card"
      data-ref={shown.ref}
      data-shot={issue === null ? 'document-card' : 'shipped-card'}
    >
      <Card edge={shown.picture ? 'compact' : 'default'}>
        {title === null ? (
          <p className="text-sm text-muted-foreground">This {what} is no longer there.</p>
        ) : (
          // a change the chat's results hold opens on the Result tab, any other thing where its link leads
          (() => {
            const body = (
              <div className="flex min-w-0 flex-col gap-2 text-left">
                {shown.picture && issue !== null ? (
                  <Shot src={`/v1/issues/${issue}/picture`} alt={`Picture of ${title}`} opens={onLook !== null} />
                ) : null}
                <Words
                  title={title}
                  aside={shown.minutes === null ? null : `${shown.minutes} min`}
                  line={issue === null ? shown.line : shown.tried && TRIED[shown.tried]}
                />
              </div>
            )
            return onLook ? (
              <Pressable
                size="none"
                className="group w-full rounded-ctrl"
                aria-label={`${title}: look at it`}
                onClick={onLook}
              >
                {body}
              </Pressable>
            ) : (
              <>
                <CardLink
                  href={navTarget(
                    issue === null
                      ? linkOptions({ to: '/artifacts/$id', params: { id: shown.ref } })
                      : linkOptions({ to: '/issues/$id', params: { id: issue } }),
                  )}
                  label={`${title}: open it`}
                />
                {body}
              </>
            )
          })()
        )}
      </Card>
    </div>
  )
}

/** A picture the agent showed, with what it shows; a click opens it large. */
export function PictureCard({ sha, title }: { sha: string; title: string }) {
  const [open, setOpen] = useState(false)
  const src = pictureSrc(sha)
  return (
    <div className="min-w-0" data-testid="talk-picture" data-shot="picture-card">
      <Card edge="compact">
        <div className="flex min-w-0 flex-col gap-2">
          <Pressable
            size="none"
            className="group w-full cursor-zoom-in rounded-ctrl"
            aria-label={`Open ${title}`}
            onClick={() => setOpen(true)}
          >
            <Shot src={src} alt={title} opens />
          </Pressable>
          <Words title={title} aside={null} line={null} />
        </div>
      </Card>
      <Lightbox
        label={title}
        thumbnails={false}
        items={[{ src, alt: title }]}
        index={0}
        onIndexChange={() => {}}
        open={open}
        onOpenChange={setOpen}
      />
    </div>
  )
}
