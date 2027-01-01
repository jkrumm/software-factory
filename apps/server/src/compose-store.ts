import type { SQL } from 'bun'
import { postgresCheckpointStore } from './adapters/postgres/checkpoint-store.ts'
import { postgresCollectionStore } from './adapters/postgres/collection-store.ts'
import { postgresDriftStore } from './adapters/postgres/basalt-store.ts'
import { postgresProductLiveStore } from './adapters/postgres/product-live-store.ts'
import { postgresBatchStore } from './adapters/postgres/batch-store.ts'
import { postgresReleaseStore } from './adapters/postgres/release-store.ts'
import { postgresVerdictStore } from './adapters/postgres/verdict-store.ts'
import { postgresInsightStore } from './adapters/postgres/insight-store.ts'
import { postgresCapacityStore } from './adapters/postgres/capacity-store.ts'
import { postgresDeskStore } from './adapters/postgres/desk-store.ts'
import { postgresLaterStore } from './adapters/postgres/later-store.ts'
import { postgresErrandStore } from './adapters/postgres/errand-store.ts'
import { postgresLoopStore } from './adapters/postgres/loop-store.ts'
import { postgresMarkStore } from './adapters/postgres/mark-store.ts'
import { postgresPlanningStore } from './adapters/postgres/planning-store.ts'
import { postgresReviewStore } from './adapters/postgres/review-store.ts'
import { postgresTeamStore } from './adapters/postgres/team-store.ts'
import { postgresChangeStore } from './adapters/postgres/change-store.ts'
import { postgresLimitStore } from './adapters/postgres/limit-store.ts'
import { postgresStoryStore } from './adapters/postgres/story-store.ts'
import { postgresThreadStore } from './adapters/postgres/thread-store.ts'
import { postgresOutboxStore } from './adapters/postgres/outbox-store.ts'
import { postgresLetterStore } from './adapters/postgres/letter-store.ts'
import { postgresUnitOfWork } from './adapters/postgres/unit-of-work.ts'
import { postgresVisitStore } from './adapters/postgres/visit-store.ts'
import { postgresWorkStore } from './adapters/postgres/work-store.ts'
import { postgresIntakeStore } from './adapters/intake/store.ts'
import { postgresLeadStore } from './adapters/leads/store.ts'
import { postgresQualityStore } from './adapters/quality/store.ts'
import {
  basaltFilersReader,
  basaltIssuesReader,
  basaltRowsReader,
  basaltTrialsReader,
  basaltUiBumpsReader,
} from './read/basalt-issues.ts'
import { loopReads } from './read/loops.ts'
import { readIssues } from './read/planning.ts'

/** The composition's unit of work: each domain's store on the transaction's connection. */
export const composeUow = (sql: SQL) =>
  postgresUnitOfWork(sql, (tx) => ({
    work: postgresWorkStore(tx),
    planning: postgresPlanningStore(tx),
    capacity: postgresCapacityStore(tx),
    reads: readIssues(tx),
    checkpoints: postgresCheckpointStore(tx),
    collections: postgresCollectionStore(tx),
    errands: postgresErrandStore(tx),
    leads: postgresLeadStore(tx),
    quality: postgresQualityStore(tx),
    intake: postgresIntakeStore(tx),
    loops: postgresLoopStore(tx),
    loopReads: loopReads(tx),
    visits: postgresVisitStore(tx),
    reviews: postgresReviewStore(tx),
    desk: postgresDeskStore(tx),
    team: postgresTeamStore(tx),
    letters: postgresLetterStore(tx),
    later: postgresLaterStore(tx),
    basalt: postgresDriftStore(tx),
    productLive: postgresProductLiveStore(tx),
    batches: postgresBatchStore(tx),
    releases: postgresReleaseStore(tx),
    verdicts: postgresVerdictStore(tx),
    insights: postgresInsightStore(tx),
    basaltIssues: basaltIssuesReader(tx),
    basaltRows: basaltRowsReader(tx),
    basaltUiBumps: basaltUiBumpsReader(tx),
    basaltFilers: basaltFilersReader(tx),
    basaltTrials: basaltTrialsReader(tx),
    marks: postgresMarkStore(tx),
    threads: postgresThreadStore(tx),
    outbox: postgresOutboxStore(tx),
    stories: postgresStoryStore(tx),
    changes: postgresChangeStore(tx),
    limits: postgresLimitStore(tx),
  }))

export type ServerUow = ReturnType<typeof composeUow>
