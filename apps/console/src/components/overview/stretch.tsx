import { RowList, type RowListProps } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { linkOptions } from '@tanstack/react-router'
import type { DoneModel, NowModel } from '@software-factory/contract'
import { useNow } from 'basalt-ui'
import { Section } from 'basalt-ui/page'
import { ChangeList } from '@/components/overview/change-list'
import { Part } from '@/components/overview/part'
import { failedWords, type NowReadings, upkeepWords } from '@/lib/now'
import { changeDays } from '@/lib/changes'
import { hhmm } from '@/lib/sealed'
import { useChangesReading, useDoneReading } from '@/queries/now'

const issueTarget = (id: string) => navTarget(linkOptions({ to: '/issues/$id', params: { id } }))

function Shipped({ done }: { done: DoneModel }) {
  const products = [...Map.groupBy(done.planned, (line) => line.product)]
  const upkeep = upkeepWords(done.upkeep)
  if (products.length === 0 && upkeep === null)
    return <p className="text-sm text-muted-foreground">Nothing shipped here.</p>
  return (
    <div className="flex flex-col gap-3 text-sm">
      {products.map(([product, lines]) => (
        <div key={product} className="min-w-0">
          <RowList
            size={32}
            title={product}
            items={lines.map((line) => ({
              key: line.issue,
              label: line.title,
              value: hhmm(new Date(line.at)),
              href: issueTarget(line.issue.replace('issue_', '')),
            }))}
          />
        </div>
      ))}
      {upkeep ? <p className="text-muted-foreground tabular-nums">{upkeep}</p> : null}
    </div>
  )
}

/**
 * The right column of a stretch: what shipped in it, what broke, what was changed on the machine. It stands for the
 * column of now.
 */
export function StretchColumn({ stretch }: { stretch: NonNullable<NowReadings['stretch']> }) {
  return (
    <div data-testid="overview-stretch" data-shot="overview-stretch" className="flex min-w-0 flex-col gap-8">
      <Part name="stretch" reading={stretch} height={240} className="flex flex-col gap-8">
        {(of) => <Lists of={of} />}
      </Part>
    </div>
  )
}

function Lists({ of }: { of: NonNullable<NowModel['stretch']> }) {
  const done = useDoneReading(of)
  // as many days of changes as the stretch is old, whatever window the page shows
  const changes = useChangesReading(changeDays(Date.parse(of.from), useNow(60_000)))
  return (
    <>
      <Section title="Shipped here">
        <Part name="shipped-here" reading={done} height={120}>
          {(model) => <Shipped done={model} />}
        </Part>
      </Section>
      <Section title="Broke here">
        <div className="text-sm">
          <Broke lines={of.broke} />
        </div>
        <Part name="failed-here" reading={done} height={0} stamp={false} className="text-sm text-muted-foreground">
          {({ totals }) => {
            const failed = failedWords(totals.failed)
            return failed ? <p className="tabular-nums">{failed}</p> : null
          }}
        </Part>
      </Section>
      <Section title="Changed on the machine">
        <Part name="changed-here" reading={changes} height={48}>
          {(views) => {
            const inside = views.filter(
              (change) => Date.parse(change.at) >= Date.parse(of.from) && Date.parse(change.at) < Date.parse(of.to),
            )
            return inside.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing was changed.</p>
            ) : (
              <ChangeList changes={inside} label="Changed in the stretch" />
            )
          }}
        </Part>
      </Section>
    </>
  )
}

function Broke({ lines }: { lines: NonNullable<NowModel['stretch']>['broke'] }) {
  if (lines === null) return <p className="text-muted-foreground">– not read</p>
  if (lines.length === 0) return <p className="text-muted-foreground">Nothing broke.</p>
  return (
    <RowList
      size={32}
      items={lines.map((line): RowListProps['items'][number] => {
        const row = { key: `${line.at} ${line.words}`, label: line.words, value: hhmm(new Date(line.at)) }
        return line.issue === null ? row : { ...row, href: issueTarget(String(line.issue)) }
      })}
    />
  )
}
