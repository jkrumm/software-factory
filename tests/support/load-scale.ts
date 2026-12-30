// The load factor of a test's timeout: 1 on an idle host, up to 6 when the load per core is that high. The preload's
// default (tests/support/test-timeout.ts) and a test with its own timeout (apps/server/test/work/model.test.ts) both use it.
import { cpus, loadavg } from 'node:os'

export const loadScale = (): number => Math.min(6, Math.max(1, (loadavg()[0] ?? 0) / cpus().length))
