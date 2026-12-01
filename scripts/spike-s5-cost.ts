// Spike S5, never merged: what one test file pays for its database, with either launcher.
//   SPIKE_TAG=cost factory slot run -- bun scripts/spike-s5-cost.ts
import { loadavg } from 'node:os'
import { loadMigrations, migrate } from '../apps/server/src/adapters/postgres/migrate.ts'
import { startTestCluster } from '../tests/support/pg-shared.ts'

const migrations = await loadMigrations()

async function once() {
  const t0 = performance.now()
  const db = await startTestCluster()
  const t1 = performance.now()
  await migrate(db.sql, migrations)
  const t2 = performance.now()
  await db.stop()
  return [t1 - t0, t2 - t1, performance.now() - t2]
}

const median = (values: number[]) => Math.round(values.toSorted((a, b) => a - b)[values.length >> 1] ?? 0)

for (const width of [1, 4]) {
  for (const mode of ['baseline', 'shared']) {
    process.env.SPIKE_MODE = mode
    // the shared cluster's own start is paid once per run, outside the per-file figures
    await once()
    const results: number[][] = []
    for (let i = 0; i < 12; i += width) results.push(...(await Promise.all(Array.from({ length: width }, once))))
    const [start, migrated, stop] = [0, 1, 2].map((k) => median(results.map((r) => r[k] ?? 0)))
    console.log(JSON.stringify({ mode, width, load: Number((loadavg()[0] ?? 0).toFixed(1)), start, migrate: migrated, stop }))
  }
}
