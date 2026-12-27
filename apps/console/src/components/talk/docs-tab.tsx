import type { ArtifactList } from '@software-factory/contract'
import { ArrowLeftIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { DividedItem, DividedList, QueryState } from 'basalt-ui/page'
import { Badge } from 'basalt-ui/ui/badge'
import { Button } from 'basalt-ui/ui/button'
import { useEffect } from 'react'
import { ArtifactView, letGo } from '@/components/artifact-view'
import { Ago } from '@/components/issue/ago'
import { Skeleton } from '@/components/kit/skeleton'
import { KIND_WORDS } from '@/lib/artifact'
import { DOCS_SHOWN, unseenWords } from '@/lib/talk'
import { SideScroll } from './side.tsx'

type ChatDocument = ArtifactList['artifacts'][number]

function Row({ document, now }: { document: ChatDocument; now: number }) {
  const unseen = unseenWords(document)
  return (
    <DividedItem className="flex min-w-0 flex-col gap-1">
      {/* a link to a document opens it here: the chat takes the plain click. The whole row is the finger's target */}
      <Link
        to="/artifacts/$id"
        params={{ id: document.id }}
        className="flex min-h-11 min-w-0 flex-col justify-center gap-1 rounded-ctrl px-2 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
        data-testid="chat-document"
      >
        <span className="font-medium wrap-anywhere">{document.title}</span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
          <span>{KIND_WORDS[document.kind]}</span>
          <Ago iso={document.latestRevisionAt ?? document.createdAt} now={now} />
          {document.openComments > 0 ? (
            <span>
              {document.openComments} open {document.openComments === 1 ? 'comment' : 'comments'}
            </span>
          ) : null}
          {unseen ? <Badge>{unseen}</Badge> : null}
        </span>
      </Link>
    </DividedItem>
  )
}

function DocumentList({ documents }: { documents: readonly ChatDocument[] }) {
  const now = useNow(60_000)
  // back at the list, the next one opened begins at its latest
  useEffect(letGo, [])
  return (
    <SideScroll>
      <div className="flex min-w-0 flex-col gap-2" data-testid="chat-documents" data-shot="chat-documents">
        {documents.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet.</p>
        ) : (
          <DividedList label="Documents of this chat">
            {documents.slice(0, DOCS_SHOWN).map((document) => (
              <Row key={document.id} document={document} now={now} />
            ))}
          </DividedList>
        )}
        {documents.length > DOCS_SHOWN ? (
          <Link
            to="/reading"
            className="inline-flex items-center self-start text-sm underline underline-offset-2 pointer-coarse:min-h-11"
          >
            All documents
          </Link>
        ) : null}
      </div>
    </SideScroll>
  )
}

function OpenDocument({
  id,
  revision,
  onRevision,
  onClose,
}: {
  id: string
  /** the revision the address names; none holds the one it opened with, as the reader does on its page */
  revision: number | undefined
  onRevision: (revision: number) => void
  onClose: () => void
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="chat-document-open">
      <div className="flex border-b px-3 py-1">
        <Button variant="ghost" size="sm" onClick={onClose}>
          <ArrowLeftIcon />
          Documents
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <ArtifactView
          id={id}
          revision={revision}
          onPick={(next) => {
            if (next.revision !== undefined) onRevision(next.revision)
          }}
          beside
        />
      </div>
    </div>
  )
}

/** The Documents tab of a chat: the list, or the one opened, in the reader every document has. */
export function DocsTab({
  documents,
  failed,
  onRetry,
  open,
  revision,
  onRevision,
  onClose,
}: {
  /** undefined while they are read for the first time */
  documents: readonly ChatDocument[] | undefined
  /** why they could not be read, with nothing held */
  failed: string | null
  onRetry: () => void
  /** the id of the open one, else empty */
  open: string
  revision: number | undefined
  onRevision: (revision: number) => void
  onClose: () => void
}) {
  if (open) return <OpenDocument key={open} id={open} revision={revision} onRevision={onRevision} onClose={onClose} />
  if (documents) return <DocumentList documents={documents} />
  return (
    <SideScroll>
      {failed === null ? (
        <Skeleton height={160} />
      ) : (
        <QueryState label="the documents" phase={{ tag: 'error', message: failed, retry: onRetry }} />
      )}
    </SideScroll>
  )
}
