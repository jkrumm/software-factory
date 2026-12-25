/**
 * A GitHub ruleset or branch-protection write: `gh api` on `…/rulesets` or `…/branches/<b>/protection` with a method other than GET
 * (an explicit `-X`/`--method`, else a body field, which gh sends as POST). The lead's review-bypass hook (dotfiles
 * `hooks/review-bypass-guard.ts`) reserves it for the owner's own hand, so it is his to run, not a token's.
 */
const RULE_ENDPOINT =
  /\bgh\s+api\b[^;&|\n]*(?:\/rulesets(?:[\s/]|$)|\/branches\/[^\s/]+\/protection(?:[\s/]|$)|\/protected_branches)/i
const METHOD = /(?:^|\s)(?:-X=?\s*|--method(?:=|\s+))(\w+)/gi
const BODY_FIELD = /(?:^|\s)(?:-[fF]|--field|--raw-field|--input)/
/** The last method named wins, as gh's flag parsing takes it; quotes and a backslash at a line's end are shell syntax. */
export function isRuleWrite(command: string): boolean {
  const bare = command.replace(/\\\r?\n/g, '').replace(/['"]/g, '')
  if (!RULE_ENDPOINT.test(bare)) return false
  const method = [...bare.matchAll(METHOD)].at(-1)?.[1]
  return method === undefined ? BODY_FIELD.test(bare) : method.toUpperCase() !== 'GET'
}
