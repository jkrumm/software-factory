import { PaperPlaneTiltIcon } from '@phosphor-icons/react'
import type { SettledBack, SettledEntry } from '@software-factory/contract'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { notify, useFormat, useNow } from 'basalt-ui'
import { ControlHome } from 'basalt-ui/controls'
import { cn } from 'basalt-ui/core/cn'
import { DividedItem, DividedList } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { CopyButton } from 'basalt-ui/ui/copy-button'
import { Input } from 'basalt-ui/ui/input'
import { useState } from 'react'
import {
  ApiError,
  answerGate,
  changeDecision,
  dropQueueNext,
  pausePlan,
  returnErrand,
  sendThreadMessage,
} from '@/lib/api'
import { errorWords, issueNumber, OWNER_ROOTS } from '@/lib/needs'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { agoWords } from '@/lib/issue'
import { BACK_LABEL, secondLine } from '@/lib/settled'
import { TRACK } from './track.ts'

/** What a press did, and the entry as it was: a line stays until the page is left, also when the read drops it. */
export interface Done {
  words: string
  entry: SettledEntry
}

type Act =
  | { kind: 'change'; id: string; option: string }
  | { kind: 'reopen'; errands: readonly string[]; say: string }
  | { kind: 'undo_next'; issues: readonly string[] }
  | { kind: 'say'; thread: number; text: string }
  | { kind: 'stop'; plan: string }

/** Sends one act and answers with the words the row then reads. */
async function perform(act: Act): Promise<string> {
  if (act.kind === 'undo_next') {
    for (const issue of act.issues) await dropQueueNext(issue)
    return act.issues.length === 1 ? 'Taken back. It waits its turn.' : 'Taken back. They wait their turn.'
  }
  if (act.kind === 'stop') {
    await pausePlan(act.plan)
    return 'Stopped. Its card in the chat lets it go on.'
  }
  if (act.kind === 'say') {
    await sendThreadMessage(act.thread, { id: crypto.randomUUID(), text: act.text })
    return 'Sent to the chat.'
  }
  if (act.kind === 'reopen') {
    for (const id of act.errands) await returnErrand(id, act.say || 'Still needed.')
    return 'Back on your list.'
  }
  if (act.id.startsWith('gate_')) {
    await answerGate(act.id, act.option)
    return `Changed to ${act.option}. The agent takes the other way.`
  }
  const reply = await changeDecision(act.id, act.option)
  return reply.say.includes('files an Issue')
    ? `Issue filed: ${act.option}, not ${reply.decision.answer ?? 'the old one'}.`
    : `Changed to ${act.option}. The agent takes the other way.`
}

/** One press on a settled line: what it did stays in the row, a refusal is said under it. */
function useSettledAct(entry: SettledEntry, onDone: (done: Done) => void) {
  const client = useQueryClient()
  const mutation = useMutation({
    mutationFn: perform,
    onSuccess: async (words) => {
      onDone({ words, entry })
      notify('success', { message: words })
      await Promise.all(OWNER_ROOTS.map((root) => client.invalidateQueries({ queryKey: [root] })))
    },
    onError: () => client.invalidateQueries({ queryKey: ['settled'] }),
  })
  const error = mutation.error
  return {
    send: mutation.mutate,
    pending: mutation.isPending,
    error: !error ? null : error instanceof ApiError ? errorWords(error.status, error.detail) : errorWords(0, null),
  }
}

export function SettledRows({
  entries,
  label,
  done,
  onDone,
}: {
  entries: readonly SettledEntry[]
  label: string
  done: ReadonlyMap<string, Done>
  onDone: (done: Done) => void
}) {
  return (
    <DividedList label={label} padding="none">
      {entries.map((entry) => (
        <DividedItem key={entry.id}>
          <SettledRow entry={entry} done={done.get(entry.id)?.words} onDone={onDone} />
        </DividedItem>
      ))}
    </DividedList>
  )
}

/** A line: what was settled, the line under it, its product, its time and the one way back; a choice opens under it. */
function SettledRow({
  entry,
  done,
  onDone,
}: {
  entry: SettledEntry
  done: string | undefined
  onDone: (done: Done) => void
}) {
  const f = useFormat()
  const now = useNow(60_000)
  const [open, setOpen] = useState(false)
  const act = useSettledAct(entry, onDone)
  const back = done === undefined ? entry.back : null
  const number = entry.issue === null ? null : issueNumber(entry.issue)
  return (
    <div className="min-w-0 text-sm" data-testid="settled-row">
      <div className={TRACK.row}>
        <span aria-hidden className={TRACK.sign} />
        <div className={TRACK.name}>
          {number === null ? (
            <span className="wrap-anywhere">{entry.words}</span>
          ) : (
            <Link
              to="/issues/$id"
              params={{ id: number }}
              data-keynav=""
              className="line-clamp-2 min-h-6 rounded-sm wrap-anywhere focus-ring hover:underline"
            >
              {entry.words}
            </Link>
          )}
          <span className="line-clamp-2 text-xs wrap-anywhere text-muted-foreground @regular:line-clamp-1">
            {secondLine(entry, (at) => f.time(at))}
          </span>
          <span className="flex min-w-0 gap-2 text-xs text-muted-foreground @regular:hidden">
            {entry.product === null ? null : <span className="min-w-0 truncate">{entry.product}</span>}
            <time dateTime={entry.at} className="shrink-0 tabular-nums">
              {agoWords(entry.at, now)}
            </time>
          </span>
        </div>
        <span className={TRACK.product}>{entry.product}</span>
        <Tooltip label={f.dateTime(new Date(entry.at), 'long')}>
          <time dateTime={entry.at} data-shot-tooltip="" className={cn(TRACK.kind, 'tabular-nums')}>
            {agoWords(entry.at, now)}
          </time>
        </Tooltip>
        <div className={TRACK.end}>
          {back === null ? null : (
            <BackButton back={back} open={open} pending={act.pending} send={act.send} toggle={() => setOpen(!open)} />
          )}
        </div>
      </div>
      {done === undefined && act.error === null && !(open && back) ? null : (
        <div className="grid min-w-0 gap-1 pr-2 pb-2 pl-9">
          {done === undefined ? null : <output>{done}</output>}
          {open && back ? <Way back={back} pending={act.pending} send={act.send} /> : null}
          {act.error ? <span className="text-muted-foreground">{act.error}</span> : null}
        </div>
      )}
    </div>
  )
}

function BackButton({
  back,
  open,
  pending,
  send,
  toggle,
}: {
  back: SettledBack
  open: boolean
  pending: boolean
  send: (act: Act) => void
  toggle: () => void
}) {
  const label = BACK_LABEL[back.kind]
  if (back.kind === 'resume') return <CopyButton value={back.command} showLabel label={label} variant="ghost" />
  if (back.kind === 'undo_next' || back.kind === 'stop')
    return (
      <Button
        variant="ghost"
        size="sm"

        disabled={pending}
        onClick={() =>
          send(back.kind === 'stop' ? { kind: 'stop', plan: back.plan } : { kind: 'undo_next', issues: back.issues })
        }
      >
        {label}
      </Button>
    )
  return (
    <Button variant="ghost" size="sm" aria-expanded={open} onClick={toggle}>
      {label}
    </Button>
  )
}

/** The other options of a Decision, or the words that go with a matter brought back or a message to the chat. */
function Way({ back, pending, send }: { back: SettledBack; pending: boolean; send: (act: Act) => void }) {
  const [words, setWords] = useState('')
  if (back.kind === 'change')
    return (
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {back.files ? <span className="text-muted-foreground">This files a new change.</span> : null}
        {back.options.map((option) => (
          <Button
            key={option}
            variant="secondary"
            size="sm"
            disabled={pending}
            onClick={() => send({ kind: 'change', id: back.id, option })}
          >
            {option}
          </Button>
        ))}
      </div>
    )
  if (back.kind !== 'reopen' && back.kind !== 'say') return null
  return (
    <form
      className="flex min-w-0 flex-wrap gap-2 pt-1"
      onSubmit={(event) => {
        event.preventDefault()
        if (back.kind === 'reopen') send({ kind: 'reopen', errands: back.errands, say: words.trim() })
        else if (words.trim() !== '') send({ kind: 'say', thread: back.thread, text: words.trim() })
      }}
    >
      <ControlHome home="command">
        <Input
          value={words}
          onChange={(event) => setWords(event.target.value)}
          aria-label="Your words"
          placeholder={back.kind === 'say' ? 'What should change?' : 'Why, if you like'}
          className="min-w-48 flex-1"
        />
      </ControlHome>
      <Button type="submit" size="sm" disabled={pending}>
        <PaperPlaneTiltIcon />
        {back.kind === 'say' ? 'Send' : 'Bring it back'}
      </Button>
    </form>
  )
}
