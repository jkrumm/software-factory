/**
 * `make issue-rows-check`: replays every Issue of the live database and compares its row `factory.issues` with the fold,
 * every column (`adapters/postgres/issue-rows.ts`). Reads only; the server's boot writes what is empty or differs. Needs
 * `DATABASE_URL`: the Makefile runs it through the live release's `scripts/launch.sh` (`FACTORY_LAUNCH_ENTRY`), which
 * builds it as the server's start does. Exit 0: every row is its fold; 1: a mismatch, an unfilled row or a log that does
 * not replay, each named on stderr.
 */
import { connect } from './adapters/postgres/connection.ts'
import { issueRowsLine, passIssueRows } from './adapters/postgres/issue-rows.ts'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('issue-rows-check: DATABASE_URL is not set')
  process.exit(1)
}

const sql = connect(url)
const started = performance.now()
let pass: Awaited<ReturnType<typeof passIssueRows>>
try {
  pass = await passIssueRows(sql, { repair: false, kept: true })
} finally {
  await sql.close()
}
console.log(issueRowsLine(pass, performance.now() - started))
for (const line of pass.mismatches) console.error(`mismatch ${line.id}: ${line.columns.join(', ')}`)
for (const line of pass.unreplayable) console.error(`unreplayable ${line.id}: ${line.detail}`)
process.exit(pass.mismatches.length + pass.unfilled + pass.unreplayable.length > 0 ? 1 : 0)
