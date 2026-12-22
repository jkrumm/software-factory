import { expect, test } from 'bun:test'
import { throughputPlain } from '../src/plain-forms.ts'

const row = (repo: string, closedIssues: number, history: object[]) => ({
  repo,
  closedIssues,
  check: { run: { runs: 2, p50Ms: 90_000, p90Ms: 2_160_000 } },
  ci: { headP50Minutes: null, headP90Minutes: null },
  history,
})

test('read throughput prints one line per project, each figure with the window before', () => {
  const before = { closedIssues: 4, checkP50Ms: 60_000, checkP90Ms: null, headP50Minutes: 10.25, headP90Minutes: 14 }
  const host = {
    signals: { busyCores: 8, processStartsPerSecond: { p50: 300, max: 410.5 } },
    byCause: [
      { class: 'lead', cores: 1.5 },
      { class: 'unseen', cores: 6.5 },
    ],
  }
  const lines = throughputPlain({ host, project: [row('app', 7, [before]), row('lib', 0, [])] }).split('\n')
  expect(lines).toEqual([
    'host\tbusy-cores=8.00\tstarts-per-s-p50=300\tstarts-per-s-max=410.5\tunseen=6.50\tlead=1.50',
    'app\tclosed=7 (was 4)\tcheck-p50=1.5m (was 1.0m)\tcheck-p90=36.0m (was -)\tci-head-p50=- (was 10.3m)\tci-head-p90=- (was 14.0m)',
    'lib\tclosed=0 (was -)\tcheck-p50=1.5m (was -)\tcheck-p90=36.0m (was -)\tci-head-p50=- (was -)\tci-head-p90=- (was -)',
  ])
})
