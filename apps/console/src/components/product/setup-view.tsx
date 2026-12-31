import { Loading } from '@/components/loading'
import { useNow } from 'basalt-ui'
import { ControlHome } from 'basalt-ui/controls'
import { Segmented } from 'basalt-ui/ui/segmented'
import { type ReactNode } from 'react'
import { Ago } from '@/components/issue/ago'
import { Answer, Missing } from '@/components/page'
import { failureNote } from '@/lib/api'
import { closedIncidents, productionProblems } from '@/lib/project'
import { setupHeadline } from '@/lib/setup'
import { useProjectHygiene, useProjectPage, useProjectSetup } from '@/queries/projects'
import { SetupForm } from './setup-form'
import { SetupSide } from './setup-side'
import { Upkeep } from './upkeep'

/** How the repo stands: production and checks in a sentence, when it was checked and what closed last. */
export function SetupAnswer({ repo, name }: { repo: string; name: string }) {
  const page = useProjectPage(repo)
  const hygiene = useProjectHygiene(repo)
  const now = useNow(30_000)
  if (!page.data || !hygiene.data) {
    // the body says why and offers the retry
    return page.isError || hygiene.isError ? <Answer sentence={`${name}: not read`} kept={false} /> : <Answer loading />
  }
  const { production } = page.data
  const { checks } = hygiene.data
  const open = productionProblems(production).length
  const last = closedIncidents(production)
    .map((incident) => incident.openedAt)
    .sort()
    .at(-1)
  return (
    <Answer
      testId="setup-sentence"
      sentence={setupHeadline(name, production, checks).text}
      facts={[
        checks.lastPassAt ? (
          <span key="checked">
            Checked <Ago iso={checks.lastPassAt} now={now} />
          </span>
        ) : null,
        open === 0 ? 'No fault is open' : `${open} open in production`,
        last ? (
          <span key="last">
            the last one opened <Ago iso={last} now={now} />
          </span>
        ) : null,
      ]}
    />
  )
}

/** The repo's settings at the left, its health beside them; the reads it needs are its own. */
export function SetupBody({
  repo,
  repos,
  chat,
  onPart,
  top,
}: {
  repo: string
  /** the product's repos, for the switch between them; one or none draws no switch */
  repos?: readonly string[]
  chat: string | null
  onPart?: (repo: string) => void
  /** what stands first beside the form */
  top?: ReactNode
}) {
  const page = useProjectPage(repo)
  const setup = useProjectSetup(repo)
  const hygiene = useProjectHygiene(repo)
  const now = useNow(30_000)
  const failed = [page, setup, hygiene].find((read) => read.isError && !read.data)
  const spoken = page.data?.work ? null : chat
  return (
    <div className="@container grid min-w-0 gap-4" data-shot="setup">
      {repos && repos.length > 1 ? (
        <div className="flex min-w-0 justify-end">
          <ControlHome home="view-mode">
            <Segmented
              aria-label="Which part"
              options={repos.map((one) => ({ value: one, label: one }))}
              value={repo}
              onValueChange={onPart}
            />
          </ControlHome>
        </div>
      ) : null}
      {page.data && setup.data && hygiene.data ? (
        <SetupForm
          key={repo}
          model={setup.data}
          repo={repo}
          work={page.data.work}
          chat={spoken}
          aside={
            <div className="flex min-w-0 flex-col gap-4">
              <SetupSide page={page.data} hygiene={hygiene.data} repo={repo} chat={spoken} now={now} top={top} />
              <Upkeep repo={repo} />
            </div>
          }
        />
      ) : failed ? (
        <Missing
          says="The setup did not load"
          why={failureNote(failed.error)}
          action={{ label: 'Try again', onClick: () => void failed.refetch() }}
        />
      ) : (
        <Loading what="this tab" rows={8} />
      )}
    </div>
  )
}
