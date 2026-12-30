import { Markdown } from 'basalt-ui/content'
import { Prose } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { useState, type ReactNode } from 'react'
import { Part } from '@/components/talk/ending'
import { format } from '@/lib/format'
import { freshReason, type ThinLine, toldParts } from '@/lib/talk'
import { useTold } from '@/queries/threads'

/** Words between two rules: it says that something happened and asks nothing. */
function Ruled({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-3 text-xs text-muted-foreground">
      <span className="h-px min-w-4 flex-1 bg-border @max-regular:hidden" />
      <p className="min-w-0 text-center @max-regular:flex-1">{children}</p>
      <span className="h-px min-w-4 flex-1 bg-border @max-regular:hidden" />
    </div>
  )
}

/** A message of the factory to the agent: what happened, when, and the whole text on a click. */
export function Told({ line, time, text }: { line: string; time: string; text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="talk-factory">
      <Ruled>
        <span className="text-foreground">{line}</span>
        <span className="tabular-nums">{` · ${time}`}</span>{' '}
        <Button variant="link" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          What it was told
        </Button>
      </Ruled>
      {open ? (
        <p
          className="min-w-0 rounded-lg bg-muted p-3 text-sm wrap-anywhere whitespace-pre-wrap"
          data-testid="talk-told"
        >
          {/* the parts of one stored text never move: its place is its key */}
          {toldParts(text).map((part, index) => (
            <Part key={`${index}${part.text}`} part={part} />
          ))}
        </p>
      ) : null}
    </div>
  )
}

/** A change of agent, with the text the fresh one was told on a click. */
function Fresh({ thread, line }: { thread: number; line: Extract<ThinLine, { kind: 'fresh' }> }) {
  const [open, setOpen] = useState(false)
  const told = useTold(thread, line.renewal.id, open)
  const reason = freshReason(line.renewal)
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="talk-fresh">
      <Ruled>
        <span className="text-foreground">A fresh agent goes on</span>
        {reason ? ` · ${reason}` : ''}{' '}
        <Button variant="link" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          What it was told
        </Button>
      </Ruled>
      {open ? (
        <div className="min-w-0 rounded-lg bg-muted p-3" data-testid="talk-told">
          {told.data?.told ? (
            <Prose density="chat" measure={false} className="min-w-0 wrap-anywhere">
              <Markdown contentTrust="untrusted">{told.data.told}</Markdown>
            </Prose>
          ) : (
            <p className="text-sm text-muted-foreground">
              {told.data ? 'What it was told was not kept.' : told.error ? 'This could not be read.' : 'Reading'}
            </p>
          )}
        </div>
      ) : null}
    </div>
  )
}

export function Thin({ thread, line }: { thread: number; line: ThinLine }) {
  if (line.kind === 'fresh') return <Fresh thread={thread} line={line} />
  return (
    <div data-testid={line.kind === 'looks' ? 'talk-looks' : 'talk-tidied'}>
      <Ruled>
        {line.kind === 'looks'
          ? `${line.count} regular ${line.count === 1 ? 'look' : 'looks'}, last ${format.time(line.last, { hour: '2-digit', minute: '2-digit' })}`
          : 'Tidied its memory'}
      </Ruled>
    </div>
  )
}
