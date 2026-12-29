import type { ArtifactList, ShippedLine } from '@software-factory/contract'
import { ArrowSquareOutIcon } from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { useNow } from 'basalt-ui'
import { RowList } from 'basalt-ui/cards'
import { Heading } from 'basalt-ui/page'
import { buttonVariants, Pressable } from 'basalt-ui/ui/button'
import { Skeleton } from '@/components/kit/skeleton'
import { DocumentRows } from '@/components/talk/docs-tab'
import { agoWords } from '@/lib/issue'
import { issueNumber } from '@/lib/result'
import { timeWords } from '@/lib/sealed'
import { webAddress } from '@/lib/shipped'
import { shipPictureQuery } from '@/queries/threads'

type ChatDocument = ArtifactList['artifacts'][number]

const SMALL = 2

const liveSince = (line: ShippedLine, now: number): string | null =>
  line.tried === 'live' ? `Live since ${timeWords(line.at, now)}.` : null

/** The picture of one ship as wide as its room; a press opens the result. */
function Thumb({ line, onOpen }: { line: ShippedLine; onOpen: () => void }) {
  const picture = useQuery(shipPictureQuery(Number(issueNumber(line)), line.at))
  return (
    <Pressable size="fill" aria-label={`Open ${line.title}`} onClick={onOpen}>
      {picture.data ? (
        <img src={picture.data.src} alt={line.title} className="block h-auto w-full rounded-ctrl border" />
      ) : picture.isError ? (
        <p className="text-sm text-muted-foreground">The picture could not be read.</p>
      ) : (
        <Skeleton height={96} width="100%" />
      )}
    </Pressable>
  )
}

function Words({ line, now }: { line: ShippedLine; now: number }) {
  return (
    <p className="min-w-0 text-sm wrap-anywhere text-muted-foreground">
      {[line.line, liveSince(line, now)].filter(Boolean).join(' ')}
    </p>
  )
}

/**
 * What a chat shipped and wrote: one large picture, two small, the rest as rows, then its documents. A result opens in
 * place with his marks and points.
 */
export function ResultsTab({
  lines,
  documents,
  documentsFailed,
  onPick,
}: {
  lines: readonly ShippedLine[]
  documents: readonly ChatDocument[] | undefined
  /** why the documents could not be read, with nothing held */
  documentsFailed: string | null
  onPick: (issue: string) => void
}) {
  const now = useNow(60_000)
  const [big, ...more] = lines.filter((line) => line.picture)
  const small = more.slice(0, SMALL)
  const shown = new Set([big, ...small])
  const rest = lines.filter((line) => !shown.has(line))
  const address = big ? webAddress(big.look) : null
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="chat-results" data-shot="chat-results">
      {big ? (
        <div className="flex min-w-0 flex-col gap-1">
          <Thumb line={big} onOpen={() => onPick(issueNumber(big))} />
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <Heading level={2}>{big.title}</Heading>
            {address ? (
              <a
                href={address}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({ variant: 'secondary', size: 'sm' })}
              >
                <ArrowSquareOutIcon aria-hidden />
                Open the real page
              </a>
            ) : null}
          </div>
          <Words line={big} now={now} />
        </div>
      ) : null}
      {small.length > 0 ? (
        <div className="grid min-w-0 grid-cols-2 items-start gap-4">
          {small.map((line) => (
            <div key={line.issue} className="flex min-w-0 flex-col gap-1">
              <Thumb line={line} onOpen={() => onPick(issueNumber(line))} />
              <p className="line-clamp-2 min-w-0 text-sm font-medium">{line.title}</p>
              {line.tried === 'live' ? <p className="text-sm text-muted-foreground">{liveSince(line, now)}</p> : null}
            </div>
          ))}
        </div>
      ) : null}
      {rest.length > 0 ? (
        <RowList
          size={32}
          title={big ? 'Without a picture' : 'Shipped'}
          items={rest.map((line) => ({
            key: line.issue,
            label: line.title,
            value: agoWords(line.at, now),
            onClick: () => onPick(issueNumber(line)),
          }))}
        />
      ) : null}
      <DocumentRows documents={documents} failed={documentsFailed} />
    </div>
  )
}
