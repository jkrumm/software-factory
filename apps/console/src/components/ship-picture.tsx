import { cn } from 'basalt-ui/core/cn'
import { Lightbox } from 'basalt-ui/ui/lightbox'
import { useState } from 'react'

export interface ShipPictureOf {
  /** the Issue's ref, whose newest ship that carries a picture answers */
  issue: string
  title: string
}

/** One picture at its own proportions; one that cannot be read says so. */
function Thumbnail({
  item,
  large,
  onOpen,
}: {
  item: { src: string; alt: string; caption: string }
  large: boolean
  onOpen: () => void
}) {
  const [failed, setFailed] = useState(false)
  if (failed) return <p className="text-sm text-muted-foreground">The picture could not be read.</p>
  return (
    <a
      href={item.src}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => {
        // a modified click keeps the browser's own way: a new tab
        if (event.metaKey || event.ctrlKey || event.shiftKey) return
        event.preventDefault()
        onOpen()
      }}
      className="block min-h-6 w-fit max-w-full cursor-zoom-in rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <img
        src={item.src}
        alt={item.alt}
        onError={() => setFailed(true)}
        className={cn('h-auto w-auto max-w-full rounded-md border border-border', large ? 'max-h-128' : 'max-h-32')}
      />
      {/* large, it stands on the page of that very change: its name is said already */}
      {large ? null : (
        <span className="block max-w-48 truncate pt-1 text-xs text-muted-foreground">{item.caption}</span>
      )}
    </a>
  )
}

/**
 * The pictures of shipped Issues, small and at their own proportions; a click opens one large and the viewer pages through
 * the rest. The caller lists only the Issues whose picture is kept.
 */
export function ShipPictures({ pictures, large }: { pictures: readonly ShipPictureOf[]; large?: boolean }) {
  const [shown, setShown] = useState<number | null>(null)
  if (pictures.length === 0) return null
  const items = pictures.map((one) => ({
    src: `/v1/issues/${one.issue.replace('issue_', '')}/picture`,
    alt: `Picture of ${one.title}`,
    caption: one.title,
  }))
  return (
    <>
      <ul className="flex min-w-0 flex-wrap items-start gap-2">
        {items.map((item, index) => (
          <li key={item.src} className="max-w-full">
            <Thumbnail item={item} large={large === true} onOpen={() => setShown(index)} />
          </li>
        ))}
      </ul>
      <Lightbox
        items={items}
        index={shown ?? 0}
        onIndexChange={setShown}
        open={shown !== null}
        onOpenChange={(open) => !open && setShown(null)}
        label={items[shown ?? 0]?.caption ?? 'Picture'}
      />
    </>
  )
}
