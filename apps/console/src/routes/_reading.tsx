import { createFileRoute, Outlet, useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import { Page, PageHead } from '@/components/page'
import { useReadingData } from '@/components/reading/data'
import { DOCUMENTS } from '@/lib/path'
import { ReadingBack } from '@/lib/reading-back'

export const Route = createFileRoute('/_reading')({ component: Reading })

/** An open document or collection: a page of its own under Documents, with no list beside it. */
function Reading() {
  const navigate = useNavigate()
  const router = useRouter()
  const { pathname, state } = useRouterState({ select: (s) => s.location })
  const { fromLibrary } = state
  const data = useReadingData()
  const [, collection, id] = /^\/artifacts\/(collections\/)?([^/]+)/.exec(pathname) ?? []
  // the open item's name is the end of the path
  const title = collection
    ? data.entries.find((entry) => entry.collection.id === id)?.collection.title
    : data.rows.find((row) => row.artifact.id === id)?.artifact.title

  // from the Documents list, Back returns to the same row
  const back = () => {
    if (fromLibrary) router.history.back()
    else void navigate({ to: '/documents' })
  }
  return (
    <Page fill>
      <PageHead title={title ?? 'Documents'} {...(title === undefined ? {} : { parent: DOCUMENTS })} />
      <ReadingBack value={back}>
        <div className="flex min-h-0 w-full flex-1 flex-col">
          <Outlet />
        </div>
      </ReadingBack>
    </Page>
  )
}
