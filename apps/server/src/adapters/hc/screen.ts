/**
 * Reading Claude Code's screen: the guard for a terminal that reports no status. hc cannot say whether such an agent sits at
 * its prompt; the screen can, and a dialog or a running turn never looks like the empty input box.
 */

const RULE = /^\s*─{3,}/
const PROMPT_LINE = /^\s*❯(?!\s*\d+[.)])/
/** The spinner line of a running turn, drawn just above the box. */
const RUNNING = /esc to interrupt/i
/** What a dialog shows in or below its box. Never looked for above the box: that is the conversation, and it may say anything. */
const DIALOG = /Esc to cancel|Enter to confirm|Do you want to/i

function box(screen: string): { lines: string[]; after: string[] } | undefined {
  const lines = screen.split('\n')
  const rules = lines.flatMap((line, i) => (RULE.test(line) ? [i] : []))
  const [top, bottom] = rules.slice(-2)
  if (top === undefined || bottom === undefined) return undefined
  return { lines: lines.slice(top + 1, bottom), after: lines.slice(bottom + 1) }
}

/**
 * The text in Claude Code's input box: what sits between the last two horizontal rule lines, without the `❯` prompt. Empty when
 * the box is empty or the screen shows no box (a dialog, a start in progress).
 */
export function inputBoxText(screen: string): string {
  const found = box(screen)
  if (!found) return ''
  return found.lines.join('\n').replace(/^\s*❯/, '').trim()
}

/**
 * Whether the screen shows an agent at its input box, ready to take Enter (`pressOnly`: its text is already in the box) or text
 * (an empty box). A dialog (a numbered choice, a confirm line), a running turn (`esc to interrupt`) and a screen with no box are
 * not a prompt: when in doubt nothing is typed.
 */
export function atPrompt(screen: string, options: { pressOnly?: boolean } = {}): boolean {
  const found = box(screen)
  if (!found) return false
  const [first = ''] = found.lines
  if (!PROMPT_LINE.test(first)) return false
  if (RUNNING.test(screen.split('\n').slice(-12).join('\n'))) return false
  // The first box line is what sits in the input (a note may say anything); a dialog's own text is on the lines after it.
  if (DIALOG.test([...found.lines.slice(1), ...found.after].join('\n'))) return false
  return options.pressOnly === true || inputBoxText(screen) === ''
}

/** Whether the last lines of the screen show a running turn (`esc to interrupt`). */
export function turnRunning(screen: string): boolean {
  return RUNNING.test(screen.split('\n').slice(-12).join('\n'))
}

/**
 * The two dialogs Claude Code puts in front of a `--resume` of a session another account started: a three-way choice (exit, change
 * login, copy the session here) and its confirmation. A lead moved off an account that ran out resumes into the first one, and
 * stays there until someone answers: the default is Exit.
 */
const ACCOUNT_DIALOGS = [
  {
    heading: /This session belongs to another account/i,
    options: [/^Exit Claude Code/, /^Change login/, /^Copy to .+ and continue/],
    take: 2,
  },
  { heading: /Copy this session to/i, options: [/^Continue/, /^Go Back/], take: 0 },
] as const

/**
 * The keys that answer an account dialog the screen shows with the session carried over (the option that copies it, then
 * the one that confirms), or null when the screen shows none, or one still drawing. Only a dialog among the last lines counts:
 * an older one further up is history.
 */
export function accountDialogKeys(screen: string): string[] | null {
  const lines = screen
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
    .slice(-14)
  for (const dialog of ACCOUNT_DIALOGS) {
    const at = lines.findLastIndex((line) => dialog.heading.test(line))
    if (at < 0) continue
    const below = lines.slice(at + 1)
    if (!below.some((line) => /Enter to confirm/i.test(line))) continue
    const found = dialog.options.map((label) => below.findIndex((line) => label.test(line.replace(/^\s*❯?\s*/, ''))))
    if (found.some((index) => index < 0)) continue
    const cursor = found.findIndex((index) => /^\s*❯/.test(below[index] ?? ''))
    if (cursor < 0) continue
    const delta = dialog.take - cursor
    return [...Array<string>(Math.abs(delta)).fill(delta > 0 ? 'down' : 'up'), 'enter']
  }
  return null
}

/**
 * The API error line the conversation ends on, when it does: one of the last few lines above the input box says
 * "API Error" (Claude Code renders a failed turn as `⏺ Please run /login · API Error: 403 Attention Required! | Cloudflare`).
 * Only the lines just above the box count: an older error further up is history, and a screen with no box has no answer.
 * herdr-core takes this very line for a login dialog and calls the agent `blocked (auth)`; the screen shows an empty prompt
 * under it, no dialog, no running turn.
 */
export function apiErrorAbove(screen: string): string | null {
  const found = box(screen)
  if (!found) return null
  const lines = screen.split('\n')
  const rules = lines.flatMap((line, i) => (RULE.test(line) ? [i] : []))
  const top = rules.at(-2)
  if (top === undefined) return null
  const above = lines
    .slice(0, top)
    .filter((line) => line.trim() !== '')
    .slice(-4)
  const hit = above.findLast((line) => /API Error|Please run \/login/i.test(line))
  return hit ? hit.trim() : null
}
