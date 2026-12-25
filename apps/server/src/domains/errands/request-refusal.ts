import { refuseVaultSecret } from './errand.ts'
import { refuseMacbookSelf } from './macbook-self.ts'
import type { RequestInput } from './request.ts'
import {
  refuseBotCheck,
  refuseEmptyPlace,
  refuseKeyless,
  refuseOffMacbook,
  refuseRunItYourself,
  refuseSplitLine,
  refuseUnroutable,
} from './triage.ts'

/**
 * Every rule that refuses a request by its shape alone (no Issue raised it): the first that refuses, with its name for
 * the count. `standalone` words the MacBook refusal for a request's text; a return names `--tried` instead.
 */
export function requestRefusal(
  request: Pick<RequestInput, 'summary' | 'detail' | 'command' | 'host' | 'need' | 'tried'> &
    Parameters<typeof refuseVaultSecret>[0],
  macbook: string | null,
  standalone = true,
): { rule: string; detail: string } | null {
  const rules: [string, () => string | null][] = [
    ['bot_check', () => refuseBotCheck(request)],
    ['host_class', () => refuseVaultSecret(request)],
    ['split_line', () => refuseSplitLine(request)],
    ['run_it_yourself', () => refuseRunItYourself(request)],
    ['keyless', () => refuseKeyless(request)],
    ['off_macbook', () => refuseOffMacbook(request)],
    ['macbook_self', () => refuseMacbookSelf(request, standalone, macbook)],
    ['empty_place', () => refuseEmptyPlace(request, request.need)],
    ['unroutable', () => refuseUnroutable(request, request.need)],
  ]
  for (const [rule, refuses] of rules) {
    const detail = refuses()
    if (detail !== null) return { rule, detail }
  }
  return null
}
