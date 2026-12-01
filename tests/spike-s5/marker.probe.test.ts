import { expect, test } from 'bun:test'
import { SQL } from 'bun'
import { startTestCluster } from '../support/pg-shared.ts'

// Spike S5: a marker written in one database is looked for in the other. SPIKE_CONTROL=1 must turn this red.
test('a marker in one file database is not visible from another, and goes with it', async () => {
  const first = await startTestCluster()
  const second = await startTestCluster()
  try {
    await first.sql`CREATE TABLE public.probe (marker text)`
    await first.sql`INSERT INTO public.probe VALUES ('s5-marker')`
    const [seen] = await second.sql`SELECT to_regclass('public.probe') IS NOT NULL AS present`
    expect(seen?.present).toBe(false)

    // the second one's login against the first one's database
    const crossed = new URL(second.url)
    crossed.pathname = new URL(first.url).pathname
    const intruder = new SQL(crossed.toString(), { max: 1 })
    const refused = await intruder`SELECT 1`.then(
      () => 'connected',
      (error: unknown) => String(error),
    )
    await intruder.close().catch(() => {})
    expect(refused).toContain('permission denied for database')

    const name = new URL(first.url).pathname.slice(1)
    await first.stop()
    const [gone] = await second.sql`
      SELECT NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = ${name})
        AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${name}) AS gone`
    expect(gone?.gone).toBe(true)
  } finally {
    await second.stop()
  }
})
