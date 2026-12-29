import { RowList } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { Link, linkOptions } from '@tanstack/react-router'
import { agoWords } from '@/lib/issue'
import type { ArtifactList } from '@software-factory/contract'
import { ArrowLeftIcon } from '@phosphor-icons/react'
import { useNow } from 'basalt-ui'
import { Button } from 'basalt-ui/ui/button'
import { useEffect } from 'react'
import { ArtifactView, letGo } from '@/components/artifact-view'
import { KIND_WORDS } from '@/lib/artifact'
import { DOCS_SHOWN, unseenWords } from '@/lib/talk'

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

/** The documents of a chat under its results, at most `DOCS_SHOWN`; nothing where it has none. */
export function DocumentRows({
  documents,
  failed,
}: {
  documents: readonly ChatDocument[] | undefined
  /** why they could not be read, with nothing held */
  failed: string | null
}) {
  const now = useNow(60_000)
  // back at the list, the next one opened begins at its latest
  useEffect(letGo, [])
  if (failed !== null) return <p className="text-sm text-muted-foreground">The documents could not be read.</p>
  if (!documents || documents.length === 0) return null
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="chat-documents" data-shot="chat-documents">
      <RowList
        size={48}
        title="Documents"
        items={documents.slice(0, DOCS_SHOWN).map((document) => rowOf(document, now))}
      />
      {documents.length > DOCS_SHOWN ? (
        <Link
          to="/documents/reading"
          className="inline-flex items-center self-start text-sm underline underline-offset-2 pointer-coarse:min-h-11"
        >
          All documents
        </Link>
      ) : null}
    </div>
  )
}

/** One document of the chat, in the reader every document has. */
export function OpenDocument({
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
          Results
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
