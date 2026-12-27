import type { SQL } from 'bun'
import { readChain } from './chain.ts'
import { readFolderRows, type RowSources } from './plan-rows.ts'

/** The row sources for a reader that needs the chain for nothing else. */
export async function readRowSources(sql: SQL, now: Date): Promise<RowSources> {
  let served: ReadonlySet<string> = new Set()
  let resolve: RowSources['resolve'] = () => null
  const [folderRows] = await Promise.all([
    readFolderRows(sql),
    readChain(sql, now, {
      onPlans: (read) => {
        served = read.folderRows
        resolve = read.resolve
      },
    }),
  ])
  return { folderRows, served, resolve }
}
