import type { Page } from '@playwright/test'
import type { ShotAnswer } from './shot-answers.ts'
import { PlanRoadmapModel } from '@software-factory/contract'

const DAY = 86_400_000

/** The UTC day `back` days before `now`, as the read writes it. */
const dayOf = (now: number, back: number): string => new Date(now - back * DAY).toISOString().slice(0, 10)

const closes = (now: number, byBack: Record<number, number>): { day: string; rows: number }[] =>
  Array.from({ length: 14 }, (_, at) => ({ day: dayOf(now, 13 - at), rows: byBack[13 - at] ?? 0 }))

/** Where each plan stands: the page draws the older fields, the contract asks for it. */
const stands = { state: 'building', holder: null, since: null, until: null, sentence: 'Work is under way.' }
const over = { ...stands, state: 'over', sentence: 'Finished.' }
const endsIn = (now: number, days: number) => ({
  endsAt: new Date(now + days * DAY).toISOString(),
  hoursLeft: days * 24,
  by: 'pace' as const,
  why: null,
})

const emptyCard = { verdict: 'not_measured', figures: [], notReached: [], elsewhere: [], left: [] }
/** A closing card with something in each part. */
const fullCard = {
  verdict: 'missed',
  figures: [
    { figure: 'Median search time', before: '2.4 s', target: '1 s', now: '0.8 s', verdict: 'met' },
    { figure: 'Searches with no result', before: '12 %', target: '5 %', now: '9 %', verdict: 'missed' },
  ],
  notReached: [
    {
      title: 'Apply the new ranking to old documents',
      short: 'Apply the new ranking to old documents',
      why: 'cancelled',
      reason: 'the index is rebuilt next quarter',
    },
  ],
  elsewhere: [
    {
      issue: 'issue_101',
      title: 'Search also finds archived documents',
      short: 'Search also finds archived documents',
    },
  ],
  left: [{ kind: 'errand', issue: 'issue_101', text: 'Approve the larger search index' }],
}

const plan = (
  over: {
    rows: { done: number; inWork: number; waiting: number; held: number; total: number }
    title?: string
  } & Record<string, unknown>,
) => ({
  name: over.title,
  now: stands,
  about: [],
  unknownAbout: [],
  outcome: null,
  phase: 'building',
  built: over.rows.done,
  buildTotal: over.rows.total,
  // one step a row, shipped first, as the live read sends them
  steps: Array.from({ length: over.rows.total }, (_, i) => ({
    key: `row-${i + 1}`,
    issue: null,
    title: `Step ${i + 1}`,
    kind: i < over.rows.done ? 'shipped' : i < over.rows.done + over.rows.inWork ? 'at_work' : 'cannot_yet',
  })),
  atOnce: 0,
  proofDate: null,
  measures: [],
  chunks: [],
  closed: [],
  end: { endsAt: null, hoursLeft: null, by: 'unknown' as const, why: 'Paused' },
  next: '1 at work, the last one',
  pending: null,
  marks: [],
  initiative: null,
  documents: [],
  documentCount: 0,
  ...over,
})

/**
 * The read of `GET /v1/plan-roadmap` as the live factory answers it, fixed: the seeded world has no plan folder (the chain
 * fixtures of other files count every plan row), so the roadmap's shapes come from here. Four plans in two products: one
 * building with two chunks and the days it shipped on, one that waits on an owner gate and a dated read, one paused, one
 * with a title as long as a sentence; two more plans folded.
 */
export const roadmapOf = (now: number) => ({
  at: new Date(now).toISOString(),
  doneRecently: 3,
  planned: [
    { project: 'alpha', rows: 3 },
    { project: 'quartz', rows: 2 },
  ],
  recent: [
    {
      plan: 'alpha/search',
      product: 'alpha',
      name: 'Search',
      outcome: 'Search answers in one step.',
      now: over,
      card: fullCard,
      shipped: 12,
      built: 10,
      total: 10,
      at: new Date(now - 2 * DAY).toISOString(),
      documents: [],
      documentCount: 0,
      initiative: null,
    },
    {
      plan: 'beta/alerts',
      product: 'beta',
      name: 'Alerts',
      outcome: null,
      now: over,
      card: emptyCard,
      shipped: 4,
      built: 4,
      total: 4,
      at: new Date(now - 5 * DAY).toISOString(),
      documents: [],
      documentCount: 0,
      initiative: null,
    },
    {
      plan: 'alpha/sso',
      product: 'alpha',
      name: 'Single sign-on',
      outcome: null,
      now: over,
      card: emptyCard,
      shipped: 9,
      built: 9,
      total: 9,
      at: new Date(now - 9 * DAY).toISOString(),
      documents: [],
      documentCount: 0,
      initiative: null,
    },
  ],
  later: [
    {
      plan: 'beta/digest',
      product: 'beta',
      name: 'Weekly digest',
      about: ['beta'],
      outcome: 'One mail a week says what changed.',
      now: { ...stands, state: 'later', sentence: 'Not being built yet.' },
      window: null,
      when: 'when the broker is moved',
      after: [],
      releasedBy: 'owner',
      rows: 3,
      initiative: null,
    },
    {
      plan: 'alpha/audit',
      product: 'alpha',
      name: 'Audit log',
      about: ['alpha'],
      outcome: 'Every change names who made it.',
      now: { ...stands, state: 'later', sentence: 'Not being built yet.' },
      window: { from: '2027-07', to: '2027-12' },
      when: null,
      after: ['alpha/launch'],
      releasedBy: 'after',
      rows: 5,
      initiative: 'alpha/trust',
    },
  ],
  initiatives: [
    {
      id: 'alpha/trust',
      name: 'Trusted by teams',
      outcome: 'A team lets the product hold what it cannot lose.',
      window: { from: '2027-07', to: null },
      now: { ...stands, state: 'later', sentence: 'Not being built yet.' },
      built: 0,
      total: 5,
      over: 0,
      overAt: null,
      card: null,
      plans: [{ plan: 'alpha/audit', name: 'Audit log', phase: 'later', state: 'later', built: 0, total: 5 }],
    },
  ],
  entries: [
    plan({
      plan: 'alpha/launch',
      product: 'alpha',
      title: 'Launch the export',
      outcome: 'Customers export their data in one click, with no request to support.',
      state: 'building',
      rows: { done: 5, inWork: 1, waiting: 2, held: 0, total: 8 },
      chunks: [
        { name: 'Schema', done: 3, total: 3 },
        { name: 'Rollout', done: 2, total: 5 },
      ],
      closed: closes(now, { 0: 2, 1: 1, 3: 3, 6: 1 }),
      end: endsIn(now, 4.5),
      documentCount: 3,
      documents: [
        {
          id: 'artifact_launch_1',
          title: 'Export formats: what customers ask for and which two cover them',
          kind: 'report',
          at: new Date(now - 3 * DAY).toISOString(),
          how: 'named',
        },
        {
          id: 'artifact_launch_2',
          title: 'Launch the export',
          kind: 'concept',
          at: new Date(now - 12 * DAY).toISOString(),
          how: 'title',
        },
      ],
    }),
    plan({
      plan: 'alpha/billing',
      product: 'alpha',
      title: 'Billing on the new ledger',
      outcome: 'Every invoice is drawn from the new ledger.',
      phase: 'proving',
      now: { ...stands, state: 'proving', until: new Date(now + 6 * DAY).toISOString(), sentence: 'Measuring.' },
      built: 3,
      buildTotal: 3,
      proofDate: new Date(now + 6 * DAY).toISOString(),
      state: 'waits_on_you',
      rows: { done: 1, inWork: 0, waiting: 3, held: 0, total: 4 },
      chunks: [{ name: 'Ledger', done: 1, total: 4 }],
      end: endsIn(now, 6),
      marks: [
        {
          kind: 'date',
          row: 'bill-ledger-read',
          title: 'Read the ledger after a week',
          short: 'Read the ledger after a week',
          at: new Date(now + 3 * DAY).toISOString(),
          days: null,
          ref: null,
          default: null,
        },
        {
          kind: 'owner',
          row: 'bill-ledger-go',
          title: 'Switch billing to the ledger',
          short: 'Switch billing to the ledger',
          at: new Date(now + 8 * DAY).toISOString(),
          days: null,
          ref: 'Switch billing to the ledger now?',
          default: 'switch',
        },
      ],
    }),
    plan({
      plan: 'beta/migrate',
      product: 'beta',
      title: 'Move the queue to the new broker',
      outcome: 'The queue runs on the new broker.',
      phase: 'paused',
      now: { ...stands, state: 'later', holder: 'you', sentence: 'Paused by you.' },
      state: 'paused',
      rows: { done: 0, inWork: 0, waiting: 2, held: 0, total: 2 },
    }),
    plan({
      plan: 'beta/long',
      product: 'beta',
      title: `A plan whose title is as long as a sentence, ${'unbreakable_'.repeat(6)}`,
      outcome: 'unbreakable_'.repeat(12).slice(0, 140),
      state: 'runs_dry',
      now: { ...stands, state: 'waiting', holder: 'stopped', sentence: 'The rest is stopped.' },
      rows: { done: 0, inWork: 0, waiting: 1, held: 0, total: 1 },
    }),
  ],
  folded: {
    count: 2,
    items: [
      {
        plan: 'alpha/burn-in',
        title: 'Burn-in',
        rows: { done: 4, total: 5 },
        next: new Date(now + 5 * DAY).toISOString(),
      },
      {
        plan: 'beta/reports',
        title: 'Reports',
        rows: { done: 2, total: 3 },
        next: new Date(now + 9 * DAY).toISOString(),
      },
    ],
    next: new Date(now + 5 * DAY).toISOString(),
    plans: ['alpha/burn-in', 'beta/reports'],
  },
})

/** Serves the fixed roadmap to the page. */
export const routePlans = (page: Page) =>
  page.route('**/v1/plan-roadmap', (route) => route.fulfill({ json: roadmapOf(Date.now()) }))

/** Twelve live plans in six products, as the factory holds them: what the tablet's one screen has to take. */
export const manyPlansOf = (now: number) => {
  const model = roadmapOf(now)
  const products = ['argo', 'brain', 'brain', 'brain', 'poker', 'poker', 'shutter', 'factory', 'factory', 'factory']
  const entries = [...products, 'factory', 'weather'].map((product, at) => ({
    ...plan({ state: 'next', rows: { done: 5, inWork: 0, waiting: 3, held: 0, total: 8 } }),
    plan: `${product}/plan-${at}`,
    product,
    title: `Plan ${at + 1}: usage and quota, cheaper judges and one self-healing source`,
    name: `Plan ${at + 1}`,
    // work past the last day and a read with no date: the estimate runs to the axis's end beside the count
    end: endsIn(now, 40),
    marks: [
      {
        kind: 'date',
        row: `read-${at}`,
        title: 'Read it',
        short: 'Read it',
        at: null,
        days: null,
        ref: null,
        default: null,
      },
    ],
  }))
  return { ...model, entries }
}

export const shotAnswers: ShotAnswer[] = [
  {
    path: '/v1/plan-roadmap',
    answer: async ({ url, request, upstream }) => {
      // the fixture's plans, and those of the seeded chats as the world itself reads them
      const read = await fetch(new URL(`${url.pathname}${url.search}`, upstream), { headers: request.headers })
      // the seeded world has no working times, so the seeded plans are given days left
      const own = PlanRoadmapModel.parse(await read.json())
        .entries.filter((entry) => entry.plan.startsWith('argo/'))
        .map((entry) => ({ ...entry, end: endsIn(Date.now(), 2) }))
      const fixture = roadmapOf(Date.now())
      return Response.json({ ...fixture, entries: [...fixture.entries, ...own] })
    },
  },
]
