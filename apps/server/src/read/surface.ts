import { createHash } from 'node:crypto'
import type {
  ReadAsk,
  ReadHealthLine,
  ReadIssueCard,
  ReadIssueDetail,
  ReadOverview,
  ReadSessionCard,
} from '@software-factory/contract'

/**
 * What a surface (the read token: voice or chat, whose input goes to models) may read. Pure functions over bodies already
 * built: anything marked `visible` (a work repo's) loses its text and keeps its shape, ids, states, counts and times.
 */

const HIDDEN = 'Text of a work repository is not shown.'
const SESSION_WORDS = 'Session of a work repository.'
const ITEM_WORDS = 'Item of a work repository.'
const QUESTION_WORDS = 'A question in a work repository.'

export function redactIssueCard<T extends ReadIssueCard>(card: T): T {
  if (!card.visible) return card
  return {
    ...card,
    filedTitle: `Issue #${card.id}`,
    title: `Issue #${card.id}`,
    short: `Issue #${card.id}`,
    summary: HIDDEN,
    about: HIDDEN,
    repo: 'visible',
    repoName: 'visible',
    // a work repo's filer reason and lane name its work: the read token never gets them
    lane: null,
    waitCause: undefined,
    seat: card.seat ? { ...card.seat, why: null } : null,
  }
}

export function redactSessionCard(card: ReadSessionCard): ReadSessionCard {
  if (!card.visible) return card
  return {
    ...card,
    title: SESSION_WORDS,
    short: SESSION_WORDS,
    summary: SESSION_WORDS,
    repo: null,
    transcriptPath: null,
    terminal: null,
    address: null,
    tab: null,
  }
}

export function redactIssueDetail({ facts: _facts, ...detail }: ReadIssueDetail): ReadIssueDetail {
  const sessions = detail.sessions.map(redactSessionCard)
  // A filer's folder and a plan's project may be a work repo's name, whatever repo the Issue is in: the read token never gets either.
  if (!detail.visible)
    return { ...detail, why: null, filer: null, plan: null, planName: undefined, orderedBy: null, sessions }
  return {
    ...redactIssueCard(detail),
    atOwner: { ...detail.atOwner, questions: [] },
    why: null,
    filer: null,
    plan: null,
    planName: undefined,
    orderedBy: null,
    timeline: detail.timeline.map((line) => ({ ...line, text: line.kind })),
    evidence: detail.evidence.map((e) => ({ ...e, link: null, note: null })),
    asks: detail.asks.map((a) => ({
      ...a,
      question: QUESTION_WORDS,
      options: [],
      default: null,
      answer: null,
      recommendation: '',
      checked: '',
      under: undefined,
    })),
    triage: detail.triage.map((t) => ({ ...t, title: HIDDEN, text: '', link: null, source: '' })),
    notes: detail.notes.map((n) => ({ ...n, text: '' })),
    artifacts: detail.artifacts.map((a) => ({ ...a, title: ITEM_WORDS })),
    errands: detail.errands.map((e) => ({ ...e, summary: ITEM_WORDS, checkNote: null })),
    ...(detail.ownerGates
      ? {
          ownerGates: detail.ownerGates.map((g) => ({
            ...g,
            question: QUESTION_WORDS,
            default: null,
            answer: null,
            note: null,
          })),
        }
      : {}),
    shipping: detail.shipping.map((s) => ({
      ...s,
      sentence: undefined,
      detail: s.detail === null ? null : '',
      commits: [],
      review: { ...s.review, note: null },
      acceptance: s.acceptance?.map((a) => ({ ...a, text: '' })) ?? null,
      decided: [],
      idea: [],
      checks: s.checks.map((c) => ({ ...c, summary: '' })),
    })),
    shown: null,
    sessions,
  }
}

const opaqueId = (id: string): string => `redacted:${createHash('sha256').update(id).digest('hex').slice(0, 12)}`

export function redactAsk(ask: ReadAsk): ReadAsk {
  if (!ask.visible) return ask
  return { ...ask, id: opaqueId(ask.id), text: '', short: ITEM_WORDS, summary: ITEM_WORDS, repo: null, session: null }
}

export function redactHealth(line: ReadHealthLine): ReadHealthLine {
  if (!line.visible) return line
  return { ...line, id: opaqueId(line.id), text: '', short: ITEM_WORDS, summary: ITEM_WORDS, repo: null }
}

export function redactOverview(overview: ReadOverview): ReadOverview {
  return {
    ...overview,
    asks: overview.asks.map(redactAsk),
    humanQueue: overview.humanQueue.map(redactAsk),
    health: overview.health.map(redactHealth),
    issues: overview.issues.map(redactIssueCard),
  }
}
