import { SQL } from 'bun'
import { startTestCluster as startOwnCluster, startTestDatabase } from 'basalt-server/test'

/** One test file's Postgres, from `basalt-server/test`: nothing it does touches a real database. */
export interface TestCluster {
  /** `DATABASE_URL` for a server process */
  url: string
  /** a client of the same database, for assertions */
  sql: SQL
  stop(): Promise<void>
}

export interface TestClusterOptions {
  /** applied to the database before it is handed out (a schema) */
  prepare?: (sql: SQL) => Promise<void>
  /**
   * A cluster of the file's own, as its superuser, instead of a database on the run's one cluster: for a file that reads
   * the commit horizon (transaction ids are cluster-wide, so another file's open transaction holds it back), signals
   * backends, changes server settings, installs an extension that needs a superuser, or creates a role by a name that
   * another file uses (roles are cluster-wide too).
   */
  own?: boolean
}

/**
 * A new, empty database: by default on the one cluster of this `bun test` run, as its owner, a role that is no
 * superuser but may create roles. Needs the PostgreSQL 16+ server binaries (`PG_BIN_DIR`, else PATH).
 */
export async function startTestCluster(options: TestClusterOptions = {}): Promise<TestCluster> {
  const started = options.own ? await startOwnCluster() : await startTestDatabase()
  const sql = new SQL(started.url, { max: 4 })
  const stop = async () => {
    await sql.close()
    await started.stop()
  }
  try {
    await options.prepare?.(sql)
  } catch (error) {
    await stop()
    throw error
  }
  return { url: started.url, sql, stop }
}
