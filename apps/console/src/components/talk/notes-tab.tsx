import type { ThreadNoteAuthor, ThreadNotesView } from '@software-factory/contract'
import { useControl } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { Markdown } from 'basalt-ui/content'
import { DividedItem, DividedList, Heading, Prose, QueryState } from 'basalt-ui/page'
import { Button, Pressable } from 'basalt-ui/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { RevisionList } from 'basalt-ui/ui/document-list'
import { Textarea } from 'basalt-ui/ui/textarea'
import { useEffect, useRef, useState } from 'react'
import { Skeleton } from '@/components/kit/skeleton'
import { ApiError, writeThreadNotes } from '@/lib/api'
import { format } from '@/lib/format'
import {
  noteEditStore,
  noteLines,
  NOTE_SECTIONS,
  rebased,
  sameLine,
  withEdit,
  type NoteLine,
  type OpenEdit,
} from '@/lib/notes'
import { plainLine } from '@/lib/talk'
import { useNotesRead, useNoteVersions, useThreadNotes } from '@/queries/threads'

const WHO: Record<ThreadNoteAuthor, string> = { owner: 'you', thread: 'the agent', factory: 'the factory' }

const when = (at: string): string => {
  const then = new Date(at)
  return `${format.date(then, 'day')}, ${format.time(then, { hour: '2-digit', minute: '2-digit' })}`
}

/** How often a write is carried onto a page that moved under it before the two lines are put to him. */
const REBASES = 3

/** The open change and what writes it. */
function useEdit(thread: number) {
  const store = noteEditStore(thread)
  const [edit] = useControl(store)
  const read = useNotesRead(thread)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const set = (next: OpenEdit | null) => {
    setFailed(null)
    store.set(next)
  }
  const write = async (change: OpenEdit, turn: number): Promise<void> => {
    const text = withEdit(change.base, change)
    if (text === change.base) return set(null)
    try {
      await writeThreadNotes(thread, { text, base: change.version })
      await read()
      set(null)
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409) throw error
      const newer = await read()
      if (!newer || newer.version === change.version) throw error
      const carried = rebased(change.base, newer.text, change)
      const on = { ...change, base: newer.text, version: newer.version }
      if ('edit' in carried && turn < REBASES) return await write({ ...on, ...carried.edit }, turn + 1)
      set({ ...on, line: 'theirs' in carried ? carried.theirs : on.line, clash: true })
    }
  }
  const save = (change: OpenEdit) => {
    if (busy) return
    setBusy(true)
    setFailed(null)
    void write({ ...change, clash: false }, 0)
      .catch((error: unknown) => {
        const why = error instanceof ApiError ? error.detail : null
        setFailed(why ? `Not saved: ${why}.` : 'Not saved. Press Enter again.')
        store.set(change)
      })
      .finally(() => setBusy(false))
  }
  return { edit, set, save, failed, busy }
}

type Editing = ReturnType<typeof useEdit>

/** The field of the open line: Enter saves, Esc leaves. */
function Field({ edit, editing, label }: { edit: OpenEdit; editing: Editing; label: string }) {
  const field = useRef<HTMLTextAreaElement>(null)
  // a click on a line opens it to be typed in
  useEffect(() => field.current?.focus(), [])
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Textarea
        ref={field}
        aria-label={label}
        rows={1}
        value={edit.words}
        disabled={editing.busy}
        onValueChange={(words) => editing.set({ ...edit, words })}
        onKeyDown={(event) => {
          if (event.key === 'Escape') editing.set(null)
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            editing.save(edit)
          }
        }}
      />
      <p className="text-xs text-muted-foreground">Enter saves, Esc leaves.</p>
    </div>
  )
}

/** Another wrote the line while he did: both stand, one click takes either. */
function Clash({ edit, editing, by }: { edit: OpenEdit; editing: Editing; by: ThreadNoteAuthor }) {
  const theirs = edit.line ? plainLine(edit.line.words) : null
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-lg bg-muted p-3" data-testid="note-clash">
      <p className="text-sm text-muted-foreground">While you changed it, {WHO[by]} wrote this line.</p>
      <div className="flex min-w-0 flex-col items-start gap-1">
        <p className="min-w-0 wrap-anywhere">{edit.words.trim() === '' ? 'You removed it.' : edit.words}</p>
        <Button size="sm" variant="secondary" disabled={editing.busy} onClick={() => editing.save(edit)}>
          Keep yours
        </Button>
      </div>
      <div className="flex min-w-0 flex-col items-start gap-1">
        <p className="min-w-0 wrap-anywhere">{theirs ?? 'Your line is no longer on the page.'}</p>
        <Button size="sm" variant="secondary" disabled={editing.busy} onClick={() => editing.set(null)}>
          Keep the other
        </Button>
      </div>
    </div>
  )
}

/** The mark a line shows: a number as written, a bullet for the others. */
const markOf = ({ mark }: NoteLine): string => (mark === '' ? '' : /\d/.test(mark) ? mark.trim() : '•')

function Section({
  name,
  lines,
  notes,
  editing,
}: {
  name: OpenEdit['section']
  lines: NoteLine[]
  notes: ThreadNotesView
  editing: Editing
}) {
  const { edit } = editing
  const own = edit?.section === name ? edit : null
  const label = name === 'rest' ? 'Above the headings' : name
  const begin = (line: NoteLine | null) => {
    // two lines that stand against each other are settled first
    if (edit?.clash) return
    const words = line?.words ?? ''
    editing.set({ section: name, line, words, base: notes.text, version: notes.version, clash: false })
  }
  // the line that is open may be gone from a newer page: it stays open all the same
  const begun = own?.line
  const open = begun ? lines.find((one) => sameLine(one, begun)) : undefined
  const field = own ? (
    own.clash ? (
      <Clash edit={own} editing={editing} by={notes.author} />
    ) : (
      <Field edit={own} editing={editing} label={label} />
    )
  ) : null
  const row = (line: NoteLine) =>
    line === open ? (
      field
    ) : (
      <Pressable size="row" className="w-full rounded-ctrl" onClick={() => begin(line)} data-testid="note-line">
        <span className="flex min-w-0 gap-3 text-left">
          {markOf(line) ? <span className="shrink-0 text-muted-foreground tabular-nums">{markOf(line)}</span> : null}
          <span className="min-w-0 text-base wrap-anywhere whitespace-normal">{plainLine(line.words)}</span>
        </span>
      </Pressable>
    )
  return (
    <section className="flex min-w-0 flex-col gap-1" data-testid="note-section" aria-label={label}>
      <p className="px-2 text-sm text-muted-foreground">{label}</p>
      {name === 'Next' && lines.length > 0 ? (
        <DividedList label={label} padding="compact">
          {lines.map((line) => (
            <DividedItem key={line.at}>{row(line)}</DividedItem>
          ))}
        </DividedList>
      ) : (
        lines.map((line) => <div key={line.at}>{row(line)}</div>)
      )}
      {own && !open ? field : null}
      {lines.length === 0 && !own ? (
        <Pressable size="row" className="w-full rounded-ctrl" onClick={() => begin(null)}>
          <span className="text-muted-foreground">Nothing yet. Add a line.</span>
        </Pressable>
      ) : null}
    </section>
  )
}

/** The written versions, the one chosen shown below; Restore writes it as the newest. */
function Versions({ thread, notes }: { thread: number; notes: ThreadNotesView }) {
  const [open, setOpen] = useState(false)
  const [chosen, setChosen] = useState<string | null>(null)
  const [refused, setRefused] = useState(false)
  const read = useNotesRead(thread)
  const versions = useNoteVersions(thread, notes.version, open)
  const list = versions.data?.versions ?? []
  const shown = list.find((one) => String(one.version) === chosen)
  const restore = (id: string) => {
    const old = list.find((one) => String(one.version) === id)
    if (!old) return
    setRefused(false)
    void writeThreadNotes(thread, { text: old.text, base: notes.version }).then(read, () => {
      setRefused(true)
      void read()
    })
  }
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger variant="row">Versions</CollapsibleTrigger>
      <CollapsibleContent>
        <div className="flex min-w-0 flex-col gap-3" data-testid="note-versions">
          {versions.error ? (
            <QueryState
              label="the versions"
              phase={{ tag: 'error', message: versions.error.message, retry: () => void versions.refetch() }}
            />
          ) : null}
          <RevisionList
            label="Versions of the notes"
            revisions={list.map((one) => ({
              id: String(one.version),
              at: new Date(one.at),
              author: WHO[one.author],
              current: one.version === notes.version,
            }))}
            selectedId={chosen}
            onSelect={setChosen}
            onRestore={restore}
          />
          {refused ? <p className="text-sm text-muted-foreground">Not restored: the page changed. Once more?</p> : null}
          {shown ? (
            <Prose density="chat" measure={false} className="min-w-0 rounded-lg bg-muted p-3 wrap-anywhere">
              <Markdown contentTrust="untrusted">{shown.text}</Markdown>
            </Prose>
          ) : null}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** The Notes tab of a chat: what a fresh agent goes on from, each line his to change. */
export function NotesTab({ thread }: { thread: number }) {
  const query = useThreadNotes(thread)
  const editing = useEdit(thread)
  const notes = query.data
  if (!notes) {
    if (query.error)
      return (
        <QueryState
          label="the notes"
          phase={{ tag: 'error', message: query.error.message, retry: () => void query.refetch() }}
        />
      )
    return <Skeleton height={240} width="100%" />
  }
  const lines = noteLines(notes.text)
  const section = (name: OpenEdit['section'], className?: string) => (
    <div className={cn('min-w-0', className)}>
      <Section name={name} lines={lines[name]} notes={notes} editing={editing} />
    </div>
  )
  const [stands, next, decided, purpose, later] = NOTE_SECTIONS
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="notes-tab" data-shot="notes-tab">
      <div className="flex min-w-0 flex-col gap-1 px-2">
        <Heading level={2} size="headline">
          What the next agent is told
        </Heading>
        <p className="text-sm text-muted-foreground">
          If this agent went away now, a fresh one goes on from here. Pick a line to change it.
        </p>
      </div>
      {editing.failed ? <output className="block px-2 text-sm">{editing.failed}</output> : null}
      {/* one column in the order read; on a wide pane the decisions stand beside the rest */}
      <div className="flex min-w-0 flex-col gap-4 @wide:flex-row @wide:items-start @wide:gap-8">
        <div className="contents @wide:flex @wide:max-w-prose @wide:min-w-0 @wide:flex-1 @wide:flex-col @wide:gap-4">
          {section(stands, 'order-1')}
          {section(next, 'order-2')}
          {section(purpose, 'order-4')}
          {section(later, 'order-5')}
          {lines.rest.length > 0 || editing.edit?.section === 'rest' ? section('rest', 'order-6') : null}
        </div>
        {section(decided, 'order-3 @wide:w-72 @wide:shrink-0')}
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="px-2 text-sm text-muted-foreground" data-testid="notes-changed">
          {notes.version === 0
            ? 'Made from the first message of this chat.'
            : `Changed by ${WHO[notes.author]} · ${when(notes.at)}`}
        </p>
        {notes.version > 0 ? <Versions thread={thread} notes={notes} /> : null}
      </div>
    </div>
  )
}
