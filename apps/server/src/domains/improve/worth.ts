/**
 * Six fixed rules that find what is worth an act, from facts the app reads once a day, and how an insight lives: one open
 * per rule and product, ended when it is no longer true or acted on, held off after "not useful" until its figure is half
 * as bad again. No rule acts by itself and no model is asked. In every insight a higher figure is worse.
 */

import { type InsightEnd, type InsightRule, REDONE_DAYS, dayWords } from '@software-factory/contract'

const DAY_MS = 86_400_000

const NOT_LIVE_CHANGES = 50
const NOT_LIVE_DAYS = 14
export const CAUSE_DAYS = 30
const CAUSE_TIMES = 5
const REDONE_CHANGES = 30
const REDONE_TIMES = 2
export const FINDER_DAYS = 90
const FINDER_FINDINGS = 20
const DISMISSED_AGAIN = 1.5

export interface WorthFacts {
  /** one repo of a product: the shipped changes its users do not have and when the oldest shipped; `behind` null: not known; `unread`: its public ref could not be read this time */
  live: readonly { product: string; repo: string; behind: number | null; waitingSince: Date | null; unread: boolean }[]
  /** one paused product: the changes shipped since the pause, security fixes aside */
  paused: readonly { product: string; since: Date; changed: number }[]
  /** one measurement of a plan with a decision that is missed, or past its date with no figure */
  decisions: readonly { product: string; plan: string; title: string; why: 'missed' | 'due'; date: string }[]
  /** one need that reached the owner, counted over `CAUSE_DAYS` days */
  causes: readonly { product: string; summary: string; episodes: number }[]
  /** the shipped changes of `REDONE_DAYS` days whose 72 hours have passed, and those another fix followed */
  redone: readonly { product: string; due: number; followed: number }[]
  /** one finder's findings of `FINDER_DAYS` days with a verdict; `mutedUntil`: its own rule has muted it */
  finders: readonly { product: string; finder: string; judged: number; moved: number; mutedUntil: Date | null }[]
}

export interface Candidate {
  rule: InsightRule
  product: string
  claim: string
  figure: number
  unit: string
  window: string
  counted: string
  couldBeWrong: string
  act: string
  nextReading: string
  done: string | null
}

export interface Findings {
  candidates: Candidate[]
  /** rule and product whose facts could not be read: an open insight of theirs is neither confirmed nor ended */
  unknown: { rule: InsightRule; product: string }[]
}

export const keyOf = (one: { rule: string; product: string }): string => `${one.rule}\u0000${one.product}`

const day = (at: Date): string => at.toISOString().slice(0, 10)

const byProduct = <T extends { product: string }>(rows: readonly T[]): [string, T[]][] => {
  const out = new Map<string, T[]>()
  for (const row of rows) out.set(row.product, [...(out.get(row.product) ?? []), row])
  return [...out]
}

/** The worst of a product's rows by `score`, ties by `name`. */
const worst = <T>(rows: readonly T[], score: (row: T) => number, name: (row: T) => string): T | undefined =>
  rows.toSorted((a, b) => score(b) - score(a) || name(a).localeCompare(name(b)))[0]

function notLive(facts: WorthFacts, now: Date, next: string): Findings {
  const candidates: Candidate[] = []
  const unknown: Findings['unknown'] = []
  for (const [product, repos] of byProduct(facts.live)) {
    const waiting = repos.filter((repo) => (repo.behind ?? 0) > 0)
    const total = waiting.reduce((sum, repo) => sum + (repo.behind ?? 0), 0)
    const oldest = waiting.flatMap((repo) => repo.waitingSince?.getTime() ?? []).toSorted((a, b) => a - b)[0]
    const stale = oldest !== undefined && now.getTime() - oldest >= NOT_LIVE_DAYS * DAY_MS
    if (total < NOT_LIVE_CHANGES && !stale) {
      if (repos.some((repo) => repo.unread)) unknown.push({ rule: 'not-live', product })
      continue
    }
    candidates.push({
      rule: 'not-live',
      product,
      claim: `${total} shipped ${total === 1 ? 'change' : 'changes'} of ${product} ${total === 1 ? 'is' : 'are'} not live for its users.`,
      figure: total,
      unit: 'changes',
      window: oldest === undefined ? 'now' : `waiting since ${day(new Date(oldest))}`,
      counted: `Shipped changes that deploy something and are not in what the users have, per repo (read products-live), library bumps aside. Counts from ${NOT_LIVE_CHANGES} changes, or one that has waited ${NOT_LIVE_DAYS} days.`,
      couldBeWrong:
        'A repo whose public ref is wrong or not stated reads behind; a repo that cannot be read is left out.',
      act: `Release what waits in ${product}.`,
      nextReading: next,
      done: null,
    })
  }
  return { candidates, unknown }
}

function pausedChanging(facts: WorthFacts, next: string): Candidate[] {
  return facts.paused
    .filter((one) => one.changed > 0)
    .map((one) => ({
      rule: 'paused-changing' as const,
      product: one.product,
      claim: `${one.product} is paused and ${one.changed} ${one.changed === 1 ? 'change' : 'changes'} shipped there since.`,
      figure: one.changed,
      unit: 'changes',
      window: `since ${dayWords(one.since)}`,
      counted: 'Issues of the paused product that shipped a commit after the pause, security fixes aside.',
      couldBeWrong: 'Work already under way when the pause began finishes by design.',
      act: 'Stop all work there.',
      nextReading: next,
      done: `Held since ${dayWords(one.since)}: nothing but security fixes starts there.`,
    }))
}

function decisionDue(facts: WorthFacts, next: string): Candidate[] {
  return byProduct(facts.decisions).flatMap(([product, rows]) => {
    // the longest waiting first
    const first = rows.toSorted((a, b) => a.date.localeCompare(b.date) || a.plan.localeCompare(b.plan))[0]
    if (!first) return []
    const missed = rows.filter((row) => row.why === 'missed').length
    return [
      {
        rule: 'decision-due' as const,
        product,
        claim:
          rows.length === 1
            ? `1 figure of a decision on ${product} is missed or due, of "${first.title}".`
            : `${rows.length} figures of decisions on ${product} are missed or due, the oldest of "${first.title}".`,
        figure: rows.length,
        unit: 'figures',
        window: `since ${first.date}`,
        counted: `Measurement rows of plans with a decision (read decision-results): ${missed} missed, ${rows.length - missed} past their date with no figure.`,
        couldBeWrong: "A date comes from the row's needs and date gates; a reading written only as prose is not seen.",
        act: `Show me what came of "${first.title}".`,
        nextReading: next,
        done: null,
      },
    ]
  })
}

function needAgain(facts: WorthFacts, next: string): Candidate[] {
  return byProduct(facts.causes).flatMap(([product, causes]) => {
    const top = worst(
      causes.filter((cause) => cause.episodes >= CAUSE_TIMES),
      (cause) => cause.episodes,
      (cause) => cause.summary,
    )
    if (!top) return []
    return [
      {
        rule: 'need-again' as const,
        product,
        claim: `One need of ${product} reached you ${top.episodes} times: ${top.summary}`,
        figure: top.episodes,
        unit: 'times',
        window: `${CAUSE_DAYS} days`,
        counted: 'Errands of one shape that reached you; raises within an hour of each other count once.',
        couldBeWrong: "The grouping reads the ask's words: two needs that sound alike count as one.",
        act: 'Remove the cause of it.',
        nextReading: next,
        done: null,
      },
    ]
  })
}

function redone(facts: WorthFacts, next: string): Candidate[] {
  const all = facts.redone.reduce((sum, row) => ({ due: sum.due + row.due, followed: sum.followed + row.followed }), {
    due: 0,
    followed: 0,
  })
  return facts.redone.flatMap((row) => {
    const restDue = all.due - row.due
    if (row.due < REDONE_CHANGES || restDue === 0 || row.followed === 0) return []
    const share = row.followed / row.due
    const rest = (all.followed - row.followed) / restDue
    if (share < REDONE_TIMES * rest) return []
    return [
      {
        rule: 'redone' as const,
        product: row.product,
        claim: `${row.followed} of ${row.due} changes of ${row.product} had to be done twice, ${percent(share)} against ${percent(rest)} elsewhere.`,
        figure: share,
        unit: 'share',
        window: `${REDONE_DAYS} days`,
        counted:
          'Shipped changes whose lines a later fix or revert of another Issue changed within 72 hours (read fix-follow).',
        couldBeWrong: 'A fix that builds on a change counts like one that repairs it.',
        act: `Find out why work on ${row.product} is done twice.`,
        nextReading: next,
        done: null,
      },
    ]
  })
}

const percent = (share: number): string => `${Math.round(share * 100)}%`

function finderNoise(facts: WorthFacts, next: string): Candidate[] {
  return byProduct(facts.finders).flatMap(([product, finders]) => {
    const noisy = finders.filter((one) => one.judged >= FINDER_FINDINGS && one.moved * 10 < one.judged)
    const top = worst(
      noisy,
      (one) => one.judged - one.moved,
      (one) => one.finder,
    )
    if (!top) return []
    return [
      {
        rule: 'finder-noise' as const,
        product,
        claim: `Of ${top.judged} findings of ${top.finder} on ${product}, ${top.moved} moved their figure.`,
        figure: top.judged - top.moved,
        unit: 'findings that moved nothing',
        window: `${FINDER_DAYS} days`,
        counted: `The finder's Issues with a verdict; counts from ${FINDER_FINDINGS} of them with under a tenth moved.`,
        couldBeWrong: `An unmeasured Issue counts as not moved.${noisy.length > 1 ? ` ${noisy.length - 1} more finders there are as bad.` : ''}`,
        act: `Mute ${top.finder}.`,
        nextReading: next,
        done: top.mutedUntil ? `Muted until ${dayWords(top.mutedUntil)} by its own rule.` : null,
      },
    ]
  })
}

/** What the six rules find in `facts` at `now`. */
export function findings(facts: WorthFacts, now: Date): Findings {
  const next = day(new Date(now.getTime() + DAY_MS))
  const live = notLive(facts, now, next)
  return {
    candidates: [
      ...live.candidates,
      ...pausedChanging(facts, next),
      ...decisionDue(facts, next),
      ...needAgain(facts, next),
      ...redone(facts, next),
      ...finderNoise(facts, next),
    ],
    unknown: live.unknown,
  }
}

export interface StandingInsight {
  id: number
  rule: InsightRule
  product: string
  figure: number
  done: string | null
}

export interface InsightPlan {
  open: Candidate[]
  still: { id: number; candidate: Candidate }[]
  end: { id: number; how: InsightEnd }[]
}

/** The figure that brings a dismissed insight back. A share ends at 1, so it needs no more than all of them. */
const againAt = ({ unit }: Candidate, dismissed: number): number =>
  unit === 'share' && dismissed < 1 ? Math.min(dismissed * DISMISSED_AGAIN, 1) : dismissed * DISMISSED_AGAIN

/**
 * What one pass writes: `standing` is the open insights, `dismissed` the figure at which each rule and product was last
 * called not useful (absent: never, or its newest ended insight ended otherwise).
 */
export function planInsights(
  found: Findings,
  standing: readonly StandingInsight[],
  dismissed: ReadonlyMap<string, number>,
): InsightPlan {
  const open = new Map(standing.map((one) => [keyOf(one), one]))
  const plan: InsightPlan = { open: [], still: [], end: [] }
  const seen = new Set<string>()
  for (const candidate of found.candidates) {
    const key = keyOf(candidate)
    seen.add(key)
    const before = open.get(key)
    if (before) plan.still.push({ id: before.id, candidate })
    else {
      const at = dismissed.get(key)
      if (at === undefined || candidate.figure >= againAt(candidate, at)) plan.open.push(candidate)
    }
  }
  for (const one of found.unknown) seen.add(keyOf(one))
  for (const one of standing)
    if (!seen.has(keyOf(one))) {
      // a paused product's insight reads as held all along: it ends only when the pause is lifted, which acts on nothing
      const acted = one.done !== null && one.rule !== 'paused-changing'
      plan.end.push({ id: one.id, how: acted ? 'acted' : 'no longer true' })
    }
  return plan
}
