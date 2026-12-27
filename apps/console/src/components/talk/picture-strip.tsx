import { ArrowClockwiseIcon, XIcon } from '@phosphor-icons/react'
import { cn } from 'basalt-ui/core/cn'
import { Button, Pressable } from 'basalt-ui/ui/button'
import { Lightbox } from 'basalt-ui/ui/lightbox'
import { useState } from 'react'
import { pictureSrc } from '@/lib/picture'
import type { Picture } from '@/lib/talk'

const stateOfPicture = ({ sha, why }: Picture): 'failed' | 'sending' | 'ready' => {
  if (why) return 'failed'
  return sha === null ? 'sending' : 'ready'
}

/** The pictures not sent yet, small, over the box: each with its state and a cross. */
export function PictureStrip({
  pictures,
  onRemove,
  onAgain,
  onImageError,
}: {
  pictures: readonly Picture[]
  onRemove: (id: string) => void
  onAgain: (id: string) => void
  onImageError: (id: string, sha: string) => void
}) {
  if (pictures.length === 0) return null
  return (
    <ul aria-label="Pictures" className="flex flex-wrap items-start gap-3" data-testid="talk-pictures">
      {pictures.map((picture, at) => {
        const src = picture.sha === null ? picture.data : pictureSrc(picture.sha)
        const state = stateOfPicture(picture)
        const name = `picture ${at + 1}`
        return (
          <li key={picture.id} className="flex max-w-40 flex-col gap-1" data-state={state}>
            {/* not clipped: the cross keeps its whole touch area */}
            <div className="relative h-16 w-24 rounded-ctrl border border-border">
              {src ? (
                <img
                  src={src}
                  alt={name}
                  onError={() => picture.sha !== null && onImageError(picture.id, picture.sha)}
                  className={cn('size-full rounded-ctrl object-cover', state !== 'ready' && 'opacity-50')}
                />
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                shape="icon"
                className="absolute top-1 right-1"
                aria-label={`Remove ${name}`}
                onClick={() => onRemove(picture.id)}
              >
                <XIcon />
              </Button>
            </div>
            {state === 'sending' ? <p className="text-xs text-muted-foreground">Uploading…</p> : null}
            {picture.why ? <p className="text-xs text-muted-foreground">{picture.why}</p> : null}
            {picture.why && picture.data ? (
              <Button variant="secondary" size="sm" onClick={() => onAgain(picture.id)}>
                <ArrowClockwiseIcon />
                Try again
              </Button>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

/** The pictures of a message beside its words: small, and large on a click. */
export function PictureRow({ files }: { files: readonly string[] }) {
  const [shown, setShown] = useState<number | null>(null)
  if (files.length === 0) return null
  const items = files.map((sha, at) => ({ src: pictureSrc(sha), alt: `Picture ${at + 1}` }))
  return (
    <>
      <ul className="flex flex-wrap gap-2" data-testid="talk-files">
        {items.map((item, index) => (
          <li key={item.alt}>
            <Pressable
              size="none"
              className="cursor-zoom-in rounded-ctrl"
              aria-label={`Open ${item.alt}`}
              onClick={() => setShown(index)}
            >
              <img
                src={item.src}
                alt={item.alt}
                // a fixed box: a picture that loads late must not move the line he reads
                className="h-20 w-28 rounded-ctrl border border-border object-cover"
              />
            </Pressable>
          </li>
        ))}
      </ul>
      <Lightbox
        label="Pictures of the message"
        thumbnails={false}
        items={items}
        index={shown ?? 0}
        onIndexChange={setShown}
        open={shown !== null}
        onOpenChange={(open) => !open && setShown(null)}
      />
    </>
  )
}
