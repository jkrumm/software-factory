import { RowList } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { Link, linkOptions } from '@tanstack/react-router'
import { agoWords } from '@/lib/issue'
import type { ArtifactList } from '@software-factory/contract'
import { ArrowLeftIcon } from '@phosphor-icons/react'
import { useNow } from 'basalt-ui'
import { QueryState } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { useEffect } from 'react'
import { ArtifactView, letGo } from '@/components/artifact-view'
import { Skeleton } from '@/components/kit/skeleton'
import { KIND_WORDS } from '@/lib/artifact'
import { DOCS_SHOWN, unseenWords } from '@/lib/talk'
import { SideScroll } from './side.tsx'

type ChatDocument = ArtifactList['artifacts'][number]

const rowOf = (document: ChatDocument, now: number) => {
  const comments =
    document.openComments > 0
      ? `${document.openComments} open ${document.openComments === 1 ? 'comment' : 'comments'}`
      : null
  return {
    key: document.id,
    label: document.title,
    // a link to a document opens it here: the chat takes the plain click
    href: navTarget(linkOptions({ to: '/artifacts/$id', params: { id: document.id } })),
    detail: [KIND_WORDS[document.kind], comments, unseenWords(document)].filter(Boolean).join(' · '),
    value: agoWords(document.latestRevisionAt ?? document.createdAt, now),
  }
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
          <RowList size={48} items={documents.slice(0, DOCS_SHOWN).map((document) => rowOf(document, now))} />
        )}
        {documents.length > DOCS_SHOWN ? (
          <Link
            to="/documents/reading"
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
