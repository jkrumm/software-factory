import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { PageBox } from '@/components/talk/page-box'
import { artifactQuery } from '@/queries/detail'

/** A document with the writing box at its foot: the document takes the height that is left. */
export function DocumentOverBox({
  id,
  revision,
  children,
}: {
  id: string
  revision: number | undefined
  children: ReactNode
}) {
  const title = useQuery(artifactQuery(id, revision)).data?.artifact.title
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">{children}</div>
      {title === undefined ? null : <PageBox hint="Ask about this document, or say what should change" about={title} />}
    </div>
  )
}
