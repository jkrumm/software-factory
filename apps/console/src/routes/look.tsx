import { createFileRoute, Link } from '@tanstack/react-router'
import { Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Skeleton } from '@/components/kit/skeleton'
import { EmptyState, Page, PageHeader } from '@/components/page'
import { LookCards } from '@/components/yours/look-at'
import { useAwaySince } from '@/lib/away'
import { useScreen, useScreenNote } from '@/lib/screen'
import { useLookAtQuery } from '@/queries/look-at'

export const Route = createFileRoute('/look')({ component: Look })

const count = (n: number): string => `${n} ${n === 1 ? 'thing' : 'things'} to look at`

/** Everything that is new, newest first, and below it what he looked at in the last seven days. */
function Look() {
  // the same window as the Overview's block, so what it counted is all here
  const since = useAwaySince()
  const query = useLookAtQuery({ all: 'true', ...(since ? { since } : {}) })
  const seen = useLookAtQuery({ seen: 'true' })
  const screen = useScreen(query)
  const note = useScreenNote(screen, query.error)
  const model = query.data

  return (
    <Page wide>
      <PageHeader title="Look at" {...(note ? { note } : {})} />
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
            model={model}
            label="New"
            empty={
              <EmptyState
                tier="section"
                bare
                cause="Nothing new to look at. New results and documents come here by themselves."
              />
            }
            head={(shown) => (
              <div className="flex flex-col gap-1">
                <p data-testid="look-total" className="text-display font-semibold tabular-nums">
                  {count(shown.entries.length)}
                </p>
                <p className="text-sm text-muted-foreground tabular-nums">
                  {shown.minutes > 0 ? `About ${shown.minutes} minutes of reading. ` : ''}The newest first. One you open
                  leaves this list.
                </p>
              </div>
            )}
          />
          {seen.data && seen.data.entries.length > 0 ? (
            <Section title="Seen">
              <LookCards model={seen.data} label="Seen" small />
            </Section>
          ) : null}
          {seen.isError && !seen.data ? (
            <p className="text-sm text-muted-foreground">What you saw could not be read.</p>
          ) : null}
          <p className="text-sm text-muted-foreground">
            Every other document is in{' '}
            <Link to="/library" className="underline underline-offset-4">
              Documents
            </Link>
            .
          </p>
        </div>
      )}
    </Page>
  )
}
