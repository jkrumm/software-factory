import type { StorageLike } from 'basalt-ui'

export const SNAPSHOT_KEY = 'console-snapshot'
let dropped = false

/** Where the stored snapshot lives. */
export const snapshotStorage: StorageLike = {
  getItem: (key) => window.localStorage.getItem(key),
  // a dropped snapshot is not written back by a query that lands before the reload
  setItem: (key, value) => {
    if (!dropped) window.localStorage.setItem(key, value)
  },
  removeItem: (key) => window.localStorage.removeItem(key),
}

/** Leaves the stored snapshot behind: the next load paints from the network alone. */
export function dropSnapshot(): void {
  dropped = true
  snapshotStorage.removeItem(SNAPSHOT_KEY)
}
