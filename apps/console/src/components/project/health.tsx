import type { ProjectHygieneModel, ProjectPageModel } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { EmptyState, Facts } from 'basalt-ui/page'
import { Fold, Lozenge } from '@/components/kit'
import { Ago } from '@/components/issue/ago'
import { ageWords } from '@/lib/age'
import { numberOf } from '@/lib/flow'
import {
  ACTION_TONES,
  ACTION_WORDS,
  closedIncidents,
  COST_WORDS,
  ENABLED_WORDS,
  FIX_TONES,
  FIX_WORDS,
  historyWords,
  watchingOnly,
  PASS_TONES,
  PASS_WORDS,
  PROBE_TONES,
  PROBE_WORDS,
  productionProblems,
  standingAge,
  standingWords,
} from '@/lib/project'
import { cn } from 'basalt-ui/core/cn'
import { TONE_TEXT } from '@/components/kit/tone'
import { LINK, Mono, NUM, Table, TD, TH } from './parts'

type Production = ProjectPageModel['production']

const ROW = 'grid min-w-0 content-start gap-1 rounded-md px-1.5 py-1.5'

/** One row of a card: the whole row opens its Issue, where it has one. */
function Row({ issue, children }: { issue: string | null; children: ReactNode }) {
  return (
    <li className="grid min-w-0">
      {issue ? (
        <Link
          to="/issues/$id"
          params={{ id: String(numberOf(issue)) }}
          className={cn(ROW, 'outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50')}
        >
          {children}
        </Link>
      ) : (
        <div className={ROW}>{children}</div>
      )}
    </li>
  )
}

/** A list of rows: hairlines between them. */
function Rows({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="grid min-w-0 gap-1 pt-2">
      {children}
    </ul>
  )
}

const SECOND = 'flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm text-muted-foreground'

/** Where the row's Issue stands, after its number: in the warn tone where it is the reader's move. */
function Stand({ standing }: { standing: ReturnType<typeof standingWords> }) {
  const text = `${standing.text.charAt(0).toLowerCase()}${standing.text.slice(1)}`
  return (
    <>
      {', '}
      <span className={cn(standing.tone === 'warn' && TONE_TEXT.warn)}>{text.replace('in watch', 'in Watch')}</span>
    </>
  )
}

/** The catalogue's Markdown code marks, which a table cell would print as they are. */
const plain = (text: string): string => text.replaceAll('`', '')

/** The open incidents and regressions, each with how long it has been wrong and where its Issue stands. */
export function Problems({ production, now }: { production: Production; now: number }) {
  const problems = productionProblems(production)
  if (problems.length === 0) return null
  return (
    <Rows label="Open in production">
      {problems.map((problem) => {
        const standing = problem.standing ? standingWords(problem.standing) : null
        const ms = Math.max(0, now - Date.parse(problem.since))
        return (
          <Row key={problem.id} issue={problem.id}>
            <span className="min-w-0 text-md font-medium wrap-anywhere">{problem.title}</span>
            <span className={SECOND}>
              <span>
                {problem.what === 'incident'
                  ? `Incident, open ${standingAge(problem.since, now).text}`
                  : `Regressed ${ageWords(ms)}`}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Issue #{numberOf(problem.id)}
                {standing ? <Stand standing={standing} /> : null}
              </span>
            </span>
          </Row>
        )
      })}
    </Rows>
  )
}

/** One line of History: the Issue, what happened to it and when. */
function PastRow({ id, title, what, at, now }: { id: string; title: string; what: string; at: string; now: number }) {
  return (
    <Row issue={id}>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
        <span className="min-w-0 wrap-anywhere">{title}</span>
        <span className="ml-auto shrink-0 text-muted-foreground">
          {what} <Ago iso={at} now={now} />
        </span>
      </span>
    </Row>
  )
}

/** Closed incidents, healed regressions and what is in its Watch: closed until asked for. */
export function History({ production, now }: { production: Production; now: number }) {
  const words = historyWords(production)
  if (words === '') return null
  return (
    <Fold title="What went wrong before" summary={words} quiet>
      <ul aria-label="History" className="grid min-w-0 gap-1">
        {watchingOnly(production).map((issue) => (
          <PastRow key={issue.id} id={issue.id} title={issue.title} what="In Watch since" at={issue.since} now={now} />
        ))}
        {closedIncidents(production).map((incident) => (
          <PastRow
            key={incident.id}
            id={incident.id}
            title={incident.title}
            what="Incident closed, opened"
            at={incident.openedAt}
            now={now}
          />
        ))}
        {production.healed.map((issue) => (
          <PastRow key={issue.id} id={issue.id} title={issue.title} what="Healed" at={issue.closedAt} now={now} />
        ))}
      </ul>
    </Fold>
  )
}

/** What the passes did to filed findings and what the scripts fixed on their own. */
export function AgentFixes({ model, now }: { model: ProjectHygieneModel; now: number }) {
  const count = model.lifecycle.length + model.fixes.length
  if (count === 0) return null
  return (
    <Fold title="What agents did on their own" summary={`${count}`} quiet>
      <div className="grid min-w-0 gap-4">
        {model.fixes.length > 0 ? (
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
        ) : null}
        {model.lifecycle.length > 0 ? (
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
        ) : null}
      </div>
    </Fold>
  )
}

/** The agents' side of the checks: how the last sweep was judged, each probe and how to switch one off, earlier passes. */
export function ProbeSettings({ model, now }: { model: ProjectHygieneModel; now: number }) {
  const { lastPass } = model
  return (
    <Fold title="Probe settings" quiet>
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
          <EmptyState tier="line" cause="No pass has swept this project yet. The probes below run in its first pass." />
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
              <td className={TD}>
                <div className="grid w-80 gap-1 whitespace-normal">
                  <span className="flex flex-wrap items-baseline gap-2">
                    <Mono>{probe.name}</Mono>
                    {probe.declared ? <span className="text-xs text-muted-foreground">the project's own</span> : null}
                  </span>
                  <p className="text-xs text-muted-foreground">{plain(probe.catalogue.summary)}</p>
                </div>
              </td>
              <td className={TD} title={probe.catalogue.detect ?? undefined}>
                <div className="grid w-48 gap-1 whitespace-normal">
                  <span>{ENABLED_WORDS[probe.catalogue.enabled]}</span>
                  {probe.catalogue.detect ? (
                    <p className="text-xs text-muted-foreground">{plain(probe.catalogue.detect)}</p>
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
              <td className={cn(TD, 'text-muted-foreground')}>
                <div className="w-56 whitespace-normal wrap-anywhere">{probe.detail}</div>
              </td>
              <td className={cn(TD, NUM)}>{probe.findings}</td>
            </tr>
          ))}
        </Table>
        <Fold title="How to switch a probe off">
          <Facts
            rows={model.probes
              .filter((probe) => !probe.declared)
              .map((probe) => ({ label: probe.name, value: plain(probe.catalogue.silence) }))}
          />
        </Fold>
        {model.passes.length > 1 ? (
          <Fold title={`Earlier passes (${model.passes.length - 1})`}>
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
          </Fold>
        ) : null}
      </div>
    </Fold>
  )
}
