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

/** The grey hint Claude Code draws in the box of a fresh session: nobody typed it, and the first key takes it away. */
const HINT = /^Try "[^"\n]*"$/

function box(screen: string): { lines: string[]; after: string[] } | undefined {
  const lines = screen.split('\n')
  const rules = lines.flatMap((line, i) => (RULE.test(line) ? [i] : []))
  const [top, bottom] = rules.slice(-2)
  if (top === undefined || bottom === undefined) return undefined
  return { lines: lines.slice(top + 1, bottom), after: lines.slice(bottom + 1) }
}

/**
 * The text in Claude Code's input box: what sits between the last two horizontal rule lines, without the `❯` prompt. Empty when
 * the box is empty, shows only the hint of a fresh session, or the screen shows no box (a dialog, a start in progress).
 */
export function inputBoxText(screen: string): string {
  const found = box(screen)
  if (!found) return ''
  return found.lines
    .join('\n')
    .replace(/^\s*❯/, '')
    .trim()
    .replace(HINT, '')
}

/**
 * The screen down to the input box, without the status line below it: that line shows the age of the last turn and the
 * accounts' quota, and Claude Code redraws it in a session where nothing happens. A screen with no input box stays whole.
 */
export function aboveStatusLine(screen: string): string {
  const found = box(screen)
  if (!found || !PROMPT_LINE.test(found.lines[0] ?? '')) return screen
  return screen
    .split('\n')
    .slice(0, -found.after.length || undefined)
    .join('\n')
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

/** The choices of Claude Code's two questions when a session resumes under another account, in the order they are drawn. */
const ACCOUNT_OPTION = /^\s*(❯)?\s*(Exit Claude Code|Change login|Copy to .+ and continue|Continue|Go Back)\s*$/
const ACCOUNT_HEADING = /This session belongs to another account|Copy this session to .+\?/
/** The choice that carries the lead on: the copy of the session under the account it now runs on, then its confirmation. */
const ACCOUNT_WANTED = /^(Copy to .+ and continue|Continue)$/

/**
 * The keys that answer the question Claude Code asks first when `--resume` names a session another account began: "This
 * session belongs to another account" (the first choice is to exit) and then "Copy this session to <account>?" (the
 * choice drawn selected is `Go Back`). Both accounts are the owner's, so a lead moved to an open account copies its session
 * there and goes on. Null when the screen shows neither question as its last thing (the heading sits in history, or there
 * is no footer) or the choice cannot be placed: nothing is pressed on a guess.
 */
export function accountDialogKeys(screen: string): string[] | null {
  const lines = screen.split('\n').filter((line) => line.trim() !== '')
  if (!/Enter to confirm/i.test(lines.at(-1) ?? '')) return null
  const heading = lines.findLastIndex((line) => ACCOUNT_HEADING.test(line))
  if (heading < 0) return null
  const options = lines.slice(heading + 1, -1).flatMap((line) => {
    const found = ACCOUNT_OPTION.exec(line)
    return found ? [{ selected: found[1] !== undefined, label: found[2] ?? '' }] : []
  })
  const selected = options.findIndex((option) => option.selected)
  const wanted = options.findIndex((option) => ACCOUNT_WANTED.test(option.label))
  if (selected < 0 || wanted < 0) return null
  const move = wanted - selected
  return [...Array<string>(Math.abs(move)).fill(move > 0 ? 'down' : 'up'), 'enter']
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
