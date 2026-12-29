import { createFileRoute, Link } from '@tanstack/react-router'
import { Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Skeleton } from '@/components/kit/skeleton'
import { Answer, EmptyState, Page, PageHead } from '@/components/page'
import { viewTabs } from '@/components/views'
import { LookCards, useKept } from '@/components/yours/look-at'
import { lookAnswer } from '@/lib/answers'
import { useAwaySince } from '@/lib/away'
import { useScreen, useScreenNote } from '@/lib/screen'
import { useLookAtQuery } from '@/queries/look-at'

export const Route = createFileRoute('/results/look')({ component: Look })

/** Everything that is new, newest first, and below it what he looked at in the last seven days. */
function Look() {
  // the same window as the Overview's block, so what it counted is all here
  const since = useAwaySince()
  const query = useLookAtQuery({ all: 'true', ...(since ? { since } : {}) })
  const seen = useLookAtQuery({ seen: 'true' })
  const screen = useScreen(query)
  const note = useScreenNote(screen, query.error)
  const model = query.data
  // counted by what is on screen: the one he opened stays until he leaves
  const fresh = useKept(model)
  const old = useKept(seen.data)
  const said = model ? lookAnswer(fresh.shown) : null

  return (
    <Page>
      <PageHead title="Look at" tools={{ tabs: viewTabs('/results/look') }}>
        <Answer
          loading={!model && screen !== 'failed' && !note}
          sentence={said?.sentence ?? 'Look at'}
          facts={[note, ...(said?.facts ?? [])]}
        />
      </PageHead>
      {!model ? (
        screen === 'failed' ? (
          <Button size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        ) : (
          <div aria-busy="true" aria-label="Look at">
            <Skeleton height={320} />
          </div>
        )
      ) : (
        <div className="@container flex min-w-0 flex-col gap-8">
          <LookCards
            kept={fresh}
            label="New"
            empty={
              <EmptyState
                tier="section"
                bare
                cause="Nothing new to look at. New results and documents come here by themselves."
              />
            }
          />
          {seen.data && seen.data.entries.length > 0 ? (
            <Section title="Seen">
              <LookCards kept={old} label="Seen" small />
            </Section>
          ) : null}
          {seen.isError && !seen.data ? (
            <p className="text-sm text-muted-foreground">What you saw could not be read.</p>
          ) : null}
          <p className="text-sm text-muted-foreground">
            Every other document is in{' '}
            <Link to="/documents" className="underline underline-offset-4">
              Documents
            </Link>
            .
          </p>
        </div>
      )}
    </Page>
  )
}
