import {
  CI_AFTER_PUSH,
  type ProjectPageModel,
  type ProjectSetupField,
  type ProjectSetupModel,
} from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { infoOf } from '@/components/kit/info-hint'
import { Fold, Skeleton } from '@/components/kit'
import { ageWords } from '@/lib/age'
import { numberOf } from '@/lib/flow'
import { useProjectIndex, useProjectPlan } from '@/queries/projects'
import { Facts, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Alert } from 'basalt-ui/ui/alert'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Table as StaticTable, TableBody, TableCell, TableHead, TableRow } from 'basalt-ui/ui/table'
import { cn } from 'basalt-ui/core/cn'
import { planOrder } from './activity'
import { LINK, Mono, None, Table, TD, TH, WIDE_CELL } from './parts'

/** Where the factory reads the project from, and how fresh that is; and what its merge window measured, where it has one. */
export function RepoFacts({ page, now }: { page: ProjectPageModel; now: number }) {
  const { merge } = page
  return (
    <div className="grid min-w-0 gap-10">
      <Section divided title="Repo">
        <Facts
          layout="stacked"
          columns={4}
          rows={[
            { label: 'Branch', value: page.branch ?? 'Not read yet' },
            {
              label: 'project.yaml read',
              value: page.syncedAt ? ageWords(Math.max(0, now - Date.parse(page.syncedAt))) : 'Not yet',
            },
            ...(page.work ? [{ label: 'Work project', value: 'Yes' }] : []),
            ...(page.ciAfterPush ? [{ label: 'Checks', value: CI_AFTER_PUSH }] : []),
          ]}
        />
      </Section>
      {merge ? (
        <Section divided title={`Merge windows, last ${merge.days} days`} info={infoOf('merge window')}>
          <Facts
            layout="stacked"
            columns={4}
            rows={[
              { label: 'Windows merged', value: `${merge.merges} of ${merge.windows}` },
              { label: 'Window taken, median', value: `${merge.holdMedianMinutes} min` },
              { label: 'Median window wait', value: `${merge.waitMedianMinutes} min` },
              { label: '90% of waits under', value: `${Math.ceil(merge.waitP90Minutes)} min` },
            ]}
          />
        </Section>
      ) : null}
    </div>
  )
}

/** The rows' keys and what each waits for, the parser's warnings and the pruned rows: read when the fold is opened. */
function PlanKeyRows({ name }: { name: string }) {
  const plan = useProjectPlan(name)
  if (!plan.data) {
    return plan.isError ? <None>The plan did not load. Reload the page.</None> : <Skeleton height={160} />
  }
  const { rows, pruned, warnings } = plan.data
  return (
    <div className="grid min-w-0 gap-3">
      {warnings.length > 0 ? (
        <ul aria-label="Plan warnings" className="grid gap-1 text-sm text-muted-foreground">
          {warnings.map((warning) => (
            <li key={warning} className="wrap-anywhere">
              {warning}
            </li>
          ))}
        </ul>
      ) : null}
      {pruned > 0 ? (
        <p className="text-sm text-muted-foreground tabular-nums">
          {pruned} done rows left the plan file when pruned; the plan counts them.
        </p>
      ) : null}
      {rows.length === 0 ? (
        <None>This project has no plan rows.</None>
      ) : (
        <Table
          wraps
          label="Plan keys"
          head={
            <>
              <th className={cn(TH, WIDE_CELL)}>Key</th>
              <th className={TH}>Row</th>
              <th className={cn(TH, WIDE_CELL)}>After key</th>
            </>
          }
        >
          {planOrder(rows).map((row) => {
            const after = row.after.join(', ')
            return (
              <tr key={row.key}>
                <td className={cn(TD, WIDE_CELL)}>
                  <Mono>{row.key}</Mono>
                </td>
                <td className={cn(TD, 'whitespace-normal')}>
                  {row.issue ? (
                    <Link to="/issues/$id" params={{ id: String(numberOf(row.issue)) }} className={LINK}>
                      {row.title ?? row.key}
                    </Link>
                  ) : (
                    (row.title ?? row.key)
                  )}
                  <div className="pt-1 text-muted-foreground @regular:hidden">
                    <Mono>{row.key}</Mono>
                    {after ? (
                      <>
                        {' after '}
                        <Mono>{after}</Mono>
                      </>
                    ) : null}
                  </div>
                </td>
                <td className={cn(TD, WIDE_CELL)}>
                  {/* a key stays one word: Mono would let the column shrink to a letter */}
                  <span className="font-mono text-xs break-words text-muted-foreground">{after}</span>
                </td>
              </tr>
            )
          })}
        </Table>
      )}
    </div>
  )
}

/** Closed until asked for: the agents' side of the plan. Its rows mount, and so read the plan, only when it is open. */
export function PlanKeys({ name }: { name: string }) {
  const [open, setOpen] = useState(false)
  const planned = useProjectIndex().data?.projects.find((project) => project.name === name)?.plan.total ?? 0
  // a project with no plan has no keys to show
  if (planned === 0) return null
  return (
    <Fold title="Plan keys" open={open} onOpenChange={setOpen}>
      <div className="pt-3">{open ? <PlanKeyRows name={name} /> : null}</div>
    </Fold>
  )
}

/** A key of the file: its full path, the schema's description, and the value in force. */
function FieldRow({ field, parent }: { field: ProjectSetupField; parent: boolean }) {
  const empty = field.value === ''
  const value = (
    <>
      {empty ? (
        !parent ? (
          <span className="text-muted-foreground">Not set</span>
        ) : null
      ) : (
        <pre className="font-mono text-xs wrap-anywhere whitespace-pre-wrap">{field.value}</pre>
      )}
      {!empty && field.isDefault ? <span className="text-xs text-muted-foreground">The default</span> : null}
    </>
  )
  return (
    <TableRow>
      <TableHead scope="row" className="whitespace-normal @regular:w-2/5">
        <div className="grid gap-1">
          <Mono>{field.path}</Mono>
          <p className="text-sm text-muted-foreground">{field.description}</p>
          <div className="text-foreground @regular:hidden">{value}</div>
        </div>
      </TableHead>
      <TableCell className="hidden whitespace-normal @regular:table-cell">{value}</TableCell>
    </TableRow>
  )
}

/** The `project.yaml` in force as a form, each key with the meaning the schema gives it, and the file itself behind a toggle. */
export function SetupForm({ model, work }: { model: ProjectSetupModel; work: boolean }) {
  const [raw, setRaw] = useState(false)
  return (
    <Section
      divided
      title="project.yaml"
      end={
        <fieldset className="inline-flex gap-1" aria-label="View">
          <Button
            type="button"
            size="sm"
            variant={raw ? 'ghost' : 'secondary'}
            aria-pressed={!raw}
            onClick={() => setRaw(false)}
          >
            Form
          </Button>
          <Button
            type="button"
            size="sm"
            variant={raw ? 'secondary' : 'ghost'}
            aria-pressed={raw}
            onClick={() => setRaw(true)}
          >
            Raw file
          </Button>
        </fieldset>
      }
    >
      <div className="@container grid min-w-0 gap-4">
        {model.projectError ? (
          <Alert tone="bad">
            The project.yaml on the default branch does not parse; this is the last valid one. {model.projectError}
          </Alert>
        ) : null}
        {model.source === 'local' ? (
          <p className="text-sm text-muted-foreground">
            This project is read from a host-local file, not from the repo: the repo has no project.yaml of its own.
          </p>
        ) : null}
        {model.source === 'defaults' ? (
          <p className="text-sm text-muted-foreground">
            This project has no project.yaml of its own: every key is its default.
          </p>
        ) : null}
        {work ? (
          <p className="text-sm text-muted-foreground">
            A chat cannot change this repo's setup. This is a work repo, so change project.yaml in your own session.
          </p>
        ) : null}
        {raw ? (
          <ScrollArea orientation="horizontal" aria-label="project.yaml, defaults filled in">
            <pre className="p-4 font-mono text-xs">{model.yaml}</pre>
          </ScrollArea>
        ) : (
          <StaticTable aria-label="project.yaml keys" className="table-fixed">
            <TableBody>
              {model.fields.map((field) => (
                <FieldRow
                  key={field.path}
                  field={field}
                  parent={model.fields.some((other) => other.path.startsWith(`${field.path}.`))}
                />
              ))}
            </TableBody>
          </StaticTable>
        )}
      </div>
    </Section>
  )
}
