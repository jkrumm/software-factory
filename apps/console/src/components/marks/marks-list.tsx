import type { MarkView } from '@software-factory/contract'
import { Link, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { Section } from 'basalt-ui/page'
import { EmptyState, Lozenge } from '@/components/kit'
import { LINK, Mono } from '@/components/project/parts'
import {
  answerWords,
  componentPath,
  type Crop,
  cropsOf,
  GROUP_WORDS,
  groupMarks,
  markNumber,
  ownMarks,
  SIDE_WORDS,
  viewportWords,
} from '@/lib/marks'

const PLATE = 'grid min-h-20 place-items-center rounded-md bg-muted px-3 py-2 text-center text-sm text-muted-foreground'

/** A crop that is not there, in one line: what the chat draws. */
const BARE = 'text-sm text-muted-foreground'

/** One side of a mark: the element as it was when he marked it, or after the fix. */
export function CropFigure({ crop, plain }: { crop: Crop; plain?: boolean }) {
  const [gone, setGone] = useState(false)
  return (
    <figure className="grid min-w-0 flex-1 basis-40 content-start gap-1">
      <figcaption className="text-xs text-muted-foreground">{SIDE_WORDS[crop.side]}</figcaption>
      {crop.kind === 'image' && gone ? (
        <p className={plain ? BARE : PLATE}>This crop is gone</p>
      ) : crop.kind === 'image' ? (
        <img
          src={crop.src}
          alt={crop.alt}
          loading="lazy"
          onError={() => setGone(true)}
          className="h-auto max-h-64 max-w-full rounded-md"
        />
      ) : (
        <p className={plain ? BARE : PLATE}>
          {crop.kind === 'pending' ? 'Crop pending' : `Crop failed: ${crop.reason}`}
        </p>
      )}
    </figure>
  )
}

/**
 * One mark. Narrow, it stacks: his words, the crops, the answer. Wide, words and answer stand left of the crops.
 */
function Mark({ mark }: { mark: MarkView }) {
  const viewport = viewportWords(mark.viewport)
  const answer = answerWords(mark)
  return (
    <li
      id={mark.id}
      className="grid min-w-0 gap-3 border-b py-4 first:pt-0 last:border-b-0 @wide:grid-cols-2 @wide:grid-rows-[auto_1fr] @wide:gap-x-8"
    >
      <div className="grid min-w-0 content-start gap-1">
        <p className="max-w-prose text-md font-medium wrap-anywhere whitespace-pre-wrap">{mark.comment}</p>
        <p className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 text-muted-foreground">
          <Mono>{mark.page.pathname}</Mono>
          <Mono>{componentPath(mark)}</Mono>
          {viewport ? <Mono>{viewport}</Mono> : null}
        </p>
      </div>
      <div className="flex min-w-0 flex-wrap content-start gap-3 @wide:col-start-2 @wide:row-span-2 @wide:row-start-1">
        {cropsOf(mark).map((crop) => (
          <CropFigure key={crop.side} crop={crop} />
        ))}
      </div>
      <div className="grid min-w-0 content-start justify-items-start gap-1 @wide:col-start-1">
        {answer ? <Lozenge tone={mark.disposition === 'applied' ? 'good' : 'neutral'}>{answer}</Lozenge> : null}
        {mark.note ? <p className="max-w-prose text-sm wrap-anywhere">{mark.note}</p> : null}
        {mark.issue === null && mark.reopens === null ? null : (
          <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
            {mark.issue === null ? null : (
              <Link to="/issues/$id" params={{ id: String(mark.issue) }} className={LINK}>
                Issue #{mark.issue}
              </Link>
            )}
            {mark.reopens === null ? null : <span>Reopens #{markNumber(mark.reopens)}</span>}
          </p>
        )}
      </div>
    </li>
  )
}

/** A project's marks, in the three states the owner cares about, each newest first. */
export function MarksList({ project, marks }: { project: string; marks: readonly MarkView[] }) {
  const navigate = useNavigate()
  const groups = groupMarks(ownMarks(marks))
  if (groups.length === 0) {
    return (
      <EmptyState
        title="No marks yet"
        cause="What you mark on this project's running pages is listed here, with what became of it."
        action={{
          label: 'Back to the overview',
          onClick: () => void navigate({ to: '/projects/$name', params: { name: project } }),
        }}
      />
    )
  }
  return (
    <div className="@container grid min-w-0 gap-8" data-shot="marks">
      {groups.map(({ group, marks: held }) => (
        <Section divided key={group} title={GROUP_WORDS[group]} count={held.length}>
          <ul className="grid min-w-0">
            {held.map((mark) => (
              <Mark key={mark.id} mark={mark} />
            ))}
          </ul>
        </Section>
      ))}
    </div>
  )
}
