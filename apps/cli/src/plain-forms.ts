import {
  CI_AFTER_PUSH,
  emptyWorkCounts,
  OPEN_ISSUE_STATES,
  PLAN_SHIPPED_OUTCOMES,
  PLAN_VERDICT_WORDS,
  groupedPlans,
  isTalk,
  PRODUCT_HEALTH,
  REASON_COUNT_WORDS,
  shownPlanGroups,
  sumWorkCounts,
  SEEN_BY,
  threadTakeText,
  UPKEEP_CLASSES,
  YOURS_GROUPS,
  FAULT_VERDICTS,
  whenWords,
  dayWords,
  waitCauseSentence,
  NOW_WORDS,
} from '@software-factory/contract'
import type { Invocation } from './operation.ts'
import type {
  AtWork,
  ProductPlacesModel,
  InsightsModel,
  LimitsView,
  ArtifactList,
  ArtifactSearch,
  OpenForYouModel,
  ChainModel,
  ChainNode,
  DecidedModel,
  DoneModel,
  ProductsLiveModel,
  FlowModel,
  FixFollowModel,
  FollowUpsModel,
  NeedsModel,
  YoursModel,
  PlanContext,
  PlanContextRoot,
  PlanRowView,
  PulseModel,
  QueueListModel,
  ReadyModel,
  ReadyRoot,
  PlanRoadmapMark,
  LeftModel,
  LibraryDocument,
  LibraryModel,
  PlanRoadmapModel,
  RoadmapModel,
  RunwayFigure,
  RunwayModel,
  PlanListModel,
  PlanStatsModel,
  ProjectPlanModel,
  ProjectSyncAnswer,
  ProjectView,
  ReadIssueCards,
  ReadIssueDetail,
  ReadIssueSet,
  SeatsModel,
  SeatTierShare,
  ShipAnswer,
  SeenCounts,
  ShipSplitModel,
  WeekSpendModel,
  TeamFigure,
  TeamModel,
  ThreadNamedView,
  ThreadRhythmView,
  ThreadNotesView,
  FindView,
  ThreadFindView,
  ThreadSaidView,
  CiModel,
  LandingFigures,
  LandingModel,
  CiProductsModel,
  ThreadsView,
  ThreadTakeView,
  ThreadView,
  ThroughputModel,
} from '@software-factory/contract'
import { plain } from './output.ts'

// `data` is the answer runOperation already parsed with the operation's response schema.

/**
 * `issue list --format plain`: one line per Issue, `<ref>\t<count>\t<reason>\t<repoName>\t<title>`; no Issue, no output.
 * An open Issue shows its count (queued, at work, proving) and the reason word beside it ("the host", "paused by you");
 * a closed one shows `closed` and how it ended. The JSON keeps the stored state.
 */
export function issueListPlain(data: unknown): string {
  return (data as ReadIssueCards).issues
    .map((card) =>
      [
        card.ref,
        card.stands ? REASON_COUNT_WORDS[card.stands.count] : card.state,
        card.stands ? card.stands.reason : (card.outcome ?? '-'),
        card.repoName,
        card.title,
      ].join('\t'),
    )
    .join('\n')
}

/**
 * `read follow-ups --format plain`: one line per follow-up, `<time>\t<act>\t<follow-up Issue>\t<kind>\t<hours since the ship>h\t<followed Issue>\t<plan row or ->\t<title>`,
 * newest first; the summary stays in the JSON.
 */
export function followUpsPlain(data: unknown): string {
  return (data as FollowUpsModel).entries
    .map((entry) =>
      [
        entry.followUp.at.slice(0, 16).replace('T', ' '),
        entry.followUp.act,
        entry.followUp.issue,
        entry.followUp.kind ?? '-',
        `${entry.hoursSinceShip}h`,
        entry.followed.issue,
        entry.planRow ?? '-',
        entry.followUp.title,
      ].join('\t'),
    )
    .join('\n')
}

/** `read pulse --format plain`: the headline as the first line, then the rest of the answer, one field per line; the runway is `read runway`'s. */
export function pulsePlain(data: unknown): string {
  const { headline, runway: _runway, reasonCounts, ...rest } = data as PulseModel
  const waits = reasonCounts.map((count) => `waits on ${count.kind}: first ${count.first}, in all ${count.any}`)
  return [headline.line, ...waits, plain(rest)].join('\n')
}

const teamFigure = (figure: TeamFigure | null): string => {
  if (!figure) return 'figure -'
  if (figure.kind === 'stale_waits')
    return `stale waits ${figure.count}${figure.queueRead ? '' : ' (queue reasons unread)'}`
  if (figure.kind === 'step_waits') {
    if (figure.landing) {
      const { before, ...now } = figure.landing
      const per = (of: number | null) => (of === null ? 'none' : String(of))
      return `CI min per landed change 24 h ${per(now.ciMinutesPerChange)} (before ${per(before.ciMinutesPerChange)}); default branch red ${now.redMinutes} min (before ${before.redMinutes})`
    }
    if (figure.minutes === null) return 'step wait on the mini unread'
    return `step wait on the mini 24 h ${figure.minutes} min (before ${figure.before})`
  }
  const lag = figure.libraries.map((library) => `${library.library} ${library.lagDays}d`).join(', ')
  return `release lag ${lag || '-'}; waivers without upstream ${figure.waiversWithoutUpstream}`
}

/**
 * `read team --format plain`: one line per member, tab-separated: member, state, figure, shifts today of the cap (and when it was hit), wakes
 * today, nothing shifts of 7 days, open referrals, reversed acts of 24 hours, list dollars of the week and day and the last line with its end state.
 */
export function teamPlain(data: unknown): string {
  const model = data as TeamModel
  return model.members
    .map((m) => {
      const { queued, folded, capped } = m.wakesToday
      const overdue = m.referrals.filter((referral) => referral.overdue).length
      return [
        m.member,
        m.state ?? 'no shift yet',
        teamFigure(m.figure),
        `shifts ${m.shiftsToday}/${model.cap ?? '-'}${m.capHitAt ? ` (hit ${whenWords(m.capHitAt)})` : ''}`,
        `wakes ${queued + folded + capped} (${folded} folded, ${capped} capped)`,
        `nothing ${m.idle.nothing}/${m.idle.shifts}${m.idle.tooLoose ? ' (over half)' : ''}`,
        `referrals ${m.referrals.length} (${overdue} overdue)`,
        `reversed ${m.acts.reversed.length}/${m.acts.total}`,
        `list $${m.listDollars.week ?? '-'} this week, $${m.listDollars.today ?? '-'} today`,
        m.lastLine ? `${m.lastLine.endState}: ${(m.lastLine.line ?? '-').replace(/\s+/g, ' ')}` : '-',
      ].join('\t')
    })
    .join('\n')
}

/**
 * `read decided --format plain`: one line per stored line, `<ship time>\t<kind>\t<Issue>\t<plan row or ->\t<choice or text>\t<revert or ->`,
 * newest ship first; a trailing line says how many older ones follow the page and the offset that reads them.
 */
export function decidedPlain(data: unknown): string {
  const model = data as DecidedModel
  const lines = model.entries.map((entry) =>
    [
      entry.shippedAt.slice(0, 16).replace('T', ' '),
      entry.kind,
      entry.issue,
      entry.planRow ?? '-',
      entry.choice ?? entry.text,
      entry.revert ?? '-',
    ].join('\t'),
  )
  return (
    model.hidden > 0 ? [...lines, `(${model.hidden} more not shown: --offset ${model.total - model.hidden})`] : lines
  ).join('\n')
}

/**
 * `read limits --format plain`: one line per hour, newest first, `<hour UTC>\t<kind>\t<figure and unit, of threshold>\t
 * <second kind or ->\t<correction or ->`; an hour the rule has not judged says so in place of the kind.
 */
export function limitsPlain(data: unknown): string {
  const { limits } = data as LimitsView
  return limits
    .map((row) => {
      const figure =
        row.figure === null ? '-' : `${row.figure}${row.threshold === null ? '' : ` of ${row.threshold}`} ${row.unit}`
      return [
        row.hour.slice(0, 13),
        row.judged ? row.kind : 'not judged yet',
        figure,
        row.second ?? '-',
        row.corrected ? `${row.corrected.kind}: ${row.corrected.why.replace(/\s+/g, ' ')}` : '-',
      ].join('\t')
    })
    .join('\n')
}

const minutes = (value: number | null): string => (value === null ? '-' : `${value.toFixed(1)}m`)
const minutesOfMs = (ms: number | null): string => minutes(ms === null ? null : ms / 60_000)

/**
 * `read throughput --format plain`: a `host` line (busy cores, process starts, cores per class), then one line per project, `<repo>` then tab-separated figures, each with the value of the
 * window before in brackets (`-`: none, or no window before the counting epoch).
 */
export function throughputPlain(data: unknown): string {
  const model = data as ThroughputModel
  const { signals, byCause } = model.host
  const cores = (value: number | null) => (value === null ? '-' : value.toFixed(2))
  const host = [
    'host',
    `busy-cores=${cores(signals.busyCores)}`,
    `starts-per-s-p50=${signals.processStartsPerSecond.p50 ?? '-'}`,
    `starts-per-s-max=${signals.processStartsPerSecond.max ?? '-'}`,
    ...byCause.toSorted((a, b) => b.cores - a.cores).map((c) => `${c.class}=${cores(c.cores)}`),
  ].join('\t')
  const projects = model.project.map((p) => {
    const was = p.history[0]
    const figure = (name: string, now: string, before: string | undefined) => `${name}=${now} (was ${before ?? '-'})`
    return [
      p.repo,
      figure('closed', String(p.closedIssues), was && String(was.closedIssues)),
      figure('check-p50', minutesOfMs(p.check.run.p50Ms), was && minutesOfMs(was.checkP50Ms)),
      figure('check-p90', minutesOfMs(p.check.run.p90Ms), was && minutesOfMs(was.checkP90Ms)),
      figure('ci-head-p50', minutes(p.ci.headP50Minutes), was && minutes(was.headP50Minutes)),
      figure('ci-head-p90', minutes(p.ci.headP90Minutes), was && minutes(was.headP90Minutes)),
    ].join('\t')
  })
  return [host, ...projects].join('\n')
}

const percent = (share: number | null): string => (share === null ? '-' : `${Math.round(share * 100)}%`)

/**
 * `read seats --format plain`: the seat mix as two tables (the share of Issues by the tier of their first lead and the light
 * row's move-up share per window, oldest first, the current one last; the current window's move-ups by size), then the rest
 * of the read as `key<TAB>value` lines.
 */
export function seatsPlain(data: unknown): string {
  const { mix, ...rest } = data as SeatsModel
  const lightIssues = mix.lightBySize.reduce((sum, row) => sum + row.issues, 0)
  const movedUp = mix.lightBySize.reduce((sum, row) => sum + row.movedUp, 0)
  const windows: { from: string; to: string; tiers: SeatTierShare[]; movedUpShare: number | null }[] = [
    ...rest.history.map((h) => ({ ...h.window, tiers: h.tiers, movedUpShare: h.light.movedUpShare })),
    { ...rest.window, tiers: mix.tiers, movedUpShare: lightIssues === 0 ? null : movedUp / lightIssues },
  ]
  const tiers = [...new Set(windows.flatMap((w) => w.tiers.map((t) => t.tier)))].toSorted()
  const lines = [
    ['from', 'to', 'issues', ...tiers, 'light-moved-up'].join('\t'),
    ...windows.map((w) => {
      const issues = w.tiers.reduce((sum, t) => sum + t.issues, 0)
      const shares = tiers.map((tier) =>
        percent(issues === 0 ? null : (w.tiers.find((t) => t.tier === tier)?.share ?? 0)),
      )
      return [w.from.slice(0, 10), w.to.slice(0, 10), issues, ...shares, percent(w.movedUpShare)].join('\t')
    }),
    '',
    ['size', 'light', 'moved-up', 'share'].join('\t'),
    ...mix.lightBySize.map((row) => [row.size, row.issues, row.movedUp, percent(row.movedUpShare)].join('\t')),
  ]
  return [...lines, '', plain(rest)].join('\n')
}

/**
 * `read fix-follow --format plain`: per verdict, the alert fixes that read it at day 3 and at day 7, and of the day 7
 * ones those still quiet at day 3; then one line per alert fix, then the followed-by-a-fix figures.
 */
export function fixFollowPlain(data: unknown): string {
  // the pairs are long: JSON only, so the figures stay under the plain output's cap
  const { alerts, products, pairs, ...rest } = data as FixFollowModel
  return [
    `alert fixes shipped in ${rest.days}d: ${alerts.length}`,
    ['verdict', 'day3', 'day7', 'day7-after-quiet-day3'].join('\t'),
    ...FAULT_VERDICTS.map((verdict) =>
      [
        verdict,
        alerts.filter((fix) => fix.day3 === verdict).length,
        alerts.filter((fix) => fix.day7 === verdict).length,
        alerts.filter((fix) => fix.day7 === verdict && fix.day3 === 'quiet').length,
      ].join('\t'),
    ),
    '',
    ['issue', 'repo', 'shipped', 'day3', 'day7'].join('\t'),
    ...alerts.map((fix) => [fix.issue, fix.repo, fix.shippedAt.slice(0, 10), fix.day3, fix.day7].join('\t')),
    '',
    plain(rest),
    plain({ products }),
    `pairs: ${pairs.length} (--format json)`,
  ].join('\n')
}

/** `read insights --format plain`: the insights with their listed changes as a count, so the output stays under its cap. */
export function insightsPlain(data: unknown): string {
  const { at, insights } = data as InsightsModel
  return plain({ at, insights: insights.map(({ pairs, ...one }) => (pairs ? { ...one, pairs: pairs.length } : one)) })
}

/** The text folded to one line and cut at `max` characters, by character: the server's read/plain.ts cuts at a word instead. */
export const cut = (text: string, max = 100): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat
}

/** What the Issue waits on: a repo claim, the open `after` edges, the owner, the wait's name; else its reason word. */
function waitsOf(issue: ReadIssueDetail): string | null {
  const open = issue.edges.after.filter((edge) => (edge.open || edge.held) && !edge.satisfied).map((edge) => edge.issue)
  const clauses = [
    issue.heldBy === null ? null : `waits for issue_${issue.heldBy}`,
    open.length === 0 ? null : `after ${open.join(', ')}`,
    issue.waitingOnOwner ? 'the owner' : null,
    issue.reason,
  ].filter((clause): clause is string => clause !== null)
  if (clauses.length === 0 && issue.stands && issue.stands.reason !== 'running') clauses.push(issue.stands.reason)
  return clauses.length === 0 ? null : clauses.join('; ')
}

/** The last accepted ship in one line; null when none was accepted. */
function shipOf(issue: ReadIssueDetail): string | null {
  const ship = issue.shipping.findLast((line) => line.result === 'accepted')
  if (!ship) return null
  const acceptance = ship.acceptance?.length
    ? `${ship.acceptance.filter((line) => line.status === 'met').length} of ${ship.acceptance.length} met`
    : 'no acceptance stated'
  const review = ship.review.note ?? (ship.review.present ? 'present' : 'none')
  const watch = ship.watch ? (ship.watch.answer ?? 'running') : 'none'
  return `attempt ${ship.attempt}; ${acceptance}; ${ship.commits.length} commits; review ${review}; watch ${watch}`
}

/**
 * `issue show --format plain`: the Issue as a lead reads it first; a typical Issue reads under 1.5 KB (nothing caps the asks, Errands or waits). Line 1 is the ref, the state, the reason
 * word, the repo and the lead's seat; `waits:` what ends the wait; one `ask:` or `errand:` line per open one; the newest
 * five timeline events, newest first; `ship:` the accepted ship; `more:` names what stays in the JSON.
 */
export function issueShowPlain(data: unknown): string {
  return issueText(data as ReadIssueDetail, null)
}

/** `issue show` of several Issues, or of one with its lead's last sentence: each as above, a blank line between. */
export function issueSetPlain(data: ReadIssueSet): string {
  return data.issues
    .map((entry) => (entry.issue ? issueText(entry.issue, entry.said) : `${entry.id}: not found`))
    .join('\n\n')
}

function issueText(issue: ReadIssueDetail, said: ReadIssueSet['issues'][number]['said']): string {
  const seat = issue.leadSeat ? `${issue.leadSeat.tier} ${issue.leadSeat.effort} (${issue.leadSeat.role})` : '-'
  const lines = [
    [
      issue.ref,
      issue.stands ? REASON_COUNT_WORDS[issue.stands.count] : issue.state,
      issue.stands ? issue.stands.reason : (issue.outcome ?? '-'),
      issue.repoName,
      seat,
    ].join('\t'),
  ]
  if (issue.plan) lines.push(`plan:\t${issue.plan}`)
  if (issue.orderedBy) {
    const { thread, title, message } = issue.orderedBy
    lines.push(`ordered:\tchat ${thread} ${cut(title)}${message ? `: "${cut(message.text, 500)}"` : ''}`)
  }
  const waits = waitsOf(issue)
  if (waits) lines.push(`waits:\t${waits}`)
  if (said) lines.push(`said:\t${cut(said.words)} (${whenWords(said.at)})`)
  for (const ask of issue.asks) if (ask.status === 'open') lines.push(`ask:\t${ask.id}\t${cut(ask.question)}`)
  for (const gate of issue.ownerGates ?? []) {
    const by = gate.by === null ? 'no date' : `by ${whenWords(gate.by)}`
    const terms = gate.default === null ? `no default, ${by}` : `default "${cut(gate.default)}" ${by}`
    const stands = gate.answeredBy === null ? 'open' : `${gate.answeredBy}: "${cut(gate.answer ?? '')}"`
    lines.push(['gate:', gate.id, stands, terms, cut(gate.question)].join('\t'))
  }
  for (const errand of issue.errands)
    if (errand.state === 'open') lines.push(`errand:\t${errand.id}\t${cut(errand.summary)}`)
  for (const event of issue.timeline.slice(-5).reverse())
    lines.push([event.at.slice(0, 16).replace('T', ' '), event.kind, cut(event.text)].join('\t'))
  const ship = shipOf(issue)
  if (ship) lines.push(`ship:\t${ship}`)
  const stated = issue.shipping.findLast((line) => line.result === 'accepted')
  for (const text of stated?.decided ?? []) lines.push(`decided:\t${cut(text, 500)}`)
  for (const text of stated?.idea ?? []) lines.push(`idea:\t${cut(text, 500)}`)
  lines.push('more:\tsessions, triage, notes and artifacts: --format json')
  return lines.join('\n')
}

const holdsOfRoot = (root: ReadyRoot): string => {
  const behind = root.issues.filter((id) => id !== root.ref).length
  return [
    ...(behind > 0 ? [`${behind} ${behind === 1 ? 'Issue' : 'Issues'}`] : []),
    ...(root.rows.length > 0 ? [`${root.rows.length} ${root.rows.length === 1 ? 'row' : 'rows'}`] : []),
  ].join(', ')
}

/**
 * `read queue --format plain`: the counts, the causes counted, then one tab-separated line per entry with why it waits.
 * With `--full` each entry is followed by what admission said, as it wrote it.
 */
export function queuePlain(data: unknown, flags: Invocation['flags']): string {
  const model = data as QueueListModel
  if (!model.counts || !model.entries) return 'queue unread: no look since the server started'
  const { queued, canStart, cannotYet } = model.counts
  const waits = (model.waits ?? []).map((wait) => `${wait.words}${wait.by === 'you' ? ' (you)' : ''} ${wait.count}`)
  return [
    `${NOW_WORDS.queued.word} ${queued} · ${NOW_WORDS.canStart.word} ${canStart} · ${NOW_WORDS.cannotYet.word} ${cannotYet}${model.look.state === 'old' ? ' · old look' : ''}`,
    ...(waits.length > 0 ? [`waits: ${waits.join(', ')}`] : []),
    ...model.entries.flatMap((entry) => [
      [
        entry.place,
        numbered(entry.issue),
        entry.product,
        entry.short,
        `${entry.canStart ? NOW_WORDS.canStart.word : NOW_WORDS.cannotYet.word}: ${waitCauseSentence(entry.waitCause)}`,
      ].join('\t'),
      ...(flags.full ? entry.reasons.filter((r) => r.message).map((r) => `  ${r.kind}: ${r.message}`) : []),
    ]),
  ].join('\n')
}

export const numbered = (id: string): string => (id.startsWith('issue_') ? `#${id.slice(6)}` : id.replace(/^row:/, ''))

/**
 * `read ready --format plain`: the counts, the ready Issues in queue order, then with `--explain` one line per root with
 * what it holds, the cycles and the critical path.
 */
export function readyPlain(data: unknown): string {
  const model = data as ReadyModel
  const { counts } = model
  const classes = Object.entries(counts.classes)
    .filter(([, n]) => n > 0)
    .map(([cls, n]) => `${cls} ${n}`)
  const lines = [
    [`ready ${counts.ready}`, `running ${counts.running}`, `blocked ${counts.waiting}`, ...classes].join(' · '),
    ...(model.queueRead ? [] : ['queue reasons unread: a change that cannot start yet may read as can start']),
    ...model.ready.map((r) => [numbered(r.issue), r.key ?? '-', r.repo ?? '-', r.title].join('\t')),
  ]
  for (const root of model.roots ?? []) {
    const named = root.ref.startsWith('cycle:')
      ? ''
      : `${[root.key, root.ref.startsWith('issue_') ? numbered(root.ref) : null].filter(Boolean).join(' ') || numbered(root.ref)}: `
    const holds = holdsOfRoot(root)
    lines.push(`Root ${named}${root.class}, ${root.why}${holds ? `; holds ${holds}` : ''}`)
  }
  const path = model.criticalPath ?? []
  if (path.length > 1) lines.push(`critical path (${path.length}): ${path.map(numbered).join(' -> ')}`)
  return lines.join('\n')
}

const CHAIN_TITLE_MAX = 60

/** An Issue's count word, a row's `filable` or `waiting`, or `closed`: the stored state stays in the JSON. */
const chainLine = (node: ChainNode): string =>
  [
    node.id,
    node.stands ? REASON_COUNT_WORDS[node.stands.count] : node.state,
    node.repo ?? '-',
    node.title.length > CHAIN_TITLE_MAX ? `${node.title.slice(0, CHAIN_TITLE_MAX - 1)}…` : node.title,
  ].join('\t')

/** The ids reached from `start` over the open edges, one way. */
function openReach(model: ChainModel, start: string, way: 'blockers' | 'blocked'): Set<string> {
  const seen = new Set([start])
  // a Set takes what is added while it is iterated
  for (const id of seen) {
    for (const edge of model.edges) {
      if (edge.closed) continue
      if (way === 'blockers' && edge.from === id) seen.add(edge.to)
      if (way === 'blocked' && edge.to === id) seen.add(edge.from)
    }
  }
  seen.delete(start)
  return seen
}

/**
 * The asked Issue's line, then what it is blocked by (the root named: a blocker that nothing open blocks), what it is
 * blocking, and what else is connected (released edges, and what a `--repo` cut from its path).
 */
function chainOfIssue(model: ChainModel, asked: string, whole: boolean): string[] {
  const own = model.nodes.find((n) => n.id === asked)
  const blockers = openReach(model, asked, 'blockers')
  const blocked = openReach(model, asked, 'blocked')
  // a blocker left out of the answer would make the one before it look like the root
  const roots = whole ? [...blockers].filter((id) => !model.edges.some((e) => !e.closed && e.from === id)) : []
  const group = (title: string, nodes: ChainNode[]) => (nodes.length > 0 ? [title, ...nodes.map(chainLine)] : [])
  const rest = model.nodes.filter((n) => n.id !== asked && !blockers.has(n.id) && !blocked.has(n.id))
  return [
    own ? chainLine(own) : `${asked}\tnot among these nodes`,
    ...group(
      roots.length > 0 ? `blocked by: (root ${roots.join(', ')})` : 'blocked by:',
      model.nodes.filter((n) => blockers.has(n.id)),
    ),
    ...group(
      'blocking:',
      model.nodes.filter((n) => blocked.has(n.id)),
    ),
    ...group('also connected:', rest),
  ]
}

/**
 * `read chain --format plain`: one line per node, `<ref>\t<state>\t<repo>\t<title>`, the closed ones last; with `--issue`
 * the groups of `chainOfIssue`. With `--paths true` one line per overlap, `<repo>\t<path>\t<nodes, comma separated>`
 * instead; a hot path has no line.
 */
export function chainPlain(data: unknown, flags: Readonly<Record<string, unknown>> = {}): string {
  const model = data as ChainModel
  if (model.overlaps) return model.overlaps.map((o) => [o.repo, o.path, o.nodes.join(',')].join('\t')).join('\n')
  const issue = typeof flags.issue === 'string' ? `issue_${flags.issue.replace(/^(issue_|#)/, '')}` : null
  const lines = issue
    ? chainOfIssue(model, issue, typeof flags.repo !== 'string' && !model.hidden)
    : model.nodes.toSorted((a, b) => Number(a.state === 'closed') - Number(b.state === 'closed')).map(chainLine)
  // the answer holds no edge into another repo, so the groups above cannot say the Issue is free
  if (issue && typeof flags.repo === 'string') {
    lines.push(`only ${flags.repo}: blockers and waiters in other repos are not listed, leave out --repo for them`)
  }
  return (model.hidden ? [...lines, `(${model.hidden} more not shown)`] : lines).join('\n')
}

/** `read open-for-you --format plain`: one line per item, `<state>\t<kind>\t<id>\t<project>\t<words>`, in the list's order. */
export function openForYouPlain(data: unknown): string {
  return (data as OpenForYouModel).items
    .map((item) => [item.state, item.kind, item.id, item.project, item.words].join('\t'))
    .join('\n')
}

/** `artifact search --format plain`: two lines a hit, `<id>\t<kind>\t<product>\t<date>\t<title>` and its passage, then its comment. */
export function artifactSearchPlain(data: unknown): string {
  return (data as ArtifactSearch).results
    .map((hit) => {
      const head = [hit.id, hit.kind, hit.product ?? '-', hit.createdAt.slice(0, 10), hit.title].join('\t')
      const { comment } = hit
      const place = comment
        ? `comment on revision ${comment.revision}, at "${comment.quote.replace(/\s+/g, ' ')}"`
        : null
      const answer = comment?.disposition
        ? `; ${comment.disposition}: ${(comment.answer ?? '').replace(/\s+/g, ' ')}`
        : ''
      return [
        head,
        `  ${hit.passage}`,
        ...(comment ? [`  ${place}: ${comment.comment.replace(/\s+/g, ' ')}${answer}`] : []),
      ].join('\n')
    })
    .join('\n')
}

/** `find --format plain`: one line a hit, `<kind>\t<ref>\t<state>\t<product>\t<date>\t<title>`, its passage under it. */
export function findPlain(data: unknown): string {
  const { results, unread } = data as FindView
  const lines = results.map((hit) => {
    const head = [hit.kind, hit.ref, hit.state, hit.product ?? '-', hit.at?.slice(0, 10) ?? '-', hit.title].join('\t')
    return hit.passage === '' ? head : `${head}\n  ${hit.passage}`
  })
  return [...lines, ...unread.map((kind) => `not read: ${kind}`)].join('\n')
}

/** `thread find --format plain`: one line a chat, `#<chat>\t<product>\t<date>\t<state>\t<title>`, its passage under it. */
export function threadFindPlain(data: unknown): string {
  return (data as ThreadFindView).results
    .map((hit) => {
      const head = [
        `#${hit.thread}`,
        hit.product ?? '-',
        hit.at.slice(0, 10),
        hit.ended ? 'ended' : 'open',
        hit.title,
      ].join('\t')
      if (hit.where === 'title') return head
      const place = hit.where === 'notes' ? 'notes' : `message ${hit.n}`
      return `${head}\n  ${place}: ${hit.passage}`
    })
    .join('\n')
}

/** `artifact list --format plain`: one line per artifact, `<id>\t<issue>\t<kind>\t<date>\t<title>`; no artifact, no output. */
export function artifactListPlain(data: unknown): string {
  return (data as ArtifactList).artifacts
    .map((a) => [a.id, a.issueId, a.kind, a.createdAt.slice(0, 10), a.title].join('\t'))
    .join('\n')
}

/** `project show --format plain`: a header, the `project.yaml` warnings (a `leads` clamped), the plan's error and warnings, then one line per plan row. */
export function projectShowPlain(data: unknown): string {
  const project = data as ProjectView
  const lines = [
    `${project.name} branch=${project.branch ?? '-'} leads=${project.leads} synced=${project.syncedAt ?? '-'}`,
  ]
  if (project.checks) {
    const { fast, full, ci } = project.checks
    lines.push(`checks: fast=${JSON.stringify(fast)} full=${JSON.stringify(full)} ci=${ci}`)
  }
  if (project.ciAfterPush) lines.push(CI_AFTER_PUSH)
  for (const warning of project.projectWarnings ?? []) lines.push(`projectWarning: ${warning}`)
  if (project.planError) lines.push(`planError: ${project.planError}`)
  if (!project.plan) return [...lines, 'no plan'].join('\n')
  for (const warning of project.plan.warnings) lines.push(`warning: ${warning}`)
  for (const row of project.plan.rows)
    lines.push([row.key, stateWords(row), row.issue ?? '-', row.reason ?? '-'].join('\t'))
  return lines.join('\n')
}

/**
 * `read library --format plain`: one line per document, `<part>\t<id>\t<kind>\t<mark or ->\t<minutes>m\t<title>`, the part
 * `again`, a plan or `no-plan:<product>`, `asks` or `past:<month>`; then his open comments, the past count and the
 * agents' own (`agents`, listed with --agents true).
 */
export function libraryPlain(data: unknown): string {
  const model = data as LibraryModel
  const line = (part: string, d: LibraryDocument): string =>
    [part, d.id, d.kind, d.mark ?? '-', `${d.minutes}m`, d.title].join('\t')
  return [
    ...model.again.map((d) => line('again', d)),
    ...model.current.flatMap((group) => {
      const part = group.plan ?? `no-plan:${group.product ?? '-'}`
      return [
        ...(group.plan ? [`${part}\t${group.state ?? '-'}\t${group.built}/${group.total} shipped\t${group.name}`] : []),
        ...group.documents.map((d) => line(part, d)),
        ...group.measurements.map((m) => `${part}\t${m.id}\tmeasured\t${m.title}`),
      ]
    }),
    ...model.asks.map((d) => line('asks', d)),
    ...model.comments.map(
      (c) =>
        `comments\t${c.id}\t${c.count} open, ${c.applied} applied, ${c.deferred} deferred, ${c.declined} declined\tsince ${c.since.slice(0, 10)}\t${c.title}`,
    ),
    ...(model.past.months ?? []).flatMap((m) => m.documents.map((d) => line(`past:${m.month}`, d))),
    `past\t${model.past.count}`,
    ...(model.agents.documents ?? []).map((d) => line('agents', d)),
    `agents\t${model.agents.count}`,
  ].join('\n')
}

/**
 * `read left --format plain`: one line per thing, `<kind>\t...`: a plan, a picture, a page, a document, a pull request
 * and what is left for him; last the counts.
 */
export function leftPlain(data: unknown): string {
  const model = data as LeftModel
  return [
    ...model.plans.map((p) => {
      const figures = `${p.figures.met} met, ${p.figures.missed} missed, ${p.figures.unclear} unclear`
      return `plan\t${p.plan}\t${p.state}\t${p.built}/${p.total} shipped\t${figures}\t${p.name}`
    }),
    ...model.pictures.map((p) => `picture\t${p.issue}\t${p.at}\t${p.title}`),
    ...model.pages.map((p) => `page\t${p.issue}\t${p.tried ?? '-'}\t${p.url}`),
    ...model.documents.map((d) => `document\t${d.id}\t${d.kind}\t${d.minutes}m\t${d.title}`),
    ...model.pulls.map((p) => `pull\t${p.issue}\t#${p.number}\t${p.url ?? '-'}`),
    ...model.rest.map((r) => `left\t${r.issue}\t${r.kind}\t${r.text}`),
    `counts\t${model.counts.pictures} pictures\t${model.counts.pages} pages\t${model.counts.documents} documents`,
  ].join('\n')
}

/** `read runway --format plain`: all, then one line per project: project, days, dry weekdays, running, ready, blocked, why. */
export function runwayPlain(data: unknown): string {
  const { all, projects, dated, queueRead } = data as RunwayModel
  const line = (name: string, f: RunwayFigure): string => {
    const range = f.days === null ? '-' : `${f.days.low}-${f.days.high ?? '?'}d`
    const dry = f.paces.map((pace) => pace.weekday ?? '-').join('/')
    return [
      name,
      range,
      `dry ${dry}`,
      `running ${f.running}`,
      `ready ${f.ready}`,
      `blocked ${f.blocked}`,
      f.why ?? '-',
    ].join('\t')
  }
  return [
    line('all', all),
    ...(queueRead ? [] : ['queue reasons unread: a change that cannot start yet may count as can start']),
    ...projects.map((p) => line(p.project, p)),
    `dated\t${dated.filter((l) => l.kind !== 'owner' && l.kind !== 'switch').length} wait for a date, ${dated.filter((l) => l.kind === 'owner').length} on the owner, ${dated.filter((l) => l.kind === 'switch').length} on his switch (--format json)`,
  ].join('\n')
}

/**
 * `plan list --format plain`: one line per plan in rank order, `<rank or ->\t<status, or over>\t<product>\t<plan>\t<days>\t<ready>\t<blocked by class>\t<held>\t<appetite used or ->`, then
 * `over <count>` when any plan is over.
 */
export function planListPlain(data: unknown): string {
  const { plans, queueRead } = data as PlanListModel
  const over = plans.filter((p) => p.state === 'over').length
  return [
    ...(queueRead ? [] : ['queue reasons unread: a change that cannot start yet may count as can start']),
    ...plans.map((p) =>
      [
        p.rank ?? '-',
        p.state === 'over' ? 'over' : p.status,
        p.product,
        p.plan,
        `${p.days}d`,
        `ready ${p.ready}`,
        Object.entries({ ...p.blocked, held: p.held })
          .map(([cls, n]) => `${cls} ${n}`)
          .join(' '),
        p.appetite ? `${p.appetite.usedUsd ?? '?'} of ${p.appetite.usd} usd` : '-',
      ].join('\t'),
    ),
    ...(over > 0 ? [`over ${over}`] : []),
  ].join('\n')
}

/** `plan stats --format plain`: what was counted, the row classes that sum to the total, then one figure per line. */
export function planStatsPlain(data: unknown): string {
  const s = data as PlanStatsModel
  const { total, planned, filed, running, blocked, ...rest } = s.rows
  const or = (value: number | null, unit = ''): string => (value === null ? '-' : `${value}${unit}`)
  const counts = [
    ...Object.entries({ planned, filed, running }),
    ...Object.entries(blocked).map(([name, n]) => [`blocked-${name}`, n] as const),
    ...Object.entries(rest),
  ]
  const { followUpsByEdge: follows, fixFollow72h: fixes, firstVerification: first } = s
  return [
    `${s.scope} ${s.name}\t${s.plans.join(' ') || 'no plan'}\t${s.days === null ? 'all time' : `last ${s.days}d`}`,
    ...(s.queueRead ? [] : ['queue reasons unread: a change that cannot start yet may count as can start']),
    [`rows ${total}`, ...counts.map(([name, n]) => `${name} ${n}`)].join('\t'),
    `follow-ups by edge\t${or(follows.perShippedRow)} per shipped row (${follows.followUps} over ${follows.shippedRows})`,
    `fix-follow 72h\t${or(fixes.share)} (${fixes.followed} of ${fixes.due})`,
    `first verification passes\t${or(first.share)} (${first.passed} of ${first.watched})`,
    `lead dollars\t${or(s.leadUsd, ' usd')}`,
    `median filed to closed\t${or(s.medianFiledToClosedHours, 'h')}`,
    `critical path left\t${s.criticalPathDays}d`,
    `horizon\t${s.horizonDays}d`,
    `appetite used\t${s.appetite ? `${s.appetite.usedUsd ?? '?'} of ${s.appetite.usd} usd` : '-'}`,
  ].join('\n')
}

/**
 * `read plan-roadmap --format plain`: one line per plan, `<plan>\t<title>\t<state>\t<done/total rows>\t<in work>\t<waiting>\t<held>\t<critical path days or ->\t<next mark or ->`
 * The state is `now.state`, with `:<holder>` where someone holds it; then one `over\t<plan>\t<name>\t<day>` line per plan
 * that finished lately, its verdict last, and under it the lines of its closing card (`has`, `figure`, `not reached`,
 * `goes on`, `for you`), one `folded <count>\t<next date or ->\t<plans>` line for the plans that wait on a date alone,
 * one `later\t<plan>\t<name>\t<window, else when, else ->\t<releasedBy>\t<outcome or ->` line per later plan and one
 * `initiative\t<id>\t<name>\t<state>\t<built/total steps>\t<plans over/plans>` line per group with a line of its own, its verdict last once over.
 * A group with a line of its own (`shownPlanGroups`) stands for its plans: they have no line of theirs.
 */
export function planRoadmapPlain(data: unknown): string {
  const model = data as PlanRoadmapModel
  const { folded, initiatives } = model
  const grouped = groupedPlans(model)
  const shown = new Set(shownPlanGroups(model).map((one) => one.id))
  const alone = <T extends { plan: string }>(plans: readonly T[]): T[] => plans.filter(({ plan }) => !grouped.has(plan))
  const entries = alone(model.entries)
  const recent = alone(model.recent)
  const later = alone(model.later)
  const markOf = (mark: PlanRoadmapMark): string => {
    const when = mark.at ? mark.at.slice(0, 10) : mark.days ? `${mark.days}d after its blocker` : '-'
    return `${mark.kind} ${mark.row ?? '-'} ${when}`
  }
  const lines = entries.map((entry) =>
    [
      entry.plan,
      entry.title,
      entry.now.holder ? `${entry.now.state}:${entry.now.holder}` : entry.now.state,
      `${entry.rows.done}/${entry.rows.total}`,
      entry.rows.inWork,
      entry.rows.waiting,
      entry.rows.held,
      entry.end.endsAt === null ? `unknown: ${entry.end.why}` : `${entry.end.endsAt} by ${entry.end.by}`,
      entry.next,
      entry.marks[0] ? markOf(entry.marks[0]) : '-',
    ].join('\t'),
  )
  const fold =
    folded.count === 0
      ? []
      : [[`folded ${folded.count}`, folded.next?.slice(0, 10) ?? '-', folded.plans.join(', ')].join('\t')]
  const aimed = ({ window, when }: PlanRoadmapModel['later'][number]): string =>
    window ? [window.from, window.to].filter(Boolean).join('..') : (when ?? '-')
  const waiting = later.map((plan) =>
    ['later', plan.plan, plan.name, aimed(plan), plan.releasedBy, plan.outcome ?? '-'].join('\t'),
  )
  // a later group has no line, and one over too long ago has left, as a plan does
  const named = initiatives
    .filter((one) => shown.has(one.id))
    .map((one) =>
      [
        'initiative',
        one.id,
        one.name,
        one.now.holder ? `${one.now.state}:${one.now.holder}` : one.now.state,
        `${one.built}/${one.total}`,
        `${one.over}/${one.plans.length}`,
        ...(one.card ? [PLAN_VERDICT_WORDS[one.card.verdict]] : []),
      ].join('\t'),
    )
  const ended = recent.flatMap(({ plan, name, at, outcome, card }) =>
    [
      ['over', plan, name, at.slice(0, 10), PLAN_VERDICT_WORDS[card.verdict]],
      ...(outcome ? [['has', outcome]] : []),
      ...card.figures.map((one) => [
        'figure',
        one.figure,
        `before ${one.before ?? '-'}`,
        `target ${one.target ?? '-'}`,
        `now ${one.now}`,
        one.verdict,
      ]),
      ...card.notReached.map((one) => [
        'not reached',
        one.title,
        one.why === 'not_measured' ? PLAN_VERDICT_WORDS.not_measured : one.why,
        one.reason ?? '-',
      ]),
      ...card.elsewhere.map((one) => ['goes on', one.issue, one.title]),
      ...card.left.map((one) => ['for you', one.kind, one.issue, one.text]),
    ].map((cells) => cells.join('\t')),
  )
  return [...lines, ...ended, ...fold, ...waiting, ...named].join('\n')
}

/**
 * `read roadmap --format plain`: one line per product, `<group>\t<product>\t<health>\t<done/total>\t<horizon days>\t<planned of shipped in 7 days>\t<root words or ->\t<next: key and title, or ->`,
 * in the groups' order, then one folded line per group, `<group>\tfolded <count>\t-\t-\t-\t<planned of shipped>\t<names>`, then one
 * line `to plan\t<product>\t<why>\t<start line>` per product to plan.
 */
export function roadmapPlain(data: unknown): string {
  const { groups, toPlan } = data as RoadmapModel
  const lines = groups.flatMap((group) => [
    ...group.products.map((product) =>
      [
        group.group,
        product.name,
        PRODUCT_HEALTH[product.health].word,
        product.plan.label,
        product.horizon.days === null ? '-' : `${product.horizon.days}d`,
        `${product.planned7d}/${product.shipped7d}`,
        product.root?.words ?? '-',
        product.next ? `${product.next.key} ${product.next.title}` : '-',
      ].join('\t'),
    ),
    ...(group.folded
      ? [
          [
            group.group,
            `folded ${group.folded.count}`,
            '-',
            '-',
            '-',
            `${group.folded.planned7d}/${group.folded.shipped7d}`,
            group.folded.names.join(', '),
          ].join('\t'),
        ]
      : []),
  ])
  return [...lines, ...toPlan.map((entry) => ['to plan', entry.product, entry.why, entry.start].join('\t'))].join('\n')
}

const percentText = (value: number): string => `${value.toFixed(1)}%`

/**
 * `read week-spend --format plain`: a line per week, then one per account window and one per share,
 * `<group>\t<key>\t<percent>`; the seats as `per change\t<seat>\t<median percent>\t<n> changes`.
 */
export function weekSpendPlain(data: unknown): string {
  const model = data as WeekSpendModel
  if (model.unavailable !== null) return `no figures: ${model.unavailable}`
  return model.weeks
    .flatMap((week) => [
      [
        week.running ? 'running week' : `full week ${week.back} back`,
        week.unusedPercent === null ? 'unused not known' : `expired unused ${percentText(week.unusedPercent)}`,
        ...(week.running ? [`not used yet ${percentText(week.leftPercent)}`] : []),
      ].join('\t'),
      ...week.accounts.map((a) =>
        [
          'account',
          a.account,
          `${whenWords(a.from)} to ${whenWords(a.to)}`,
          a.usedPercent === null ? 'used not known' : `used ${a.usedPercent}%`,
          ...(a.scaled === null ? [] : [`parts scaled by ${a.scaled.toFixed(2)}`]),
        ].join('\t'),
      ),
      ...week.byProduct.map((s) => ['product', s.key, percentText(s.percent)].join('\t')),
      ...week.byKind.map((s) => ['kind', s.key, percentText(s.percent)].join('\t')),
      ...week.byModel.map((s) => ['model', s.key, percentText(s.percent)].join('\t')),
      ...week.seats.map((s) =>
        // one change is a sliver of the week: two significant digits, never a rounded 0.0
        ['per change', s.seat, `${Number(s.medianPercent.toPrecision(2))}%`, `${s.changes} changes`].join('\t'),
      ),
    ])
    .join('\n')
}

/**
 * `read ci --format plain`: the window, per repo one line per window (the asked one first), then the notes.
 */
export function ciPlain(data: unknown): string {
  const ci = data as CiModel
  const ran = ci.repos.filter(({ windows }) => windows[0]?.runs)
  const idle = ci.repos.filter((repo) => !ran.includes(repo))
  const minutes = (value: number | null) => (value === null ? '-' : `${value} min`)
  return [
    `${whenWords(ci.from)} to ${whenWords(ci.to)}`,
    ...ran.flatMap(({ repo, storedThrough, windows, batches = [] }) => [
      `${repo}\tstored through ${whenWords(storedThrough)}`,
      ...windows.map((w) => {
        const { slowest, usualSlowestJob: usual } = w.greenPr
        return [
          `  ${whenWords(w.from)}`,
          `runs ${w.runs}, red ${w.red}, cancelled ${w.cancelled}; pr ${w.prRuns}, red ${w.prRed}`,
          `runner ${w.runnerMinutes} min${w.runsWithoutJobs ? ` (${w.runsWithoutJobs} runs unread)` : ''}`,
          `shipped ${w.shipped}, ${minutes(w.minutesPerShipped)} each`,
          `green pr ${w.greenPr.runs}: median ${minutes(w.greenPr.medianMinutes)}, slowest ${minutes(slowest?.minutes ?? null)}${
            slowest?.job ? ` (${slowest.job} ${minutes(slowest.jobMinutes)})` : ''
          }`,
          ...(usual ? [`usual longest job ${usual.name} ${usual.medianMinutes} min in ${usual.runs}`] : []),
        ].join('\t')
      }),
      ...batches.map((run) =>
        [
          '  all tests',
          run.sha.slice(0, 10),
          run.conclusion,
          `${run.minutes} min`,
          whenWords(run.startedAt),
          `run ${run.runId}`,
        ].join('\t'),
      ),
    ]),
    ...(idle.length ? [`no run in the asked window\t${idle.map(({ repo }) => repo).join(', ')}`] : []),
    ...ci.notes.map((note) => `note\t${note}`),
  ].join('\n')
}

/**
 * `read landing --format plain`: the window, then per repo one line for the window, one for the days before it and one per
 * day, every repo together first.
 */
export function landingPlain(data: unknown): string {
  const model = data as LandingModel
  const or = (value: number | null, unit = '') => (value === null ? '-' : `${value}${unit}`)
  const line = (label: string, f: LandingFigures) =>
    [
      `  ${label}`,
      `${f.changes} changes`,
      `CI ${f.ciMinutes} min, ${or(f.ciMinutesPerChange, ' min')} a change`,
      `quick ${f.quickRuns}: median ${or(f.quickMedianMinutes, ' min')}, p90 ${or(f.quickP90Minutes, ' min')}`,
      `master red ${f.redMinutes} min`,
      `red runs ${f.redRuns}, not own ${f.redNotOwn} (${or(f.redNotOwnShare === null ? null : Math.round(f.redNotOwnShare * 100), ' %')})`,
      `releases ${f.releases}`,
      `mini ${f.miniTestMinutes} min`,
      `agents ${f.agentHours} h, ${or(f.changesPerAgentHour)} changes an hour`,
      `landed ${f.landings}`,
      ...(f.batchOverdue === null
        ? []
        : [
            `batch overdue ${f.batchOverdue}`,
            `red unnamed ${f.redUnnamedMinutes} min`,
            `let through ${f.letThrough} (${or(f.letThroughShare === null ? null : Math.round(f.letThroughShare * 100), ' %')})`,
          ]),
      ...(f.releasesOverCadence === null ? [] : [`releases over cadence ${f.releasesOverCadence}`]),
      ...(f.liveBehindGreenMinutes === null ? [] : [`live behind green ${f.liveBehindGreenMinutes} min`]),
      `movable on the mini ${f.movableMiniHours} h`,
    ].join('\t')
  return [
    `${whenWords(model.from)} to ${whenWords(model.to)}`,
    // an older server says nothing of it
    ...(model.shipping ?? []).map((one) => `${one.repo}\t${one.tests.sentence}\t${one.releases.sentence}`),
    ...[model.all, ...model.repos].flatMap((repo) => [
      repo.repo,
      line('window', repo.window),
      ...(repo.before && model.beforeFrom ? [line(`from ${whenWords(model.beforeFrom)}`, repo.before)] : []),
      ...repo.days.map((day) => line(day.day, day)),
    ]),
    ...model.notes.map((note) => `note\t${note}`),
  ].join('\n')
}

/** `read ci-products --format plain`: a line per row, then the asked repo's jobs and steps. */
export function ciProductsPlain(data: unknown): string {
  const model = data as CiProductsModel
  const minutes = (value: number | null) => (value === null ? '-' : `${value} min`)
  return [
    ...model.rows.map((row) =>
      [
        row.repo,
        `${minutes(row.medianMinutes)} in ${row.greenRuns}`,
        `usually ${minutes(row.usualMinutes)}`,
        `red ${row.red} of ${row.runs}`,
        `${minutes(row.minutesPerShipped)} a ship`,
        row.slowestJob ? `${row.slowestJob.name} ${row.slowestJob.minutes} min` : 'no job named',
      ].join('\t'),
    ),
    ...(model.detail?.jobs ?? []).map((job) => `job\t${job.name}\t${job.medianMinutes} min in ${job.runs}`),
    ...(model.detail?.steps ?? []).map(
      (step) =>
        `step\t${step.step}\t${step.machines.map((m) => `${m.host} ${m.medianMinutes} min in ${m.runs}`).join(', ')}`,
    ),
  ].join('\n')
}

const seenWords = (seen: SeenCounts): string[] => [
  ...SEEN_BY.map((word) => `${word} ${seen[word]}`),
  `not said ${seen.notSaid}`,
]

/**
 * `read ship-split --format plain`: one line per product, `<project>\tplanned <n>\tupkeep <n>`, then one per calendar week of it,
 * `<project>\tweek <monday>\tothers <n>\thim <n>\tlibrary <n>\tagents <n>\tnobody <n>\tnot said <n>\tby code <n>`,
 * then one per UTC day with a ship, the same counts without `by code`: `<project>\tday <day>\t…`.
 */
export function shipSplitPlain(data: unknown): string {
  const split = data as ShipSplitModel
  return [
    `${whenWords(split.from)} to ${whenWords(split.to)}`,
    ...split.projects.flatMap((project) => [
      [
        project.project,
        `planned ${project.planned}`,
        `upkeep ${Object.values(project.upkeep).reduce((sum, count) => sum + count, 0)}`,
      ].join('\t'),
      ...project.weeks.map((line) =>
        [project.project, `week ${line.week}`, ...seenWords(line.seen), `by code ${line.seenByCode}`].join('\t'),
      ),
      // a day with nothing shipped has no line
      ...project.days
        .filter((line) => Object.values(line.seen).some((count) => count > 0))
        .map((line) => [project.project, `day ${line.day}`, ...seenWords(line.seen)].join('\t')),
    ]),
  ].join('\n')
}

/**
 * `read done --format plain`: a header line, `<from> to <to>\tshipped <n>\tdropped <n>\tfailed <n>`; one line per planned
 * completion, `<product>\t<project>\t<row>\t<issue>\t<time>\t<title>`, in product order; then the upkeep line, the count and its
 * classes that are not zero (`122: hygiene 38, alerts 6, other 18`).
 */
export function productsPlain(data: unknown): string {
  return (data as ProductsLiveModel).products
    .flatMap(({ product, repos }) =>
      repos.map((r) =>
        [
          product,
          r.repo,
          r.known ? `${r.behind} behind` : 'not known',
          r.bumps ? `${r.bumps} bumps` : '-',
          r.change ? `${r.change.issue} ${r.change.title}` : (r.problem ?? '-'),
          r.since ?? '-',
          r.ref ?? '-',
        ].join('\t'),
      ),
    )
    .join('\n')
}

export function donePlain(data: unknown): string {
  const done = data as DoneModel
  const classes = UPKEEP_CLASSES.flatMap((name) =>
    done.upkeep.byClass[name] ? [`${name} ${done.upkeep.byClass[name]}`] : [],
  )
  return [
    [
      `${whenWords(done.from)} to ${whenWords(done.to)}`,
      `shipped ${done.totals.shipped}`,
      `dropped ${done.totals.dropped}`,
      `failed ${done.totals.failed}`,
    ].join('\t'),
    ...done.planned.map((line) => [line.product, line.project, line.row, line.issue, line.at, line.title].join('\t')),
    classes.length === 0 ? String(done.upkeep.count) : `${done.upkeep.count}: ${classes.join(', ')}`,
  ].join('\n')
}

/** `plan show --format plain`: the plan's error and warnings, then one line per row, `<key>\t<state>\t<issue>\t<reason>\t<title>`, then for a plan folder's row `\t<plan>\t<path>` and, where its file is broken, `\terror: <why>`, then for one plan its documents, `document\t<kind>\t<date>\t<how>\t<id>\t<title>`; a done row whose Issue closed without shipping reads `done (<outcome>)`, as `done (cancelled)`.
 * An `--open` answer names each plan on a line of its own above its rows (`planFootPlain` ends it).
 */
export function projectPlanPlain(data: unknown): string {
  const plan = data as ProjectPlanModel
  const lines: string[] = []
  if (plan.error) lines.push(`planError: ${plan.error}`)
  for (const warning of plan.warnings) lines.push(`warning: ${warning}`)
  const together = Object.entries(plan.together ?? {})
  for (const [folder, line] of together) lines.push(together.length > 1 ? `${folder}: ${line}` : line)
  // first, so the output's cut at its size limit never hides that the plan has documents, listed after the rows
  const documents = plan.documents?.length ?? 0
  const ref = `${plan.project}/${plan.rows[0]?.plan}`
  if (documents > 0) lines.push(`documents: ${documents} (factory artifact list --plan ${ref} --format plain)`)
  const grouped = plan.omitted !== undefined
  const rows = grouped ? Map.groupBy(plan.rows, (row) => row.plan).values() : [plan.rows]
  for (const group of rows) {
    if (grouped) lines.push(group[0]?.plan ?? 'docs/plan.yaml')
    for (const row of group) {
      const folder = !row.plan ? [] : [row.plan, row.path, ...(row.error ? [`error: ${row.error}`] : [])]
      lines.push(
        [row.key, stateWords(row), row.issue ?? '-', row.reason ?? '-', row.title ?? '-', ...folder].join('\t'),
      )
    }
  }
  // absent from a server older than this CLI
  for (const d of plan.documents ?? [])
    lines.push(['document', d.kind, d.at.slice(0, 10), d.how, d.id, d.title].join('\t'))
  return lines.join('\n')
}

/** The last line of `plan show --format plain`, kept when the rows above it are cut. */
export function planFootPlain(data: unknown): string {
  const plan = data as ProjectPlanModel
  if (plan.omitted) return `${plan.omitted.done} closed rows left out`
  const done = plan.rows.filter((row) => row.state === 'done').length
  return done * 2 > plan.rows.length ? '--open: the open rows only' : ''
}

const rootsWords = (roots: readonly PlanContextRoot[]): string =>
  roots.length === 0 ? '-' : roots.map((root) => `${root.id} (${root.why})`).join(', ')

/**
 * `plan context --format plain`: compact lines of the packet. `project`, `merge` and `ci` lines state the setup and the merge price;
 * `issues` counts the open Issues by state, `oldest` names the longest wait, `queue` names the Issues the host holds back by repo and the closes of each day; then one tab-separated line per entry:
 * `issue	<id>	<state>	<word>	<since>	<roots>	<title>`, `row	<key>	<state>	<reason>	<roots>	<title>` and
 * `hold	<kind>	<subject>	<setter or "no setter">	<since>	<what ends it>	<Issues under it>	<issues behind>	<rows behind>`. The
 * record follows: `seats`, `fix-follow` and `follow-ups` lines state their figures; `handover	<id>	<seat>	<reason>	<title>`,
 * `red	<step>	red=<n>	flaky=<n>`, `follow-up	<id>	<act>	<hours after ship>	<followed>	<title>`, `decided	<id>	<line>` and
 * `idea	<id>	<line>`.  `later	<plan>	<name>	<window, else when, else ->	<releasedBy>	<n> rows	<initiative or ->` and
 * `initiative	<id>	<name>	<plans>` lines state what is written and not being built. A line `cut` says how many entries each list left out.
 */
export function planContextPlain(data: unknown): string {
  const c = data as PlanContext
  const { project, mergePrice, work } = c
  const pairs = (record: Record<string, number>): string =>
    Object.entries(record)
      .map(([key, n]) => `${key}=${n}`)
      .join(' ') || '-'
  const checks = project.checks
    ? `fast=${JSON.stringify(project.checks.fast)} full=${JSON.stringify(project.checks.full)} ci=${project.checks.ci}`
    : '-'
  const lines = [
    `project ${project.name} source=${project.source} leads=${project.leads} ship=${project.ship.join('+') || '-'} deploy=${project.deploy.mode} targets=${project.deploy.targets.map((t) => t.name).join(',') || '-'} checks: ${checks}`,
    ...(project.projectError ? [`projectError: ${project.projectError}`] : []),
    ...(project.planError ? [`planError: ${project.planError}`] : []),
    `merge via=${mergePrice.shipVia} fast=${mergePrice.fastCheck} budget=${mergePrice.fastBudgetMs === null ? '-' : `${mergePrice.fastBudgetMs}ms`} slot=${mergePrice.slotRunMinutes}m places=${mergePrice.places ?? '-'} ahead=${mergePrice.ahead} landedPerDay=${mergePrice.landedPerDay} daysAhead=${mergePrice.daysAhead ?? '-'} lanes: ${pairs(mergePrice.lanes)}`,
    `ci ${mergePrice.ci.days}d runs=${mergePrice.ci.runs} failed=${mergePrice.ci.failedRuns} merges=${mergePrice.ci.merges} perMerge=${mergePrice.ci.runsPerMerge ?? '-'}`,
    `issues open=${work.issues.open}: ${pairs(work.issues.byState)}`,
    `rows: ${pairs(work.rows.byState)}`,
    `queue host=${c.queue.waitingOnHost.issues}: ${pairs(Object.fromEntries(c.queue.waitingOnHost.repos.items.map((r) => [r.repo, r.issues])))} closes ${c.queue.closeDays}d: ${c.queue.closesPerDay.join(' ')}`,
  ]
  const oldest = work.issues.oldestWait
  if (oldest)
    lines.push(
      `oldest ${oldest.issue} ${oldest.state} ${oldest.word} since ${oldest.since ? whenWords(oldest.since) : '-'} roots: ${rootsWords(oldest.roots)}`,
    )
  for (const issue of work.issues.list.items)
    lines.push(
      ['issue', issue.issue, issue.state, issue.word, issue.since ?? '-', rootsWords(issue.roots), issue.title].join(
        '\t',
      ),
    )
  for (const row of [...work.rows.filable.items, ...work.rows.waiting.items]) {
    const key = row.plan === project.name ? row.key : `${row.plan}:${row.key}`
    lines.push(['row', key, row.state, row.reason ?? '-', rootsWords(row.roots), row.title ?? '-'].join('\t'))
  }
  const named = ({ items, cut }: { items: string[]; cut: number }): string =>
    `${items.join(' ')}${cut > 0 ? ` +${cut}` : ''}`
  for (const overlap of work.overlaps.items)
    lines.push(['overlap', overlap.repo, named(overlap.left), named(overlap.right), named(overlap.paths)].join('\t'))
  for (const hold of c.holds.items)
    lines.push(
      [
        'hold',
        hold.kind,
        hold.subject,
        hold.kind === 'drain' ? (hold.setBy ?? 'no setter') : '-',
        hold.since,
        hold.endsBy,
        `${hold.held.total} under it`,
        `${hold.behind.issues} issues behind`,
        `${hold.behind.rows} rows behind`,
      ].join('\t'),
    )
  for (const plan of c.later.items) {
    const aimed = plan.window ? [plan.window.from, plan.window.to].filter(Boolean).join('..') : (plan.when ?? '-')
    lines.push(
      ['later', plan.plan, plan.name, aimed, plan.releasedBy, `${plan.rows} rows`, plan.initiative ?? '-'].join('\t'),
    )
  }
  for (const one of c.initiatives.items) lines.push(['initiative', one.id, one.name, one.plans.join(' ')].join('\t'))
  lines.push(...planRecordLines(c))
  const cuts = [
    ['issues', work.issues.list.cut],
    ['filable', work.rows.filable.cut],
    ['waiting', work.rows.waiting.cut],
    ['overlaps', work.overlaps.cut],
    ['holds', c.holds.cut],
    ['later', c.later.cut],
    ['initiatives', c.initiatives.cut],
    ['handovers', c.handovers.cut],
    ['follow-ups', c.followUps.list.cut],
    ['decided', c.decided.cut],
    ['ideas', c.ideas.cut],
    ['host repos', c.queue.waitingOnHost.repos.cut],
  ].filter(([, n]) => n !== 0)
  if (cuts.length > 0) lines.push(`cut: ${cuts.map(([name, n]) => `${name}=${n}`).join(' ')}`)
  return lines.join('\n')
}

/** The record half of `plan context --format plain`. */
function planRecordLines(c: PlanContext): string[] {
  const share = (value: number | null): string => (value === null ? '-' : `${Math.round(value * 100)}%`)
  const { seats, fixFollow, followUps } = c
  const bySeat = seats.seats
    .map((s) => `${s.seat}=${s.issues}${s.costPerIssue === null ? '' : ` ($${s.costPerIssue} each)`}`)
    .join(' ')
  return [
    `seats ${seats.days}d issues=${seats.issues}: ${bySeat} light=${share(seats.lightShare)} light moved up=${share(seats.lightMovedUpShare)}`,
    `fix-follow ${fixFollow.days}d ships=${fixFollow.ships} followed in 72h=${fixFollow.followed72h}/${fixFollow.due72h} (${share(fixFollow.share72h)})`,
    `follow-ups ${followUps.days}d total=${followUps.list.total} ships=${followUps.ships} per100=${followUps.per100Ships ?? '-'} on plan rows=${followUps.onPlanRows}`,
    ...c.handovers.items.map((h) => ['handover', h.issue, h.seat ?? '-', h.reason, h.title].join('\t')),
    ...c.redSteps.map((s) => ['red', s.step, `red=${s.red}`, `flaky=${s.flaky}`].join('\t')),
    ...followUps.list.items.map((f) =>
      ['follow-up', f.issue, f.act, `${f.hoursSinceShip}h`, f.followed, f.title].join('\t'),
    ),
    ...c.decided.items.map((line) => ['decided', line.issue, line.text].join('\t')),
    ...c.ideas.items.map((line) => ['idea', line.issue, line.text].join('\t')),
  ]
}

/** A done row's state, with how its Issue closed when that was not a ship: `done` alone would read as landed work. */
const stateWords = (row: Pick<PlanRowView, 'state' | 'outcome'>): string =>
  row.state === 'done' && row.outcome && !PLAN_SHIPPED_OUTCOMES.includes(row.outcome)
    ? `done (${row.outcome})`
    : row.state

/**
 * `issue ship`: a ship that states nothing of the acceptance, an acceptance line that states neither status and a ship
 * the review does not cover are recorded, never refused, so the answer is the only place the lead hears it. One line per range: the command that reviews it. A review agw could not read is named with its reason.
 */
export function shipNotice(data: unknown): string {
  const { evidence, acceptanceKept, decidedKept, shownKept, pictureLeftOut, seenByLeftOut, notice } = data as ShipAnswer
  const acceptance = evidence.find((line) => line.kind === 'acceptance')
  const unstated = acceptance?.unstated ?? []
  return [
    ...(notice ? [notice] : []),
    ...(acceptanceKept
      ? [
          'acceptance: this repeat of the call states other lines than the first ship stored: the stored lines stand, a stated line is never replaced',
        ]
      : []),
    ...(decidedKept
      ? [
          'decided: this repeat of the call states other --decided, --idea, --measured, --cause or --operation entries than the first ship stored: the stored lines stand, a stated line is never replaced (`factory issue show <id> --format json` lists the stored decided and idea lines under shipping, no figures)',
        ]
      : []),
    ...(shownKept
      ? [
          'shown: this repeat of the call states another look, live, tried, seen-by, picture or no-picture than the first ship stored: the stored ones stand',
        ]
      : []),
    ...(pictureLeftOut ? [`picture left out, the ship went through: ${pictureLeftOut}`] : []),
    ...(seenByLeftOut ? [`seen-by left out, the ship went through: ${seenByLeftOut}`] : []),
    ...(acceptance?.statements.length === 0
      ? [
          'acceptance: this ship states no line. Run issue ship again with the same --call and one --met "<what shows it>" or --not-met "<why>" per acceptance line, all in one command: they are added to it',
        ]
      : []),
    ...(unstated.length > 0
      ? [
          `${unstated.length === 1 ? 'line' : 'lines'} ${unstated.join(', ')} stated neither met nor not met: stored as not met`,
        ]
      : []),
    ...((acceptance?.unproven ?? []).length > 0
      ? [
          `${acceptance?.unproven?.length === 1 ? 'line' : 'lines'} ${acceptance?.unproven?.join(', ')} stated met on a workflow with no successful run on the shipped head: stored as not met, and a stored line is never replaced: the line says what the runs did (a run that has not finished is no proof yet; one that failed or was cancelled is the workflow's own repair)`,
        ]
      : []),
    reviewNotice(evidence.find((line) => line.kind === 'review')),
  ]
    .filter(Boolean)
    .join('\n')
}

function reviewNotice(review: Extract<ShipAnswer['evidence'][number], { kind: 'review' }> | undefined): string {
  if (!review || review.status === 'covered' || review.status === 'not_required') return ''
  if (review.status === 'unknown') return `review: not read (${review.reason ?? 'no reason given'})`
  const named = review.uncovered.map((c) => `${c.sha.slice(0, 12)} needs ${c.required}`).join(', ')
  const ranges = review.ranges.map((r) => `${r.base.slice(0, 12)}..${r.head.slice(0, 12)}`).join(' ')
  return `review: uncovered${named ? ` (${named})` : ''}. Recorded as uncovered. Run /review on ${ranges || 'the shipped range'} --min standard, or say in the report why it has none.`
}

/** `project sync`: a file that does not parse is named on stderr, one line each, so the session that pushed it sees it at once. */
export function syncNotice(data: unknown): string {
  return (data as ProjectSyncAnswer).broken
    .map((file) => `broken: ${file.project} ${file.file}: ${file.message}`)
    .join('\n')
}

const ageOf = (ms: number): string => {
  const hours = Math.floor(ms / 3_600_000)
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}

/**
 * `read needs --format plain`, a digest: the counts line, the load line, what is next, then one line per item and per thing he set
 * himself, each cut to what tells them apart. The rest (command, Judge, seat, holds) is in `--format json`.
 */
export function needsPlain(data: unknown): string {
  const needs = data as NeedsModel
  const { counts, load } = needs
  const lines = [
    `yours\t${counts.yours}\tdecision ${counts.decision}, review ${counts.review}, ${counts.comment ? `comment ${counts.comment}, ` : ''}gate ${counts.gate}, errand ${counts.errand}\tintake ${counts.intake}\tquarantined ${counts.held_signal}, long wait ${counts.long_wait}`,
    `load\t${load.days}d\t${load.ownerActs.acts} acts on ${load.ownerActs.shipped} shipped\t${load.errandsReached.perDay.toFixed(1)} errands a day`,
  ]
  for (const line of needs.next) {
    const holds = `holds ${line.holds.rows} rows, ${line.holds.issues} Issues`
    const words = cut(line.words, 90) + (line.tried ? `; ${cut(line.tried, 90)}` : '')
    lines.push(['next', line.kind, line.ref, holds, words].join('\t'))
  }
  for (const item of needs.items) {
    lines.push(
      [
        item.kind,
        item.id,
        item.issue ?? '-',
        item.repo ?? '-',
        item.product ?? 'no product',
        ageOf(item.ageMs) + (item.stale ? ' stale' : ''),
        item.need ?? '-',
        cut(item.title, 90) + (item.thing ? `; ${item.thing}` : ''),
      ].join('\t'),
    )
    // a gate is answered from this list, so its question and answers are whole
    if (!item.gate) continue
    const whole = (text: string) => cut(text, Number.POSITIVE_INFINITY)
    lines.push(['asks', item.id, whole(item.gate.question)].join('\t'))
    for (const { answer, does } of item.gate.answers ?? []) {
      const taken = answer === item.gate.default && item.defaultAt ? `default ${item.defaultAt.slice(0, 10)}` : '-'
      lines.push(['answer', item.id, whole(answer), taken, whole(does)].join('\t'))
    }
  }
  for (const line of needs.defaulted ?? []) {
    const answer = `"${cut(line.answer, 60)}"`
    lines.push(['defaulted', line.id, line.issue, line.repo, answer, cut(line.question, 90)].join('\t'))
  }
  for (const set of needs.setByYou) {
    lines.push(['set', set.id, set.issue ?? '-', set.repo ?? '-', cut(set.title, 90)].join('\t'))
  }
  lines.push('more:\tsummary, command, Judge, seat and holds of each item: --format json')
  return lines.join('\n')
}

/** `read yours --format plain`: the sentence, the count per group, then one line per matter. */
export function yoursPlain(data: unknown): string {
  const yours = data as YoursModel
  const { head, matters } = yours
  const groups = YOURS_GROUPS.map((group) => `${group} ${matters.filter((m) => m.group === group).length}`)
  const lines = [head.sentence, `groups\t${groups.join(', ')}`]
  if (yours.blindSince) lines.push(`blind\tno check since ${whenWords(yours.blindSince)}`)
  if (head.next) lines.push(`next\t${head.next.id}\t${whenWords(head.next.endsAt)}\t${cut(head.next.act, 90)}`)
  for (const matter of matters) {
    lines.push(
      [
        matter.group,
        matter.ids.join(' '),
        matter.kind,
        matter.minutes === null ? '-' : `${matter.minutes} min`,
        matter.product ?? 'no product',
        matter.endsAt ? whenWords(matter.endsAt) : '-',
        cut(matter.act, 90),
      ].join('\t'),
    )
  }
  for (const matter of yours.later) {
    lines.push(
      [
        'later',
        matter.ids.join(' '),
        matter.until ? whenWords(matter.until) : 'at the MacBook',
        cut(matter.act, 90),
      ].join('\t'),
    )
  }
  lines.push('more:\tplace, why, steps, checks and holds of each matter: --format json')
  return lines.join('\n')
}

/**
 * `read flow --format plain`: the window, a count per stored state, one line per project, the three counts, the trend and
 * the five oldest waits. The Issue lists are in `--format json`. The three counts are summed over `perProject`, so under
 * `--repo` they are that repo's; the trend is the factory's.
 */
export function flowPlain(data: unknown): string {
  const flow = data as FlowModel
  const at = Date.parse(flow.at)
  const shipped = flow.closedRecently.filter((issue) => issue.outcome === 'done' || issue.outcome === 'healed')
  const work = flow.perProject.reduce((sum, project) => sumWorkCounts(sum, project.work), emptyWorkCounts())
  const repos = [...new Set([...flow.perProject, ...shipped].map((entry) => entry.repo))].toSorted()
  const reasons = Object.entries(work.reasons)
    .filter(([, count]) => count > 0)
    .map(([word, count]) => `${word} ${count}`)
  return [
    `window\t24h to ${whenWords(flow.at)}\tclosed ${flow.closedRecently.length}, shipped ${shipped.length}\tqueue ${flow.queueStates.global}`,
    ...OPEN_ISSUE_STATES.map((state) => `${state}\t${flow.states[state].count}`),
    'project\topen\trunning\tqueued\tshipped-24h',
    ...repos.map((repo) => {
      const project = flow.perProject.find((entry) => entry.repo === repo)
      return [
        repo,
        project?.open ?? 0,
        project?.work.running ?? 0,
        flow.states.queued.issues.filter((issue) => issue.repo === repo).length,
        shipped.filter((issue) => issue.repo === repo).length,
      ].join('\t')
    }),
    `work\tqueued ${work.notStarted}, at work ${work.inWork} (running ${work.running}), proving ${work.checking}\t${reasons.join(', ') || '-'}`,
    `trend\tshipped per day, all repos, oldest first: ${flow.trend.shipped.join(' ')} (the 7 days before: ${flow.trend.shippedBefore})`,
    // the server lists a state's Issues longest in it first
    ...flow.states.waiting.issues
      .slice(0, 5)
      .map((issue) =>
        [
          'wait',
          issue.id,
          issue.repo,
          ageOf(at - Date.parse(issue.since)),
          issue.waitReason ?? '-',
          cut(issue.title, 80),
        ].join('\t'),
      ),
    'more:\tevery Issue by state and what closed: --format json',
  ].join('\n')
}

/** `thread list`: a line a chat. */
export const threadListPlain = (data: unknown): string => {
  const { threads } = data as ThreadsView
  if (threads.length === 0) return 'no chats'
  const lines = threads.map((chat) =>
    [
      chat.thread,
      isTalk(chat) ? 'no product' : (chat.product ?? chat.newProduct ?? 'several products'),
      chat.state,
      chat.total > 0 ? `${chat.built}/${chat.total}` : '-',
      [chat.new ? 'new' : '', chat.pinned ? 'pinned' : ''].filter(Boolean).join(',') || '-',
      cut(chat.title, 60),
      chat.sentence,
    ].join('\t'),
  )
  return lines.join('\n')
}

/** `read at-work`: one line per agent with what it does now, then the watches and the waits. */
export const atWorkPlain = (data: unknown): string => {
  const { agents, proving, aside } = data as AtWork
  const minutes = (value: number | null) => (value === null ? '-' : `${Math.round(value)}m`)
  return (
    [
      ...agents.map((agent) =>
        [
          agent.issue,
          agent.station,
          `${minutes(agent.hereMinutes)} of ${minutes(agent.usualMinutes)}${agent.stuck ? ' stuck' : ''}`,
          `worked ${minutes(agent.workedMinutes ?? null)}, waited ${minutes(agent.waitedMinutes ?? null)}`,
          agent.product ?? '-',
          agent.say.words,
        ].join('\t'),
      ),
      ...proving.map((one) => `${one.issue}\t${NOW_WORDS.proving.word}\t${one.until ?? '-'}\t${one.product ?? '-'}`),
      ...aside.map((one) => `${one.issue}\tset aside\t${one.reason}\t${one.product ?? '-'}`),
    ].join('\n') || 'no agent at work'
  )
}

/** `read product-places`: the agents at work, then a line per repo under its product. */
export const productPlacesPlain = (data: unknown): string => {
  const { inUse, products } = data as ProductPlacesModel
  return [
    `${NOW_WORDS.atWork.word}\t${inUse}`,
    'product\trepo\tin use/places\tlent\tstopped\tset by\tuntil\tfull h of 24',
    ...products.flatMap((product) =>
      product.repos.length === 0
        ? [`work repos\t-\t${product.inUse}/-\t${product.lent}\t${product.stopped}\t-\t-\t${product.heldHours}`]
        : product.repos.map((repo) =>
            [
              product.product,
              repo.repo,
              `${repo.inUse}/${repo.places}`,
              repo.lent,
              repo.stopped,
              repo.by,
              repo.until ?? '-',
              repo.heldHours,
            ].join('\t'),
          ),
    ),
  ].join('\n')
}

/** `thread show <n>`: the chat as `key<TAB>value` lines, then a line for each thing it ordered or holds. */
export const threadShowPlain = (data: unknown): string => {
  const { work, workCounts: counts, ...chat } = data as ThreadView
  const lines = work.map((item) =>
    [
      item.group,
      item.ref.issue ?? item.ref.key,
      item.station,
      item.ref.plan ?? '-',
      item.seat?.name ?? '-',
      item.ref.short,
      item.question ?? item.cause ?? item.say?.words ?? item.result ?? item.outcome ?? '-',
      item.picture ? 'picture' : '-',
    ].join('\t'),
  )
  return [
    `work\tasks ${counts.asks}, at work ${counts.atWork}, waits ${counts.waits}, done ${counts.done}`,
    ...lines,
    plain(chat),
  ].join('\n')
}

/** `thread take`: the messages between their frame lines; the tag is new for each take. */
export const takePlain = (data: unknown): string =>
  threadTakeText(data as ThreadTakeView, crypto.randomUUID().slice(0, 8))

export const notesPlain = (data: unknown): string => (data as ThreadNotesView).text

export const notesWrittenPlain = (data: unknown): string => {
  const { version, note } = data as ThreadNotesView
  return [`notes version ${version}`, ...(note === null ? [] : [note])].join('\n')
}

export const rhythmPlain = (data: unknown): string => {
  const { thread, rhythm } = data as ThreadRhythmView
  if (!rhythm) return `chat ${thread} has no rhythm`
  const hours = rhythm.from && rhythm.to ? `, ${rhythm.from} to ${rhythm.to}` : ''
  return `chat ${thread} looks every ${rhythm.every}${hours} until ${dayWords(rhythm.until)}; next ${rhythm.next ? whenWords(rhythm.next) : 'none left'}`
}

export const namedPlain = (data: unknown): string => {
  const { thread, title } = data as ThreadNamedView
  return `chat ${thread} is named: ${title}`
}

export const sayPlain = (data: unknown): string => {
  const { message, stored } = data as ThreadSaidView
  return stored ? `message ${message.n}` : `message ${message.n}, said before: nothing stored`
}
