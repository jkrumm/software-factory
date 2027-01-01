import { PaperPlaneTiltIcon } from '@phosphor-icons/react'
import type { SettledBack, SettledEntry } from '@software-factory/contract'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { linkOptions } from '@tanstack/react-router'
import { notify, useFormat, useNow } from 'basalt-ui'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { ControlHome } from 'basalt-ui/controls'
import { useSizeClass } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { Button } from 'basalt-ui/ui/button'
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
import { agoWords } from '@/lib/issue'
import { BACK_LABEL, secondLine } from '@/lib/settled'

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

type Row = NonNullable<RowListProps['items']>[number]

/** The backs that open a choice or a form under their row; the others act at once. */
const WAYS: ReadonlySet<SettledBack['kind']> = new Set(['change', 'reopen', 'say'])

type Press = { entry: SettledEntry; act: Act }

/**
 * The presses of the list's lines: what one did stays in its row, a refusal is said under it. The state is the list's, as a
 * row's button holds none.
 */
function useSettledActs(onDone: (done: Done) => void) {
  const client = useQueryClient()
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map())
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set())
  const mutation = useMutation({
    mutationFn: (press: Press) => perform(press.act),
    onMutate: ({ entry }) => {
      setSending((ids) => new Set(ids).add(entry.id))
      setErrors((held) => new Map([...held].filter(([id]) => id !== entry.id)))
    },
    onSuccess: async (words, { entry }) => {
      onDone({ words, entry })
      notify('success', { message: words })
      await Promise.all(OWNER_ROOTS.map((root) => client.invalidateQueries({ queryKey: [root] })))
    },
    onError: (error, { entry }) => {
      const words = error instanceof ApiError ? errorWords(error.status, error.detail) : errorWords(0, null)
      setErrors((held) => new Map(held).set(entry.id, words))
      return client.invalidateQueries({ queryKey: ['settled'] })
    },
    onSettled: (_words, _error, { entry }) => setSending((ids) => new Set([...ids].filter((id) => id !== entry.id))),
  })
  return {
    send: (entry: SettledEntry, act: Act) => mutation.mutate({ entry, act }),
    pending: (id: string) => sending.has(id),
    error: (id: string) => errors.get(id) ?? null,
  }
}

function copy(command: string) {
  navigator.clipboard.writeText(command).then(
    () => notify('success', { message: 'Command copied' }),
    () => notify('error', { message: 'The command was not copied' }),
  )
}

/** A line: what was settled, the line under it, its product, its time and the one way back; a choice opens under it. */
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
  const f = useFormat()
  const now = useNow(60_000)
  const phone = useSizeClass() === 'compact'
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const acts = useSettledActs(onDone)
  return (
    <RowList
      size={72}
      label={label}
      items={entries.map((entry): Row => {
        const said = done.get(entry.id)?.words
        const back = said === undefined ? entry.back : null
        const number = entry.issue === null ? null : issueNumber(entry.issue)
        const error = acts.error(entry.id)
        const way = back !== null && open.has(entry.id) && WAYS.has(back.kind) ? back : null
        const press = () => {
          if (back === null) return
          if (back.kind === 'resume') return copy(back.command)
          if (back.kind === 'stop') return acts.send(entry, { kind: 'stop', plan: back.plan })
          if (back.kind === 'undo_next') return acts.send(entry, { kind: 'undo_next', issues: back.issues })
          setOpen((ids) => new Set(ids.has(entry.id) ? [...ids].filter((id) => id !== entry.id) : [...ids, entry.id]))
        }
        // on a phone the part gives a product most of the second line, so it stands on one of its own
        const where = phone ? entry.product : null
        const item = {
          key: entry.id,
          label: entry.words,
          labelLines: 2 as const,
          detail: said ?? secondLine(entry, (at) => f.time(at)),
          ...(phone || entry.product === null ? {} : { place: entry.product }),
          value: agoWords(entry.at, now),
          valueTooltip: f.dateTime(new Date(entry.at), 'long'),
          ...(back === null
            ? {}
            : { act: { label: BACK_LABEL[back.kind], disabled: acts.pending(entry.id), onClick: press } }),
          ...(error === null && way === null && where === null
            ? {}
            : {
                below: (
                  <div className="grid min-w-0 gap-1 pb-2 text-sm">
                    {where === null ? null : <span className="text-xs text-muted-foreground">{where}</span>}
                    {way === null ? null : (
                      <Way back={way} pending={acts.pending(entry.id)} send={(act) => acts.send(entry, act)} />
                    )}
                    {error === null ? null : <span className="text-muted-foreground">{error}</span>}
                  </div>
                ),
              }),
          data: { 'data-testid': 'settled-row' },
        }
        return number === null
          ? item
          : { ...item, href: navTarget(linkOptions({ to: '/issues/$id', params: { id: number } })) }
      })}
    />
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
