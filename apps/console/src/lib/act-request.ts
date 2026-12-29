import type { Write } from './acts.ts'

/** The request of an act's write: its route with the params put in, and its body with the fresh id of the click. */
export function requestOf(write: Write, id: string): { path: string; body: unknown } {
  const path = write.route.replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(String(write.params?.[name])))
  const fresh = write.fresh === undefined ? {} : { [write.fresh]: id }
  return { path, body: write.method === 'DELETE' ? undefined : { ...write.body, ...fresh } }
}
