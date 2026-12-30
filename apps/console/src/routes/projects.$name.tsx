import { Loading } from '@/components/loading'
import { createFileRoute, Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import { useEffect } from 'react'
import { ApiError } from '@/lib/api'
import { ProjectChrome } from '@/components/project/chrome'
import { ProjectFaults } from '@/components/project/faults'
import { PageBox } from '@/components/talk/page-box'
import { Answer, Page, PageHead, Missing } from '@/components/page'
import { PRODUCTS } from '@/lib/path'
import { prefetchProject, useProjectPage } from '@/queries/projects'
import { useScreen, useScreenNote } from '@/lib/screen'

/**
 * A project's page: its name, a switcher between projects and the tabs, with the tab's screen below. The project's own
 * address is the first screen (is it healthy, what moves, what is next, what shipped); `plan`, `marks`
 * and `setup` are the tabs, each with its own address and its own reads.
 */
export const Route = createFileRoute('/projects/$name')({
  /** Starts the read of the page without waiting for it: a hover or focus on any link to it runs this (intent preload). */
  loader: ({ params }) => prefetchProject(params.name),
  component: ProjectLayout,
})

function ProjectLayout() {
  const { name } = Route.useParams()
  const page = useProjectPage(name)
  const screen = useScreen(page)
  const note = useScreenNote(screen, page.error)
  const navigate = useNavigate()
  const { pathname } = useLocation()
  // an address by the repo's path (a chip on a card of a project whose name was taken) lands on the project's own name
  const canonical = page.data?.name
  useEffect(() => {
    if (canonical && canonical !== name) {
      const rest = pathname.replace(/^\/projects\/[^/]+/, '')
      void navigate({ to: `/projects/${encodeURIComponent(canonical)}${rest}`, replace: true })
    }
  }, [canonical, name, navigate, pathname])

  if (page.error instanceof ApiError && page.error.status === 404 && !page.data) {
    return (
      <Page>
        <PageHead title={name} parent={PRODUCTS} />
        <Missing
          says="No project of that name"
          why={`The factory has not read a project called ${name}.`}
          action={{ label: 'All projects', onClick: () => void navigate({ to: '/factory', hash: 'projects' }) }}
        />
      </Page>
    )
  }
  if (!page.data) {
    return (
      <Page>
        <PageHead title={name} parent={PRODUCTS}>
          <Answer loading={screen === 'loading' && !note} sentence={name} facts={[note]} kept={false} />
        </PageHead>
        {screen === 'loading' ? <Loading what="the project" rows={12} /> : null}
      </Page>
    )
  }
  return (
    <Page>
      <ProjectChrome page={page.data} />
      <ProjectFaults project={page.data.name} />
      <Outlet />
      {pathname.endsWith('/plan') ? (
        <PageBox hint="Change the plan, or ask about a step" about={`Plan of ${page.data.name}`} of={page.data.name} />
      ) : null}
    </Page>
  )
}
