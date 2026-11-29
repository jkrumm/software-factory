/**
 * `bun apps/server/src/migrate-check.ts`: runs this release's pending migrations against the live database inside a
 * transaction that is rolled back, so `scripts/deploy.sh` learns before it stops the old server whether the new one will
 * get past its migrations. Needs `DATABASE_URL`: the deploy runs it through the release's `scripts/launch.sh`
 * (`FACTORY_LAUNCH_ENTRY`), which builds it as the server's start does. `make rollback` runs the previous release's copy
 * the same way. Exit 0: they apply, or none is pending, or the schema is ahead of this release (said in the line); 3: a lock the live server holds could not be had in time, which says nothing about the migrations; 1: a
 * migration is refused, with the database's words on stderr.
 */
import { connect } from './adapters/postgres/connection.ts'
import { aheadLine, loadMigrations, migrate } from './adapters/postgres/migrate.ts'

const LOCK_NOT_AVAILABLE = '55P03'
const EXIT_LOCKED = 3

const url = process.env.DATABASE_URL
if (!url) {
  console.error('migrate-check: DATABASE_URL is not set')
  process.exit(1)
}

const sql = connect(url)
try {
  let ahead: string[] = []
  const pending = await migrate(sql, await loadMigrations(), {
    dryRun: true,
    onAhead: (names) => {
      ahead = names
    },
  })
  // A schema that is ahead leaves nothing pending: a pending file would sort before an applied one and be refused.
  if (ahead.length) console.log(aheadLine(ahead))
  else if (pending.length) console.log(`migrations apply: ${pending.join(', ')}`)
  else console.log('no migration pending, the schema is not ahead')
} catch (error) {
  const state = (error as { errno?: unknown; code?: unknown }).errno ?? (error as { code?: unknown }).code
  console.error(`migrate-check: ${error instanceof Error ? error.message : String(error)}`)
  await sql.close()
  process.exit(state === LOCK_NOT_AVAILABLE ? EXIT_LOCKED : 1)
}
await sql.close()
