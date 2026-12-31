import {
  type IssueOutcome,
  type JudgmentAnswer,
  type JudgmentLedger,
  type JudgmentsModel,
  type RetroWorker,
  THRESHOLDS,
} from '@software-factory/contract'
import { WORKFLOWS } from './workflows.ts'

/**
 * The model workers whose answers are read afterwards, for the weekly retro: each ledger judge (`read/judgments.ts`) and hygiene's
 * document judgment, with the agw workflow that answers and where its prompt lives in the agent-workflows repo. The retro ranks
 * them by the share of decided answers that did not stand and files one signal for the weakest prompt.
 */

/** The cases listed per worker: the newest answers that did not stand. */
export const WORKER_CASES = 5

/** `errandNeeded` is in the ledger for what it answered, but nothing calls its workflow: no prompt left to rank. */
type WorkerKey = Exclude<RetroWorker['worker'], 'errandNeeded'>

/** `agent`: the prompt is `agents/<workflow>/AGENTS.md`; otherwise a capability, `packages/capabilities/src/capabilities/<workflow>.ts`. */
const WORKERS = {
  steward: { workflow: WORKFLOWS.steward.agw, agent: true },
  triage: { workflow: WORKFLOWS.amend.agw, agent: false },
  screen: { workflow: WORKFLOWS.screen.agw, agent: false },
  errand: { workflow: WORKFLOWS.errandScreen.agw, agent: true },
  hygiene: { workflow: WORKFLOWS.hygiene.agw, agent: true },
} as const satisfies Record<WorkerKey, { workflow: string; agent: boolean }>

const promptOf = (key: WorkerKey): string => {
  const { workflow, agent } = WORKERS[key]
  return agent ? `agents/${workflow}/AGENTS.md` : `packages/capabilities/src/capabilities/${workflow}.ts`
}

/** One Issue a hygiene judgment finding opened (a finder `judgment:<kind>`), as the finders read holds it; `verdict` is what its figure did once read again (null: not yet). */
export interface HygieneFinding {
  finder: string
  issue: {
    issue: string
    filedAt: Date
    closedAt: Date | null
    outcome: IssueOutcome | null
    verdict: 'moved' | 'flat' | 'worse' | 'unmeasured' | null
    repo: string
  }
}

/** Dropped or cancelled, or closed with its figure read again and flat or worse: a flat reading counts like a drop. The one rule of the finders' gate (`domains/improve/finders.ts`) and of the retro's hygiene worker. */
export const isNoiseFinding = (issue: Pick<HygieneFinding['issue'], 'outcome' | 'verdict'>): boolean =>
  issue.outcome === 'dropped' || issue.outcome === 'cancelled' || issue.verdict === 'flat' || issue.verdict === 'worse'

const isDropped = ({ issue }: HygieneFinding): boolean => issue.outcome === 'dropped' || issue.outcome === 'cancelled'

/** Dropped, or closed with its figure read again: a closed finding whose figure is not read yet is too young to say (the ledger's `unknown`). */
const isDecided = (finding: HygieneFinding): boolean =>
  isDropped(finding) || (finding.issue.outcome !== null && finding.issue.verdict !== null)

const isNoise = ({ issue }: HygieneFinding): boolean => isNoiseFinding(issue)

/**
 * Hygiene's document judgment has no judge line: the finder's verdicts stand in for it. A finding did not stand when its Issue was
 * dropped or cancelled, or closed with its figure read again as flat or worse (the finder's own rule, `domains/improve/finders.ts`).
 */
export function hygieneWorker(
  findings: readonly HygieneFinding[],
  options: { redacted?: (repo: string) => boolean } = {},
): RetroWorker {
  const decided = findings.filter(isDecided)
  const failed = decided.filter(isNoise)
  const caseOf = ({ finder, issue }: HygieneFinding): JudgmentAnswer => {
    const hidden = options.redacted?.(issue.repo) ?? false
    const dropped = isDropped({ finder, issue })
    return {
      at: (issue.closedAt ?? issue.filedAt).toISOString(),
      issue: issue.issue,
      subject: hidden ? 'The text of work in a private repository is not shown here.' : `${finder} on ${issue.repo}`,
      answer: hidden
        ? ''
        : dropped
          ? `finding closed ${issue.outcome}`
          : `closed ${issue.outcome}, its figure read ${issue.verdict}`,
      outcome: 'overruled',
    }
  }
  return worker('hygiene', 'Hygiene (document judgments)', {
    answers: findings.length,
    decided: decided.length,
    stood: decided.length - failed.length,
    didNotStand: failed.length,
    cases: failed
      .toSorted((a, b) => (caseOf(a).at < caseOf(b).at ? 1 : caseOf(a).at > caseOf(b).at ? -1 : 0))
      .slice(0, WORKER_CASES)
      .map(caseOf),
    verdicts: {
      filed: findings.length,
      dropped: findings.filter(isDropped).length,
      flat: findings.filter(({ issue }) => issue.verdict === 'flat' || issue.verdict === 'worse').length,
    },
  })
}

function worker(
  key: WorkerKey,
  label: string,
  figures: Pick<RetroWorker, 'answers' | 'decided' | 'stood' | 'didNotStand' | 'cases' | 'verdicts'>,
): RetroWorker {
  return {
    worker: key,
    label,
    workflow: WORKERS[key].workflow,
    prompt: promptOf(key),
    ...figures,
    share: figures.decided === 0 ? null : figures.didNotStand / figures.decided,
    tooFew: figures.decided < THRESHOLDS.judges.minAnswers,
  }
}

const ledgerWorkers = (ledger: JudgmentLedger): RetroWorker[] =>
  ledger.judge === 'errandNeeded'
    ? []
    : [
        worker(ledger.judge, ledger.label, {
          answers: ledger.answers,
          decided: ledger.decided,
          stood: ledger.stood,
          didNotStand: ledger.didNotStand,
          cases: ledger.newest.slice(0, WORKER_CASES),
          verdicts: null,
        }),
      ]

/**
 * Every worker with its figures, the ranked ones first (the most answers that did not stand, by share), then those with too few
 * decided answers to say anything of their prompt.
 */
export function workersOf(judgments: JudgmentsModel, hygiene: RetroWorker): RetroWorker[] {
  const share = (w: RetroWorker): number => w.share ?? 0
  return [...judgments.judges.flatMap(ledgerWorkers), hygiene].toSorted(
    (a, b) =>
      Number(a.tooFew) - Number(b.tooFew) ||
      share(b) - share(a) ||
      b.didNotStand - a.didNotStand ||
      (a.worker < b.worker ? -1 : 1),
  )
}
