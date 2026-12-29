import type { ThreadsDeps } from '../../src/app/threads.ts'
import { ok } from '../../src/kernel/result.ts'

/** The factory's own choice and an open account, as a chat's use cases read them. */
export const CHAT_MODEL: ThreadsDeps['model'] = {
  factory: async () => ok({ tier: 'opus', effort: 'medium' }),
  account: async () => ok({ account: 'me', opensAt: null }),
}
