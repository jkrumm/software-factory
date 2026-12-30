import type { Page } from '@playwright/test'
import type { MachineEntry, MachinesModel, MachineUseModel, MiniCause } from '@software-factory/contract'
import type { ShotAnswer } from './shot-answers.ts'

// Three machines as the Machines section reads them, the MacBook away for a stretch of every window.

const HOUR = 3_600_000

const entry = (name: string, patch: Partial<MachineEntry>): MachineEntry => ({
  name,
  leads: null,
  leadSeats: null,
  role: 'step-host',
  state: 'available',
  reason: null,
  usage: { cpuBusyPct: 40, memoryUsedPct: 50, memoryPressure: 'normal' },
  load: 3,
  loadCeiling: 12,
  swapUsedPct: 1,
  steps: { running: ['a step'], waiting: [], slots: 4 },
  lastContactAt: new Date().toISOString(),
  presence: null,
  ...patch,
})

export const machinesFixture = (): MachinesModel => ({
  at: new Date().toISOString(),
  machines: [
    entry('mini', {
      role: 'factory',
      leadSeats: { running: 7, atMost: null },
      steps: { running: ['a step', 'b step'], waiting: [], slots: 6 },
    }),
    entry('vps', {
      leads: {
        atMost: 8,
        projects: ['open-app'],
        accounts: ['a1'],
        seats: null,
        silenceMinutes: 20,
        issues: ['issue_101', 'issue_102'],
        link: { up: true, since: new Date().toISOString() },
      },
      leadSeats: { running: 2, atMost: 8 },
    }),
    entry('macbook', {
      role: 'runner-mode',
      state: 'off',
      presence: 'away',
      reason: 'not serving steps: off (away)',
      steps: { running: [], waiting: [], slots: 0 },
      lastContactAt: new Date(Date.now() - 3.5 * HOUR).toISOString(),
    }),
  ],
})

const CAUSES: [MiniCause, number, string][] = [
  ['needs_mini', 9.2, 'argo e2e'],
  ['not_recognised', 6.1, 'basalt-ui shot'],
  ['held_after_red', 2.4, 'software-factory check'],
  ['quick_lane', 0.6, 'argo lint'],
]

const CAUSED = CAUSES.reduce((sum, [, cpu]) => sum + cpu, 0)

/** The shares differ per window, so a switch is seen on the sentence, the rows and the chart. */
export function machineUseFixture(hours: number): MachineUseModel {
  const factor = hours <= 24 ? 1 : hours <= 168 ? 5 : 9
  const share: [string, number, number][] =
    hours <= 24
      ? [
          ['mini', 60, 1],
          ['vps', 30, 0],
          ['macbook', 10, 0],
        ]
      : [
          ['mini', 72, 3],
          ['vps', 20, 1],
          ['macbook', 8, 0],
        ]
  const buckets = hours <= 24 ? 24 : hours / 24
  const size = hours <= 24 ? HOUR : 24 * HOUR
  const start = Math.floor(Date.now() / size) * size - (buckets - 1) * size
  const total = 20 * factor
  const mini = (total * (share[0]?.[1] ?? 0)) / 100
  return {
    at: new Date().toISOString(),
    hours,
    from: new Date(Date.now() - hours * HOUR).toISOString(),
    machines: share.map(([name, pct, red]) => ({
      name,
      boxRuns: [],
      runs: 40 * factor,
      unmeasuredRuns: 0,
      cpuHours: (total * pct) / 100,
      runHours: 10 * factor,
      cpuSharePct: pct,
      redRuns: red,
      medianStartMs: null,
      medianSlowerThanMiniMs: null,
      maxStepsAtOnce: 3,
      hoursOffered: hours / 2,
      hoursAway: hours / 4,
      hoursOff: 0,
      hoursUnrecorded: 0,
      offeredSlotUsePct: 30,
      lastContactAt: new Date().toISOString(),
    })),
    series: {
      bucket: hours <= 24 ? 'hour' : 'day',
      points: Array.from({ length: buckets }, (_, i) => {
        // away to the end, as the rows say of it now
        const away = i >= (buckets * 2) / 3
        const busy = 0.6 + 0.4 * Math.sin(i)
        return {
          at: new Date(start + i * size).toISOString(),
          cpuHours: Object.fromEntries(
            share.map(([name, pct]) => [
              name,
              name === 'macbook' && away ? 0 : Math.round(((total * pct * busy) / 100 / buckets) * 100) / 100,
            ]),
          ),
          states: { mini: 'there', vps: 'there', macbook: away ? 'away' : 'there' },
        }
      }),
    },
    miniCauses: CAUSES.map(([cause, cpu, step]) => ({
      cause,
      runs: 12,
      unmeasuredRuns: 0,
      // the causes add up to the mini's own hours
      cpuHours: (cpu / CAUSED) * mini,
      topSteps: [
        {
          name: step,
          runs: 8,
          cpuHours: (cpu / CAUSED) * mini * 0.6,
          repair:
            cause === 'needs_mini'
              ? {
                  issue: 'issue_101',
                  title: 'Throughput: let the steps leave the mini in argo',
                  short: 'let the steps leave the mini in argo',
                }
              : null,
        },
      ],
    })),
  }
}

export async function serveMachines(page: Page): Promise<void> {
  await page.route('**/v1/machines', (route) => route.fulfill({ json: machinesFixture() }))
  await page.route('**/v1/machine-use?**', (route) =>
    route.fulfill({ json: machineUseFixture(Number(new URL(route.request().url()).searchParams.get('hours'))) }),
  )
}

export const shotAnswers: ShotAnswer[] = [
  { path: '/v1/machines', answer: () => Response.json(machinesFixture()) },
  {
    path: '/v1/machine-use',
    answer: ({ url }) => Response.json(machineUseFixture(Number(url.searchParams.get('hours')))),
  },
]
