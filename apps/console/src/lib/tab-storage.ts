import type { StorageLike } from 'basalt-ui'

/** This tab's `sessionStorage` as a `persisted` backend, read only when a store reads: a module that holds one loads anywhere. */
export const tabStorage: StorageLike = {
  getItem: (key) => window.sessionStorage.getItem(key),
  setItem: (key, value) => window.sessionStorage.setItem(key, value),
  removeItem: (key) => window.sessionStorage.removeItem(key),
}
