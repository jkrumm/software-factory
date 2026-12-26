import { join } from 'node:path'
import type { Thread } from './thread.ts'

/**
 * What the agent of a chat starts as (`docs/architecture.md` "Chats"): a full Claude Code session with the chat charter, in
 * the main checkout of its product. Starting and ending it is the runner's; it adds the chat's own token.
 */

/** The role row (`config/roles.json`), and the session's `FACTORY_ROLE`. */
const THREAD_ROLE = 'thread'

/** Where the charter lies in the factory's checkout. */
export const THREAD_CHARTER = join('config', 'thread', 'charter.md')

/**
 * Tools that open a dialog in the terminal, where nobody answers: the chat would hang. The settings of the accounts refuse
 * them too; a new account's may not.
 */
const DIALOGS = ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'] as const

/** A chat reads long pages and logs whole: the longest output Claude Code takes inline. */
const SETTINGS = { bashOutputMaxChars: 128_000 }

/**
 * The repos a chat is about, the home product's first; its session starts in the first of them. A chat over several products
 * (no home) and a product with no repo start in the factory's own.
 */
export function seatRepos(
  chat: Pick<Thread, 'product' | 'products'>,
  reposOf: (product: string) => readonly string[],
  self: string,
): { home: string; repos: string[] } {
  const repos = [...new Set(chat.products.flatMap(reposOf))]
  const [first] = chat.product === null ? [] : reposOf(chat.product)
  return { home: first ?? self, repos: repos.length > 0 ? repos : [self] }
}

/** The start of a chat's session: everything of it but the account, the tier and the chat's token. */
export function threadSeat(input: {
  thread: number
  /** every repo of the chat's products (`seatRepos`) */
  repos: readonly string[]
  /** the main checkout of the repo `seatRepos` named home */
  checkout: string
  /** the factory's own checkout, where the charter is read from */
  factory: string
  dataDir: string
}) {
  const key = `thread-${input.thread}`
  return {
    key,
    cwd: input.checkout,
    space: input.checkout,
    tabName: `Chat ${input.thread}`,
    env: {
      FACTORY_THREAD: String(input.thread),
      FACTORY_THREAD_REPOS: input.repos.join(','),
      // kept from one session of the chat to the next: its drafts
      FACTORY_THREAD_DIR: join(input.dataDir, 'threads', String(input.thread)),
    },
    member: {
      charter: join(input.factory, THREAD_CHARTER),
      disallowedTools: [...DIALOGS] as string[],
      settings: SETTINGS,
      inCheckout: true as const,
      live: true as const,
      usageLane: key,
      role: THREAD_ROLE,
    },
  }
}
