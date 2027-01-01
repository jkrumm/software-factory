import { alertEndedBy, alertWindowStart, didNotHold, type Evidence, evidenced } from '../domains/intake/evidence.ts'
import {
  type Alert,
  type HealRule,
  type Received,
  REPEAT_NOTE_MS,
  type RepoSignals,
  type Triaged,
} from '../domains/intake/model.ts'
import { type SubjectRow } from '../domains/intake/ports.ts'
import { closedWithoutChange, QUIET_RULE, quietUntil } from '../domains/intake/quiet.ts'
import { groupOf, issueKindOf, monitorOf, type Topology, workflowGroupOf } from '../domains/intake/rules.ts'
import { type Issue } from '../domains/work/issue.ts'
import { type Actor } from '../kernel/events.ts'
import { type Key, key as keyOf } from '../kernel/keys.ts'
import { ok } from '../kernel/result.ts'
import { fileIn, recordIn } from './issues.ts'
import { moveUpIfDue } from './move-up.ts'
import {
  actorOf,
  type Decision,
  dropped,
  eventKeyOf,
  isOpen,
  joinableIncident,
  loadIssue,
  noteText,
  filedByAlert,
  openOfWorkflow,
  type Out,
  replayedOf,
  type Stores,
  triaged,
  type IntakeDeps,
  type Ledger,
} from './intake-kit.ts'
import { createQuiet } from './intake-quiet.ts'

/** The monitor path: a `down` amends, joins or files; an `up` heals or notes. */
export function createAlerts(d: { deps: IntakeDeps; ledger: Ledger }) {
  const { deps } = d
  const { clock, settings } = d.deps
  const { note, store } = d.ledger
  const { stayQuiet, movesTo, afterQuiet, retuned, causeOwner } = createQuiet(d)

  /**
   * A red check of the default branch is a watched Issue's only when the failing run's head is a commit that Issue landed:
   * any other land's red says nothing about this change. Every other alert speaks for the whole repo.
   */
  async function chargeable(s: Stores, r: Received, alert: Alert, issue: Issue): Promise<boolean> {
    if (r.signal.source !== 'checks') return true
    const sha = (alert.facts as { sha?: unknown } | null)?.sha
    if (typeof sha !== 'string' || !sha) return false
    const landed = await s.quality.landedShas(issue.id)
    return landed.some((commit) => commit !== '' && (commit.startsWith(sha) || sha.startsWith(commit)))
  }

  /**
   * A `down` while the watch runs is the change breaking something: the Issue goes back to a lead. True when recorded. Not
   * one whose own window ended before the watch began (the ship, which a lead's deploy comes before, or the release it waited for): a route's grace or a
   * late delivery brings it in during the watch, and it never saw the change. Nor a repeat on the Issue's own subject whose
   * window began before that (`ownRepeat`): it may show only what the ship fixed, so the Watch's `alert` check judges it.
   */
  async function regressIfWatching(
    s: Stores,
    r: Received,
    alert: Alert,
    issue: Issue,
    detail: string,
    { keyPart, ownRepeat }: { keyPart?: string; ownRepeat?: boolean } = {},
  ): Out<boolean> {
    if (issue.state !== 'watching') return ok(false)
    const history = await s.work.history(issue.id)
    const live = history?.findLast(({ kind }) => kind === 'shipped' || kind === 'released')?.at
    if (live && alertEndedBy(alert.facts, live)) return ok(false)
    const began = ownRepeat ? alertWindowStart(alert.facts) : null
    if (live && began && began < live) return ok(false)
    if (!(await chargeable(s, r, alert, issue))) return ok(false)
    // A light lead's first watch that breaks moves the Issue up instead of going back to that lead.
    const moved = await moveUpIfDue({ work: s.work }, deps, {
      issueId: issue.id,
      regressedWatch: issue.watch,
      detail,
    })
    if (!moved.ok) return moved
    if (moved.value?.result === 'applied') return ok(true)
    const regressed = await recordIn(s.work, deps, {
      issueId: issue.id,
      key: keyOf('regressed', 'signal', r.signal.source, alert.subject, alert.event, ...(keyPart ? [keyPart] : [])),
      event: { kind: 'regressed', payload: { watch: issue.watch, detail }, actor: 'factory' },
    })
    if (!regressed.ok) return regressed
    return ok(regressed.value.result === 'applied')
  }

  /**
   * A new alert that files its own Issue while other Issues of its repo are watched: the change may have broken it, so each
   * watched Issue it is `chargeable` to goes back to its lead with the alert's text. The incident Issue is filed as usual.
   */
  async function regressWatched(s: Stores, r: Received, alert: Alert): Out<void> {
    // Two downs of one repo at once would read a watched Issue at one version and the second write would conflict.
    await s.intake.lock(`repo:${r.signal.repo}`)
    for (const id of await s.intake.watchedIn(r.signal.repo as string)) {
      const issue = await loadIssue(s.work, id)
      if (!issue) continue
      const recorded = await regressIfWatching(s, r, alert, issue, noteText(r), { keyPart: issue.id })
      if (!recorded.ok) return recorded
    }
    return ok(undefined)
  }

  async function amendOpen(s: Stores, r: Received, alert: Alert, issue: Issue, subject: SubjectRow): Out<Triaged> {
    const now = clock.now()
    const evKey = eventKeyOf(r) as Key
    const regression = await regressIfWatching(s, r, alert, issue, noteText(r), { ownRepeat: true })
    if (!regression.ok) return regression
    const recorded = regression.value
    const detail: Triaged['detail'] = recorded ? 'regression' : 'repeat'
    // A repeat raises the subject's count; the lead hears of the first one, then at most once an hour, with the count.
    const count = subject.repeats + 1
    const noteDue = !recorded && (!subject.notedAt || now.getTime() - subject.notedAt.getTime() >= REPEAT_NOTE_MS)
    if (noteDue) {
      const noted = await note(
        s,
        issue.id,
        keyOf('noted', 'signal', r.signal.source, alert.subject, alert.event),
        r,
        `down again (${count} ${count === 1 ? 'repeat' : 'repeats'} since it was filed)`,
      )
      if (!noted.ok) return noted
    }
    await s.intake.touchSubject(subject.id, { at: now, upAt: null, repeat: true, ...(noteDue ? { notedAt: now } : {}) })
    if (subject.groupKey) await s.intake.touchIncident(issue.id, now)
    const signal = await store(s, r, evKey, 'amended', issue.id)
    return ok(triaged('amended', detail, issue.id, signal))
  }

  /** Another alert on an open Issue: of its host's incident, of its workflow, or one triage found related. */
  async function join(
    s: Stores,
    r: Received,
    alert: Alert,
    issue: Issue,
    how: { host: string | null; workflow: string | null; sibling?: boolean; stateKey?: Key | null },
  ): Out<Triaged> {
    const now = clock.now()
    const groupKey = how.host
    const stateKey = how.stateKey === undefined ? eventKeyOf(r) : how.stateKey
    // The lead needs the other check's own page: its name is in the title, the link is not.
    const lead = how.sibling
      ? `another check of the same workflow failed${r.signal.link ? ` (${r.signal.link})` : ''}`
      : groupKey
        ? 'joins this incident'
        : 'a related alert'
    // A newer run red while the change is watched is the same regression a repeat of the first check would be.
    const regression = how.sibling ? await regressIfWatching(s, r, alert, issue, noteText(r, lead)) : ok(false)
    if (!regression.ok) return regression
    if (!regression.value) {
      const noted = await note(
        s,
        issue.id,
        keyOf('noted', 'signal', r.signal.source, alert.subject, alert.event),
        r,
        lead,
      )
      if (!noted.ok) return noted
    }
    await s.intake.insertSubject({
      source: r.signal.source,
      subject: alert.subject,
      fingerprint: null,
      issueId: issue.id,
      groupKey: groupKey ?? how.workflow,
      filedAt: now,
      lastSeen: now,
      repeats: 0,
      upAt: null,
      writeback: false,
      admitted: null,
    })
    if (!groupKey) {
      const matched = await store(s, r, stateKey, 'amended', issue.id)
      return ok(triaged('amended', regression.value ? 'regression' : 'matched', issue.id, matched))
    }
    await s.intake.touchIncident(issue.id, now)
    const signal = await store(s, r, stateKey, 'incident', issue.id)
    return ok(triaged('incident', 'joined', issue.id, signal))
  }

  async function fileNew(
    s: Stores,
    r: Received,
    filedKey: Key,
    options: {
      groupKey: string | null
      workflowKey?: string | null
      writeback?: boolean
      admitted?: string | null
      stateKey?: Key | null
      /** the loop whose finding it is: kept on the `filed` event for the queue order */
      loop?: string
      /** the Issue whose lead signalled this: the new Issue `follows` it and joins its plan */
      follows?: Issue | null
      /** the plan the finding's loop files into */
      plan?: string
      /** who files it, when the loop acts under its own actor */
      actor?: Actor
      /** the kind its finding states */
      kind?: 'incident'
      /** no lead is admitted before it */
      notBefore?: Date | null
    },
  ): Out<Triaged> {
    const now = clock.now()
    const { signal } = r
    const filed = await fileIn(s.work, deps, {
      key: filedKey,
      event: {
        kind: 'filed',
        payload: {
          repo: signal.repo as string,
          title: signal.title,
          ...(signal.name ? { name: signal.name } : {}),
          kind: options.kind ?? issueKindOf(r),
          origin: signal.origin,
          filer: { source: signal.source },
          ...(options.notBefore ? { notBefore: options.notBefore.toISOString() } : {}),
          ...(options.loop ? { loop: options.loop } : {}),
          ...(options.follows?.plan ? { plan: options.follows.plan } : {}),
          ...(options.plan ? { plan: options.plan } : {}),
        },
        actor: options.actor ?? actorOf(r),
      },
    })
    if (!filed.ok) return filed
    const issue = filed.value.issue
    if (filed.value.result === 'replayed') return ok(triaged('filed', 'replayed', issue.id))
    // `follows` annotates and never holds, so it takes no cycle check.
    if (options.follows) {
      await s.planning.addEdge({
        issue: issue.id,
        after: options.follows.id,
        kind: 'follows',
        source: 'signal',
        actor: 'lead',
        key: '',
        at: now,
      })
    }
    const stored = await store(
      s,
      r,
      options.stateKey === undefined ? eventKeyOf(r) : options.stateKey,
      'filed',
      issue.id,
    )
    if (r.alert) {
      await s.intake.insertSubject({
        source: signal.source,
        subject: r.alert.subject,
        fingerprint: r.alert.status === 'event' ? signal.fingerprint : null,
        issueId: issue.id,
        groupKey: options.groupKey ?? options.workflowKey ?? null,
        filedAt: now,
        lastSeen: now,
        repeats: 0,
        upAt: null,
        writeback: options.writeback ?? false,
        admitted: options.admitted ?? null,
      })
    }
    if (options.groupKey) {
      await s.intake.insertIncident({ issueId: issue.id, groupKey: options.groupKey, openedAt: now, lastAlertAt: now })
    }
    return ok(triaged('filed', 'new', issue.id, stored))
  }

  /** The project's own heal rule, else the grace of the alert's route: a `down` that waits for its `up` before it files. */
  async function graceRuleOf(
    s: Stores,
    info: RepoSignals,
    source: string,
    monitor: string,
    viaRoute: boolean,
  ): Promise<HealRule | undefined> {
    const when = `${source}.down`
    const own = info.heal.find((h) => h.when === when)
    if (own || !viaRoute) return own
    const route = await s.intake.routeFor(source, monitor)
    if (!route || route.graceMs <= 0) return undefined
    return { when, graceMs: route.graceMs, runbook: null, max: 1 }
  }

  async function downIn(
    s: Stores,
    r: Received,
    alert: Alert,
    ctx: {
      info: RepoSignals
      topology: Topology
      heal?: unknown
      decision?: Decision
      /** the alert was down before its route existed: it waited already, so the route's grace does not start over */
      waited?: boolean
      /** the heal pass files the firing a quiet held: its event is stored already, and it waited a day */
      quietOver?: boolean
      /** the project the last closing note names as owner of the cause (`causeOwner`) */
      causeOwner?: RepoSignals | null
      /** the subject's own record, read before this transaction (`evidenceOf`) */
      evidence?: Evidence
    },
  ): Out<Triaged> {
    const now = clock.now()
    const { signal } = r
    const evKey = eventKeyOf(r) as Key
    if (!ctx.quietOver) {
      const prior = await s.intake.signalByKey(evKey)
      if (prior) return ok(replayedOf(prior))
      if (await s.intake.seen(evKey)) return ok(dropped('replayed', 'this event already settled'))
    }

    const latest = await s.intake.latestSubject(signal.source, alert.subject)
    const before = latest ? await loadIssue(s.work, latest.issueId) : null
    // What a quiet held is answered by an open Issue or an `up`; a ship without one leaves it still firing.
    if (ctx.quietOver && (isOpen(before) || latest?.upAt !== null))
      return ok(dropped('repeat', 'an open Issue or an up answered it since the quiet began'))
    if (latest && isOpen(before)) return amendOpen(s, r, alert, before, latest)
    // An alert that never reported up since its last Issue was filed is the same one still firing: that Issue closing did not
    // clear it.
    const stillFiring = latest?.upAt === null

    // Its Issue closed without a change less than a day ago: nothing files until the day is over or it reports up,
    // unless the closing note names another project as owner of the cause: the alert moves there.
    let moved: RepoSignals | null = null
    if (latest && before && stillFiring) {
      const until = quietUntil(before, now)
      if (until) {
        moved = await movesTo(s, signal.source, alert.subject, before, ctx.causeOwner ?? null)
        if (!moved) return stayQuiet(s, r, alert, latest, { issue: before, until })
      }
    }
    // The quiet is over: a firing it still holds is this one's to answer.
    if ((await s.intake.pendingOf(signal.source, alert.subject))?.rule.when === QUIET_RULE) {
      await s.intake.deletePending(signal.source, alert.subject)
    }

    // A moved alert is the other project's own: no incident, workflow or triage answer of the first repo takes it, and
    // no heal rule of the first repo runs.
    // A held move files after its grace, which may end after the quiet did: it is still the move it was held as.
    const heldMove =
      ctx.heal !== undefined && before && stillFiring && closedWithoutChange(before) && signal.repo !== before.repo
    if (heldMove && signal.repo === ctx.causeOwner?.repo) moved = ctx.causeOwner
    const info = moved ?? ctx.info
    const firing: Received = moved ? { ...r, signal: { ...signal, repo: moved.repo } } : r
    const groupKey = moved ? null : groupOf(ctx.topology, r, signal.repo as string, info)
    const workflowKey = moved ? null : workflowGroupOf(alert)
    const stateKey = ctx.quietOver ? null : evKey
    if (groupKey) {
      // Alerts on one host are serialized: two at once must see each other's incident, never open two.
      await s.intake.lock(`group:${groupKey}`)
      const issue = await joinableIncident(s, groupKey, now, settings.incidentWindowMs)
      if (issue) return join(s, r, alert, issue, { host: groupKey, workflow: workflowKey })
    }
    if (workflowKey) {
      // One red run is one fault, however many of its checks say so: no grace and no window, only the Issue being open.
      await s.intake.lock(`group:${workflowKey}`)
      const issue = await openOfWorkflow(s, signal.source, workflowKey)
      if (issue) return join(s, r, alert, issue, { host: null, workflow: workflowKey, sibling: true, stateKey })
    }

    if (!moved && ctx.decision?.amend) {
      const issue = await loadIssue(s.work, ctx.decision.amend)
      if (isOpen(issue)) return join(s, r, alert, issue, { host: groupKey, workflow: workflowKey })
    }

    const rule =
      ctx.heal === undefined && !ctx.quietOver
        ? await graceRuleOf(s, info, signal.source, monitorOf(alert), !ctx.waited)
        : undefined
    if (rule) {
      if (!(await s.intake.pendingOf(signal.source, alert.subject))) {
        await s.intake.insertPending({
          source: signal.source,
          subject: alert.subject,
          repo: firing.signal.repo as string,
          received: firing,
          rule,
          openedAt: now,
          dueAt: new Date(now.getTime() + rule.graceMs),
          attempts: 0,
          results: [],
        })
      }
      return ok(
        triaged(
          'held',
          'settling',
          null,
          null,
          `waiting ${Math.round(rule.graceMs / 1000)} s for ${signal.source} to come back`,
        ),
      )
    }

    // the heal pass's facts are stored under the key `settle`, the name rows already carry
    const withHeal: Received =
      ctx.heal === undefined
        ? firing
        : { ...firing, alert: { ...alert, facts: { details: alert.facts, settle: ctx.heal } } }
    const stillRed =
      latest && before && stillFiring && closedWithoutChange(before)
        ? await afterQuiet(s, withHeal, withHeal.alert as Alert, latest, before)
        : withHeal
    const retitled = await retuned(s, stillRed, stillRed.alert as Alert, ctx.causeOwner ?? null)
    const told = didNotHold(retitled, ctx.evidence ?? null, now)
    const filing = evidenced(told, alert.facts, ctx.evidence ?? null, ctx.quietOver ? null : now)
    // It fired before any change now watched, so a moved alert proves nothing against one.
    if (!moved) {
      const watched = await regressWatched(s, r, alert)
      if (!watched.ok) return watched
    }
    return fileNew(s, filing, keyOf('filed', 'signal', signal.source, alert.subject, alert.event), {
      // an Issue moved to the cause's repo is no incident of this host
      groupKey: filing.signal.repo === firing.signal.repo ? groupKey : null,
      workflowKey,
      ...(ctx.quietOver ? { stateKey: null } : {}),
    })
  }

  async function upIn(s: Stores, r: Received, alert: Alert): Out<Triaged> {
    const now = clock.now()
    const { signal } = r
    const evKey = eventKeyOf(r) as Key
    const prior = await s.intake.signalByKey(evKey)
    if (prior) return ok(replayedOf(prior))
    if (await s.intake.seen(evKey)) return ok(dropped('replayed', 'this event already settled'))

    const latest = await s.intake.latestSubject(signal.source, alert.subject)
    const issue = latest ? await loadIssue(s.work, latest.issueId) : null
    if (latest && isOpen(issue)) {
      // The same lock as a join: an up that checks "every alert is up" must not miss an alert joining at that moment.
      if (latest.groupKey) await s.intake.lock(`group:${latest.groupKey}`)
      await s.intake.touchSubject(latest.id, { at: now, upAt: now })
      const all = await s.intake.subjectsOfIssue(issue.id)
      const everyUp = all.every((subject) => subject.id === latest.id || subject.upAt !== null)
      const queued = issue.state === 'settling' || issue.state === 'queued'
      // Only an Issue an alert filed is healed by its recovery: one filed as work, which an alert joined, stays open.
      const history = everyUp && queued ? ((await s.work.history(issue.id)) ?? []) : []
      if (everyUp && queued && filedByAlert(history, all)) {
        // No lead has started: nothing is left to do, and the machine closes it as healed. After one, it refuses.
        // A reopened Issue may heal again, so the key counts the reopenings.
        const reopens = history.filter((record) => record.kind === 'reopened').length
        const healed = await recordIn(s.work, deps, {
          issueId: issue.id,
          key: keyOf('closed', 'signal', issue.id, 'healed', ...(reopens > 0 ? [reopens] : [])),
          event: {
            kind: 'closed',
            payload: {
              attempt: null,
              outcome: 'healed',
              reason: `${signal.source} is up again: ${signal.title}`,
              cause: 'recovered before a lead looked',
            },
            actor: 'factory',
          },
        })
        if (!healed.ok) return healed
        if (healed.value.result === 'applied') {
          const stored = await store(s, r, evKey, 'amended', issue.id)
          return ok(triaged('amended', 'healed', issue.id, stored))
        }
      }
      // Only a subject a down filed or joined is still down: a request's own subject, or an event subject of GitHub, has no down to recover from.
      const alerted = new Set((await s.intake.alertFacts(issue.id)).map((alert) => alert.subject))
      const stillDown = all.filter(
        (subject) => subject.id !== latest.id && subject.upAt === null && alerted.has(subject.subject),
      )
      const noted = await note(
        s,
        issue.id,
        keyOf('noted', 'signal', signal.source, alert.subject, alert.event),
        r,
        stillDown.length === 0
          ? 'up again'
          : `up again, still down on this Issue: ${stillDown.map((subject) => subject.subject).join(', ')}`,
        stillDown.length === 0 ? 'recovered' : 'partial',
      )
      if (!noted.ok) return noted
      const stored = await store(s, r, evKey, 'amended', issue.id)
      return ok(triaged('amended', 'matched', issue.id, stored))
    }

    // The Issue closed before the alert did: record the up, so the next `down` is a new firing.
    if (latest?.upAt === null) await s.intake.touchSubject(latest.id, { at: now, upAt: now })

    const pending = await s.intake.deletePending(signal.source, alert.subject)
    if (pending) {
      // The `down` that was waiting is settled too: its late retry opens no second row.
      const waiting = eventKeyOf(pending.received)
      await s.intake.remember([evKey, ...(waiting ? [waiting] : [])], now)
      return ok(dropped('healed', 'it came back up while settling; nothing filed'))
    }
    return ok(dropped('quiet', 'it is up and nothing of it is open'))
  }

  return { downIn, upIn, fileNew, causeOwner }
}

export type Alerts = ReturnType<typeof createAlerts>
