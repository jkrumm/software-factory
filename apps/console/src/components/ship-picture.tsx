import { Lightbox } from 'basalt-ui/ui/lightbox'
import { useState } from 'react'

/**
 * The picture of an Issue's newest ship that carries one, at its own proportions; a click opens it in full. The caller draws
 * it only where the read model says one is kept.
 */
export function ShipPicture({ issue, title }: { issue: string; title: string }) {
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const src = `/v1/issues/${issue.replace('issue_', '')}/picture`
  const alt = `Picture of ${title}`
  if (failed) return <p className="text-sm text-muted-foreground">The picture could not be read.</p>
  return (
    <>
      <a
        href={src}
        target="_blank"
        rel="noreferrer"
        onClick={(event) => {
          // a modified click keeps the browser's own way: a new tab
          if (event.metaKey || event.ctrlKey || event.shiftKey) return
          event.preventDefault()
          setOpen(true)
        }}
        className="w-fit max-w-full cursor-zoom-in rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <img
          src={src}
          alt={alt}
          onError={() => setFailed(true)}
          className="h-auto max-h-128 w-auto max-w-full rounded-md border border-border"
        />
      </a>
      <Lightbox
        items={[{ src, alt }]}
        index={0}
        onIndexChange={() => {}}
        open={open}
        onOpenChange={setOpen}
        label={title}
      />
    </>
  )
}
