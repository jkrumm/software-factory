import type { ProjectHygieneModel, ProjectPageModel } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { ChatCircleIcon, CheckIcon, DotsThreeIcon } from '@phosphor-icons/react'
import { EmptyState, DividedItem, DividedList, Section } from 'basalt-ui/page'
import { type ReactNode } from 'react'
import { cn } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from 'basalt-ui/ui/context-menu'
import { Menu, MenuContent, MenuItem, MenuTrigger } from 'basalt-ui/ui/menu'
import { Fold } from '@/components/kit'
import { MarksList } from '@/components/marks/marks-list'
import { AgentFixes, History, ProbeSettings, Problems } from '@/components/project/health'
import { NUM, Table, TD, TH } from '@/components/project/parts'
import { RepoFacts } from '@/components/project/setup'
import { useSayInChat } from '@/components/talk/say-in-chat'
import { numberOf } from '@/lib/flow'
import { openCount } from '@/lib/marks'
import { aboutWords, findingTitle, historyWords, NOBODY_WORDS, productionProblems, standingWords } from '@/lib/project'
import { fixSentence, leaveSentence, checkGap } from '@/lib/setup'
import { useProjectMarks } from '@/queries/marks'

type Finding = ProjectHygieneModel['findings'][number]

/** An empty list says what was not looked at, so it never reads as clean when it is not known. */
function emptyFindings(checks: ProjectHygieneModel['checks']): string {
  const gap = checkGap(checks)
  return gap === null ? 'Nothing was found.' : `Nothing was found, but ${gap}.`
}

/** Who is on a finding, in one line. */
function findingLine(finding: Finding): string {
  const closed = finding.issueState !== null && finding.issueState !== 'open'
  if (finding.issue && !closed && finding.issueStanding) {
    return `#${numberOf(finding.issue)}, ${standingWords(finding.issueStanding).text.toLowerCase()}`
  }
  return NOBODY_WORDS[finding.status] ?? 'Waits for the next sweep'
}

/** One finding with its "Fix it now", and the rest behind "..." or a right click. */
function FindingRow({ finding, repo, chat }: { finding: Finding; repo: string; chat: string | null }) {
  const say = useSayInChat()
  const title = findingTitle(finding.title)
  const tell = (text: string) => say.run({ to: { product: chat ?? '' }, text, about: title })
  // the file format refuses to waive the make check: only `hygiene.check: false` drops it
  const waivable = chat !== null && finding.key !== 'check'
  const items = (
    <>
      {waivable ? <MenuItem onClick={() => tell(leaveSentence(repo, finding))}>Leave it as it is</MenuItem> : null}
      {finding.issue ? (
        <MenuItem render={<Link to="/issues/$id" params={{ id: String(numberOf(finding.issue)) }} />} closeOnClick>
          Open its change
        </MenuItem>
      ) : null}
    </>
  )
  const some = waivable || finding.issue !== null
  return (
    <ContextMenu disabled={!some}>
      <ContextMenuTrigger>
        <div className="group/row flex min-w-0 items-center gap-2">
          <span className="grid min-w-0 flex-1">
            <span className="text-sm wrap-anywhere">{title}</span>
            <span className="text-xs text-muted-foreground">{findingLine(finding)}</span>
          </span>
          {chat ? (
            <Button variant="secondary" size="sm" disabled={say.busy} onClick={() => tell(fixSentence(repo, finding))}>
              <ChatCircleIcon />
              Fix it now
            </Button>
          ) : null}
          {some ? (
            <span className="opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 has-data-open:opacity-100 pointer-coarse:opacity-100">
              <Menu>
                <MenuTrigger render={<Button variant="ghost" size="sm" shape="icon" aria-label={`Acts on ${title}`} />}>
                  <DotsThreeIcon />
                </MenuTrigger>
                <MenuContent>{items}</MenuContent>
              </Menu>
            </span>
          ) : null}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>{items}</ContextMenuContent>
    </ContextMenu>
  )
}

/** What found something first, then what is clean, then what did not run. */
const PROBE_ORDER = { found: 0, failed: 1, clean: 2, skipped: 3, never: 3 } as const

/** Each probe by name with what it last said; why is in "Probe settings". */
function Checks({ probes }: { probes: ProjectHygieneModel['probes'] }) {
  return (
    <ul aria-label="Checked each day or week" className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
      {[...probes]
        .sort((a, b) => PROBE_ORDER[a.status] - PROBE_ORDER[b.status])
        .map((probe) => {
          const word =
            probe.status === 'found'
              ? `found ${probe.findings}`
              : probe.status === 'failed' || probe.partlyRun
                ? 'could not run'
                : probe.status === 'clean'
                  ? null
                  : 'not checked'
          return (
            <li key={`${probe.declared ? 'own' : 'built-in'}:${probe.name}`} className="flex items-center gap-1">
              {word === null ? <CheckIcon aria-label="clean" className="size-3.5 text-muted-foreground" /> : null}
              <span>{aboutWords(probe.name)}</span>
              {word ? <span className="text-muted-foreground">{word}</span> : null}
            </li>
          )
        })}
    </ul>
  )
}

/** The monitors whose alerts the door files in this repo, and how many of their rings needed no change. */
function Alarms({ monitors }: { monitors: ProjectPageModel['production']['monitors'] }) {
  if (monitors.length === 0) return <EmptyState tier="line" cause="No alarm sends here." />
  return (
    <Table
      wraps
      label="Alarms that watch it"
      head={
        <>
          <th className={TH}>Alarm</th>
          <th className={cn(TH, NUM)}>Rang, no change needed</th>
        </>
      }
    >
      {monitors.map((monitor) => (
        <tr key={`${monitor.source}/${monitor.monitor}`}>
          <td className={cn(TD, 'min-w-0 wrap-anywhere whitespace-normal')}>{monitor.monitor}</td>
          <td className={cn(TD, NUM, monitor.quiet === 0 && 'text-muted-foreground')}>{monitor.quiet || 'never'}</td>
        </tr>
      ))}
    </Table>
  )
}

/** Marks on the repo's running pages, closed until asked for. */
function Marks({ repo }: { repo: string }) {
  const marks = useProjectMarks(repo)
  if (!marks.data) {
    return marks.isError ? (
      <p className="py-2 text-sm text-muted-foreground">
        The marks did not load.{' '}
        <Button variant="link" size="sm" onClick={() => void marks.refetch()}>
          Try again
        </Button>
      </p>
    ) : null
  }
  const open = openCount(marks.data.marks)
  return (
    <Fold title="Marks on its pages" summary={open > 0 ? `${open} open` : 'none open'} quiet>
      <MarksList project={repo} marks={marks.data.marks} />
    </Fold>
  )
}

/** The health of the repo beside its settings: what is wrong, what was found, what watches it. */
export function SetupSide({
  page,
  hygiene,
  repo,
  chat,
  now,
  top,
}: {
  page: ProjectPageModel
  hygiene: ProjectHygieneModel
  repo: string
  chat: string | null
  now: number
  /** what stands first, above the findings */
  top?: ReactNode
}) {
  const { production } = page
  const findings = [...hygiene.findings].sort((a, b) => a.since.localeCompare(b.since))
  return (
    <div className="@container grid min-w-0 content-start gap-8">
      {top}
      {productionProblems(production).length > 0 ? (
        <Section title="Open in production">
          <Problems production={production} now={now} />
        </Section>
      ) : null}
      <Section title="Findings">
        {findings.length > 0 ? (
          <DividedList label="Findings" padding="compact">
            {findings.map((finding) => (
              <DividedItem key={finding.key}>
                <FindingRow finding={finding} repo={repo} chat={chat} />
              </DividedItem>
            ))}
          </DividedList>
        ) : (
          <EmptyState tier="line" cause={emptyFindings(hygiene.checks)} />
        )}
      </Section>
      <Section title="Checked each day or week">
        <Checks probes={hygiene.probes} />
      </Section>
      <Section title="Alarms that watch it">
        <Alarms monitors={production.monitors} />
      </Section>
      <div className="min-w-0">
        <AgentFixes model={hygiene} now={now} />
        {historyWords(production) ? <History production={production} now={now} /> : null}
        <Fold title="Landing" summary={page.branch ?? 'not read yet'} quiet>
          <RepoFacts page={page} now={now} />
        </Fold>
        <ProbeSettings model={hygiene} now={now} />
        <Marks repo={repo} />
      </div>
    </div>
  )
}
