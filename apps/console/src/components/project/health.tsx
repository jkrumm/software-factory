import type { ProjectHygieneModel, ProjectPageModel } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { Card, CardBand, Inset } from 'basalt-ui/ui/card'
import { Swatch, type SwatchColor } from 'basalt-ui/ui/status'
import { Facts } from 'basalt-ui/page'
import { Fold, infoOf, Lozenge } from '@/components/kit'
import { Ago } from '@/components/issue/ago'
import { ageWords } from '@/lib/age'
import { numberOf } from '@/lib/flow'
import {
  ACTION_TONES,
  ACTION_WORDS,
  aboutWords,
  checksHeadline,
  closedIncidents,
  COST_WORDS,
  ENABLED_WORDS,
  FINDING_TONES,
  FINDING_WHY,
  FINDING_WORDS,
  findingTitle,
  FIX_TONES,
  FIX_WORDS,
  historyWords,
  watchingOnly,
  ISSUE_STATE_WORDS,
  NOBODY_WORDS,
  PASS_TONES,
  PASS_WORDS,
  PROBE_TONES,
  PROBE_WORDS,
  productionHeadline,
  productionProblems,
  standingAge,
  standingWords,
  sweptWords,
  type Headline,
} from '@/lib/project'
import { cn } from 'basalt-ui/core/cn'
import { TONE_TEXT } from '@/components/kit/tone'
import { LINK, Mono, None, NUM, Table, TD, TH } from './parts'

type Production = ProjectPageModel['production']

const ROW = 'grid min-w-0 content-start gap-1 rounded-md px-1.5 py-1.5'

/** The lamp beside an answer, in the colour of its tone; unlit where nothing is known. */
const LAMP: Record<Headline['tone'], SwatchColor> = {
  good: 'var(--basalt-good)',
  warn: 'var(--basalt-warn)',
  bad: 'var(--basalt-bad)',
  accent: 'var(--basalt-brand)',
  neutral: 'var(--basalt-ink-faint)',
}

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

/** One of the tab's two cards: its title, the sentence that answers it with its lamp, and what is behind the answer. */
function HealthCard({
  title,
  info,
  subtitle,
  headline,
  children,
}: {
  title: string
  info: ReturnType<typeof infoOf>
  subtitle?: string
  headline: Headline
  children: ReactNode
}) {
  return (
    <section aria-label={title} className="grid min-w-0">
      <Card flush>
        <CardBand title={title} headingLevel={2} info={info} {...(subtitle ? { subtitle } : {})} />
        <Inset>
          <div className="grid min-w-0 content-start gap-1 p-3">
            <p className="flex items-center gap-2 px-1.5 text-md font-semibold tracking-tight">
              <Swatch color={LAMP[headline.tone]} />
              {headline.text}
            </p>
            {children}
          </div>
        </Inset>
      </Card>
    </section>
  )
}

/** A list under a card's answer: hairlines between its rows. */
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
function Problems({ production, now }: { production: Production; now: number }) {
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
function History({ production, now }: { production: Production; now: number }) {
  const words = historyWords(production)
  if (words === '') return null
  return (
    <Fold title={`History: ${words}`} wrap>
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

function ProductionCard({ page, now }: { page: ProjectPageModel; now: number }) {
  const { production } = page
  return (
    <HealthCard title="Production" info={infoOf('production')} headline={productionHeadline(production)}>
      <Problems production={production} now={now} />
      <History production={production} now={now} />
    </HealthCard>
  )
}

/** One finding: how long it has stood, what it is, and who is on it. */
function FindingRow({ finding, now }: { finding: ProjectHygieneModel['findings'][number]; now: number }) {
  const age = standingAge(finding.since, now)
  const standing = finding.issueStanding ? standingWords(finding.issueStanding) : null
  const closed = finding.issueState && finding.issueState !== 'open' ? ISSUE_STATE_WORDS[finding.issueState] : null
  // an Issue that closed is on nothing: where the sweep then filed no other, that is the answer
  const nobody =
    finding.issue && !closed ? undefined : (NOBODY_WORDS[finding.status] ?? (finding.issue ? undefined : 'No Issue'))
  return (
    <Row issue={finding.issue}>
      <span className="flex min-w-0 items-baseline gap-2">
        <span title="How long it has stood; red over 7 days" className="shrink-0 tabular-nums">
          <Lozenge tone={age.tone}>{age.text}</Lozenge>
        </span>
        <span className="min-w-0 text-md font-medium wrap-anywhere">{findingTitle(finding.title)}</span>
      </span>
      <span className={SECOND}>
        <span>{aboutWords(finding.probe)}</span>
        <span aria-hidden="true">·</span>
        {finding.issue && !nobody ? (
          <span>
            filed as #{numberOf(finding.issue)}
            {standing ? <Stand standing={standing} /> : null}
            {closed ? `, ${closed.toLowerCase()}` : null}
          </span>
        ) : null}
        {nobody ? <span title={finding.reason ?? FINDING_WHY[finding.status]}>{nobody}</span> : null}
        {finding.status === 'kept' || finding.status === 'reopened' ? (
          <span title={finding.reason ?? FINDING_WHY[finding.status]}>
            <Lozenge tone={FINDING_TONES[finding.status]}>{FINDING_WORDS[finding.status]}</Lozenge>
          </span>
        ) : null}
      </span>
    </Row>
  )
}

function ChecksCard({ model, now }: { model: ProjectHygieneModel; now: number }) {
  const { lastPass } = model
  const swept = lastPass ? `Swept ${ageWords(Math.max(0, now - Date.parse(lastPass.at)))}` : ''
  return (
    <HealthCard
      title="Checks"
      info={infoOf('sweep')}
      subtitle={[swept, sweptWords(model.probes)].filter(Boolean).join(' · ')}
      headline={checksHeadline(model.checks)}
    >
      {model.findings.length > 0 ? (
        <Rows label="Findings">
          {[...model.findings]
            .sort((a, b) => a.since.localeCompare(b.since))
            .map((finding) => (
              <FindingRow key={finding.key} finding={finding} now={now} />
            ))}
        </Rows>
      ) : null}
    </HealthCard>
  )
}

/** The probes that could not run: they found nothing and cleared nothing. */
function Unrun({ probes }: { probes: ProjectHygieneModel['probes'] }) {
  const unrun = probes.filter((probe) => probe.status === 'failed' || probe.partlyRun)
  if (unrun.length === 0) return null
  return (
    <Fold title={`Checks that did not run (${unrun.length})`}>
      <p className="pb-2 text-sm text-muted-foreground">Not a finding: nothing was checked, nothing was cleared.</p>
      <ul aria-label="Checks that did not run" className="grid min-w-0 gap-1">
        {unrun.map((probe) => (
          <li key={probe.name} className="grid min-w-0 gap-1 py-2 text-sm">
            <span className="font-medium">{aboutWords(probe.name)}</span>
            <span className="text-muted-foreground wrap-anywhere">{probe.detail}</span>
          </li>
        ))}
      </ul>
    </Fold>
  )
}

/** What the passes did to filed findings and what the scripts fixed on their own. */
function AgentFixes({ model, now }: { model: ProjectHygieneModel; now: number }) {
  const count = model.lifecycle.length + model.fixes.length
  if (count === 0) return null
  return (
    <Fold title={`What agents did on their own (${count})`}>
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
function ProbeSettings({ model, now }: { model: ProjectHygieneModel; now: number }) {
  const { lastPass } = model
  return (
    <Fold title="Probe settings">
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
          <None>No pass has swept this project yet. The probes below run in its first pass.</None>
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

/**
 * Is it healthy, what is wrong and who is on it: production beside the checks, each answered in one sentence with a lamp,
 * and under them, closed, what only the agents need (`docs/design/projects.md` "Health").
 */
export function HealthTab({
  page,
  hygiene,
  now,
}: {
  page: ProjectPageModel
  hygiene: ProjectHygieneModel
  now: number
}) {
  return (
    <div className="@container min-w-0">
      <div className="grid min-w-0 gap-4">
        <div className="grid min-w-0 items-start gap-4 @wide:grid-cols-2">
          <ProductionCard page={page} now={now} />
          <ChecksCard model={hygiene} now={now} />
        </div>
        <Card flush>
          <Inset>
            <div className="grid min-w-0 px-3">
              <Unrun probes={hygiene.probes} />
              <AgentFixes model={hygiene} now={now} />
              <ProbeSettings model={hygiene} now={now} />
            </div>
          </Inset>
        </Card>
      </div>
    </div>
  )
}
