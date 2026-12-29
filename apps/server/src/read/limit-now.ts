import {
  LIMIT_NOW_STALE_MS,
  LIMIT_NOW_WINDOW_MS,
  limitNowWords,
  type NowLimit,
  type ProductsNamed,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { StretchRow } from '../adapters/postgres/limit-now-rows.ts'
import type { NowInput, PlaceCount } from '../domains/improve/limit-now.ts'
import { placesInForce } from '../kernel/places.ts'
import { boundedRead } from './bounded.ts'
import { loadSamples, setsOf } from './limit-hours.ts'
import { loadProjects } from './project-page.ts'

const TIMEOUT_MS = 5_000

/** What the minute's look reads from the database: the samples of its window and the places of each project. */
export async function readNowInput(sql: SQL, now: Date): Promise<Omit<NowInput, 'now' | 'lines'>> {
  const projects = await loadProjects(sql)
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const samples: unknown[] = await tx`
      SELECT at, kind, project, first_count, any_count FROM factory.wait_samples
      WHERE at > ${new Date(now.getTime() - LIMIT_NOW_WINDOW_MS)} ORDER BY at`
    const [newest] = (await tx`SELECT max(at) AS at FROM factory.wait_samples`) as unknown[]
    const counted: unknown[] = await tx`SELECT project, places FROM factory.repo_places`
    const ruled: unknown[] = await tx`
      SELECT project, places, by IN ('owner', 'owner:hermes') AS his FROM factory.queue_places WHERE until > ${now}`
    const Count = z.array(z.object({ project: z.string(), places: z.coerce.number().int() }))
    const counts = new Map(Count.parse(counted).map((row) => [row.project, row.places]))
    const Override = z.array(z.object({ project: z.string(), places: z.coerce.number().int(), his: z.boolean() }))
    const overrides = new Map(Override.parse(ruled).map((row) => [row.project, { places: row.places, ruled: row.his }]))
    const places = new Map(
      projects.flatMap((project): [string, PlaceCount][] => {
        const override = overrides.get(project.name)
        const stored = counts.get(project.name)
        const places = placesInForce(
          project.stored,
          stored === undefined ? undefined : { count: stored },
          override?.places,
        )
        return places === null ? [] : [[project.name, { places, ruled: override?.ruled ?? false }]]
      }),
    )
    return {
      sets: setsOf(
        samples,
        await loadSamples(tx, new Date(now.getTime() - LIMIT_NOW_WINDOW_MS), new Date(now.getTime() + 1)),
      ),
      lastSample: z.object({ at: z.date().nullable() }).parse(newest).at,
      places,
    }
  })
}

/**
 * The open stretch in the words of `GET /v1/now` and `GET /v1/limit`; null: no look was ever stored. A look older than
 * `LIMIT_NOW_STALE_MS` says nothing about this minute. A work repo and an unknown project are not named.
 */
export async function readLimitNow(sql: SQL, now: Date, products: ProductsNamed): Promise<NowLimit | null> {
  const [raw] = await boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const rows: unknown[] = await tx`SELECT * FROM factory.limit_now WHERE ended_at IS NULL`
    return rows
  })
  if (!raw) return null
  const row = StretchRow.parse(raw)
  if (now.getTime() - row.seen_at.getTime() > LIMIT_NOW_STALE_MS)
    return {
      kind: 'unknown',
      words: limitNowWords('unknown'),
      project: null,
      since: row.seen_at.toISOString(),
      proof: [
        {
          words: 'since the last look',
          value: Math.floor((now.getTime() - row.seen_at.getTime()) / 60_000),
          unit: 'min',
        },
      ],
      second: null,
      readAt: row.seen_at.toISOString(),
    }
  const named = (project: string | null) => (project === null ? null : products.productOf(project))
  const product = named(row.project)
  const { second } = row.figures
  return {
    kind: row.kind,
    words: limitNowWords(row.kind, { product, count: row.figures.places }),
    project: product === null ? null : row.project,
    since: row.since.toISOString(),
    proof: row.figures.proof,
    second: row.second_kind && {
      kind: row.second_kind,
      words: limitNowWords(row.second_kind, { product: named(second?.project ?? null), count: second?.places ?? null }),
    },
    readAt: row.seen_at.toISOString(),
  }
}
