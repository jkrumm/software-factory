import { createFileRoute } from '@tanstack/react-router'
import * as z from 'zod'
import { use } from 'react'
import { ReadingBack } from '@/lib/reading-back'
import { DocumentOverBox } from '@/components/talk/document-over-box'
import { ArtifactView } from '@/components/artifact-view'
import { artifactQuery, prefetchDetail } from '@/queries/detail'
import { PREFETCH_STALE_MS, queryClient } from '@/queries/client'
import { issueNumber } from '@/lib/policy'

const Search = z.object({
  revision: z.number().int().min(1).optional().catch(undefined),
  compare: z.number().int().min(1).optional().catch(undefined),
  /** words of the document to open it at, painted until he clicks (the palette's text search) */
  at: z.string().min(1).max(500).optional().catch(undefined),
})

export const Route = createFileRoute('/_reading/artifacts/$id')({
  validateSearch: Search,
  loaderDeps: ({ search }) => ({ revision: search.revision }),
  /**
   * Starts the artifact's read without waiting for it, and the Issue's behind it (the header's link back names the Issue by
   * the artifact's `issueId`, so it cannot start earlier): a hover or focus on any link to the page runs this through the
   * router's intent preload, together with the page's chunk, and the page then opens on data.
   */
  loader: ({ params, deps }) => {
    void queryClient
      .query({ ...artifactQuery(params.id, deps.revision), staleTime: PREFETCH_STALE_MS })
      .then((detail) => {
        const number = detail.artifact.issueId ? issueNumber(detail.artifact.issueId) : null
        if (number !== null) prefetchDetail('issue', String(number))
      })
      .catch(() => undefined)
  },
  component: ArtifactPage,
})

function ArtifactPage() {
  const { id } = Route.useParams()
  const { revision, compare, at } = Route.useSearch()
  const navigate = Route.useNavigate()
  const back = use(ReadingBack)
  // another revision or comparison is the same document: no history step, and where he came from stays
  return (
    <DocumentOverBox id={id} revision={revision}>
      <ArtifactView
        id={id}
        revision={revision}
        compare={compare}
        at={at}
        {...(back ? { onBack: back } : {})}
        onPick={(search) => void navigate({ search, replace: true, state: true, resetScroll: false })}
        onAtRead={() =>
          // oxlint-disable-next-line basalt/router-search -- `at` is this route's own validated param, no store field holds it; no basalt-ui gap
          void navigate({ search: { revision, compare }, replace: true, state: true, resetScroll: false })
        }
      />
    </DocumentOverBox>
  )
}
