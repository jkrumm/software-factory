import type { ProjectHygieneModel, ProjectSetupField, ProjectSetupModel } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { Fold, Lozenge, Section } from '@/components/kit'
import { Ago } from '@/components/issue/ago'
import {
  ACTION_TONES,
  ACTION_WORDS,
  COST_WORDS,
  ENABLED_WORDS,
  FINDING_TONES,
  FIX_TONES,
  FIX_WORDS,
  FINDING_WHY,
  FINDING_WORDS,
  ISSUE_STATE_WORDS,
  PASS_TONES,
  PASS_WORDS,
  PROBE_TONES,
  PROBE_WORDS,
} from '@/lib/project'
import { numberOf } from '@/lib/flow'
import { cn } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { Alert } from 'basalt-ui/ui/alert'
import { Facts } from 'basalt-ui/page'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Table as StaticTable, TableBody, TableCell, TableHead, TableRow } from 'basalt-ui/ui/table'
import { LINK, Mono, None, NUM, Table, TD, TH } from './parts'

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
export function SetupForm({ model }: { model: ProjectSetupModel }) {
  const [raw, setRaw] = useState(false)
  return (
    <Section
      title="project.yaml"
      aside={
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

/** The hygiene loop's view of the project: each probe with its last run, the newest pass and what it found. */
export function HygieneSection({ model, now }: { model: ProjectHygieneModel; now: number }) {
  const { lastPass } = model
  return (
    <Section
      title="Hygiene"
      hint="probe"
      aside={lastPass ? <Ago iso={lastPass.at} now={now} /> : 'Never swept'}
      className="min-w-0"
    >
      <div className="grid min-w-0 gap-4">
        {lastPass ? (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <Lozenge tone={PASS_TONES[lastPass.judgment.outcome]}>{PASS_WORDS[lastPass.judgment.outcome]}</Lozenge>
            <span>
              Commit <Mono>{lastPass.ref.slice(0, 8) || 'none'}</Mono>
            </span>
            <span className="tabular-nums">
              {model.documents.stale} stale and {model.documents.slop} recently edited documents read
            </span>
            {lastPass.judgment.reason ? <span className="wrap-anywhere">{lastPass.judgment.reason}</span> : null}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            No pass has swept this project yet. The probes below run in its first pass.
          </p>
        )}
        <Table
          label="Probes"
          head={
            <>
              <th className={TH}>Probe</th>
              <th className={TH}>Default</th>
              <th className={TH}>Runs</th>
              <th className={TH}>Last run</th>
              <th className={TH}>Detail</th>
              <th className={cn(TH, NUM)}>Findings</th>
            </>
          }
        >
          {model.probes.map((probe) => (
            <tr key={`${probe.declared ? 'declared' : 'built-in'}:${probe.name}`}>
              <td className={cn(TD, 'min-w-56')}>
                <div className="grid gap-1">
                  <span className="flex flex-wrap items-baseline gap-2">
                    <Mono>{probe.name}</Mono>
                    {probe.declared ? <span className="text-xs text-muted-foreground">the project's own</span> : null}
                  </span>
                  <p className="text-xs text-muted-foreground">{probe.catalogue.summary}</p>
                </div>
              </td>
              <td className={TD} title={probe.catalogue.detect ?? undefined}>
                <div className="grid gap-1">
                  <span>{ENABLED_WORDS[probe.catalogue.enabled]}</span>
                  {probe.catalogue.detect ? (
                    <p className="text-xs text-muted-foreground">{probe.catalogue.detect}</p>
                  ) : null}
                </div>
              </td>
              <td className={TD}>
                <div className="grid gap-1">
                  <span className="capitalize">{probe.catalogue.cadence}</span>
                  <p className="text-xs text-muted-foreground">{COST_WORDS[probe.catalogue.cost]}</p>
                </div>
              </td>
              <td className={TD}>
                <div className="grid justify-items-start gap-1">
                  <Lozenge tone={PROBE_TONES[probe.status]}>{PROBE_WORDS[probe.status]}</Lozenge>
                  {probe.ranAt ? (
                    <p className="text-xs text-muted-foreground">
                      <Ago iso={probe.ranAt} now={now} />
                    </p>
                  ) : null}
                </div>
              </td>
              <td className={cn(TD, 'text-muted-foreground wrap-anywhere')}>{probe.detail}</td>
              <td className={cn(TD, NUM)}>{probe.findings}</td>
            </tr>
          ))}
        </Table>
        <Fold title="How to switch a probe off" count={model.probes.filter((p) => !p.declared).length}>
          <div className="pt-3">
            <Facts
              rows={model.probes
                .filter((probe) => !probe.declared)
                .map((probe) => ({ label: probe.name, value: probe.catalogue.silence }))}
            />
          </div>
        </Fold>
        {/* oxlint-disable-next-line basalt/primitive-bypass -- The findings table is a subsection of Hygiene with a compact count heading; upstream:5764. */}
        <h3 className="text-sm font-medium text-muted-foreground">
          Findings of the newest pass <span className="tabular-nums">{model.findings.length}</span>
        </h3>
        {model.findings.length === 0 ? (
          <None>{lastPass ? 'The newest pass found nothing.' : 'Nothing found yet.'}</None>
        ) : (
          <Table
            label="Findings"
            head={
              <>
                <th className={TH}>Finding</th>
                <th className={TH}>Probe</th>
                <th className={TH}>Issue</th>
                <th className={TH}>How it ended</th>
              </>
            }
          >
            {model.findings.map((finding) => (
              <tr key={finding.key}>
                <td className={cn(TD, 'wrap-anywhere')}>
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span>{finding.title}</span>
                    {finding.count > 1 ? (
                      <span className="text-xs text-muted-foreground tabular-nums">{finding.count} items</span>
                    ) : null}
                  </div>
                  <div>
                    <Mono className="text-muted-foreground">{finding.key}</Mono>
                  </div>
                </td>
                <td className={TD}>
                  <Mono>{finding.probe}</Mono>
                </td>
                <td className={TD}>
                  {finding.issue ? (
                    <Link to="/issues/$id" params={{ id: String(numberOf(finding.issue)) }} className={LINK}>
                      {finding.issueState ? ISSUE_STATE_WORDS[finding.issueState] : 'Issue'} · #
                      {numberOf(finding.issue)}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">None</span>
                  )}
                </td>
                <td className={TD} title={FINDING_WHY[finding.status]}>
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <Lozenge tone={FINDING_TONES[finding.status]}>{FINDING_WORDS[finding.status]}</Lozenge>
                    {finding.reason ? <span className="text-muted-foreground">{finding.reason}</span> : null}
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        )}
        {model.lifecycle.length > 0 ? (
          <Fold title="What the passes did to findings already filed" count={model.lifecycle.length}>
            <div className="pt-3">
              <Table
                label="Lifecycle"
                head={
                  <>
                    <th className={TH}>When</th>
                    <th className={TH}>Finding</th>
                    <th className={TH}>Issue</th>
                    <th className={TH}>Did</th>
                  </>
                }
              >
                {model.lifecycle.map((entry) => (
                  <tr key={`${entry.at}:${entry.key}:${entry.action}`}>
                    <td className={TD}>
                      <Ago iso={entry.at} now={now} />
                    </td>
                    <td className={cn(TD, 'wrap-anywhere')}>
                      <div className="grid gap-1">
                        <Mono>{entry.key}</Mono>
                        <p className="text-xs text-muted-foreground">{entry.why.split('\n')[0]}</p>
                      </div>
                    </td>
                    <td className={TD}>
                      <Link to="/issues/$id" params={{ id: String(numberOf(entry.issue)) }} className={LINK}>
                        #{numberOf(entry.issue)}
                      </Link>
                    </td>
                    <td className={TD}>
                      <Lozenge tone={ACTION_TONES[entry.action]}>{ACTION_WORDS[entry.action]}</Lozenge>
                    </td>
                  </tr>
                ))}
              </Table>
            </div>
          </Fold>
        ) : null}
        {model.fixes.length > 0 ? (
          <Fold title="What scripts fixed before anything was filed" count={model.fixes.length}>
            <div className="pt-3">
              <Table
                label="Scripted fixes"
                head={
                  <>
                    <th className={TH}>When</th>
                    <th className={TH}>Finding</th>
                    <th className={TH}>Did</th>
                  </>
                }
              >
                {model.fixes.map((entry) => (
                  <tr key={`${entry.at}:${entry.key}`}>
                    <td className={TD}>
                      <Ago iso={entry.at} now={now} />
                    </td>
                    <td className={cn(TD, 'wrap-anywhere')}>
                      <div className="grid gap-1">
                        <Mono>{entry.key}</Mono>
                        <p className="text-xs text-muted-foreground">{entry.detail}</p>
                        {entry.output.map((line) => (
                          <p key={line} className="font-mono text-xs text-muted-foreground">
                            {line}
                          </p>
                        ))}
                      </div>
                    </td>
                    <td className={TD}>
                      <Lozenge tone={FIX_TONES[entry.outcome]}>{FIX_WORDS[entry.outcome]}</Lozenge>{' '}
                    </td>
                  </tr>
                ))}
              </Table>
            </div>
          </Fold>
        ) : null}
        {model.passes.length > 1 ? (
          <Fold title="Earlier passes" count={model.passes.length - 1}>
            <div className="pt-3">
              <Table
                label="Passes"
                head={
                  <>
                    <th className={TH}>Swept</th>
                    <th className={TH}>Commit</th>
                    <th className={TH}>Judgment</th>
                    <th className={cn(TH, NUM)}>Findings</th>
                    <th className={cn(TH, NUM)}>Filed</th>
                  </>
                }
              >
                {model.passes.slice(1).map((pass) => (
                  <tr key={pass.id}>
                    <td className={TD}>
                      <Ago iso={pass.at} now={now} />
                    </td>
                    <td className={TD}>
                      <Mono>{pass.ref.slice(0, 8) || 'none'}</Mono>
                    </td>
                    <td className={TD}>
                      <Lozenge tone={PASS_TONES[pass.judgment.outcome]}>{PASS_WORDS[pass.judgment.outcome]}</Lozenge>
                    </td>
                    <td className={cn(TD, NUM)}>{pass.findings}</td>
                    <td className={cn(TD, NUM)}>{pass.filed}</td>
                  </tr>
                ))}
              </Table>
            </div>
          </Fold>
        ) : null}
      </div>
    </Section>
  )
}
