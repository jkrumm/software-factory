import type { DeskPushReply, ErrandReply, NeedItem } from '@software-factory/contract'
import { CheckIcon, CopyIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Section } from '@/components/kit'
import { Alert } from 'basalt-ui/ui/alert'
import { Button } from 'basalt-ui/ui/button'
import { Card, CardBand } from 'basalt-ui/ui/card'
import { approveErrand, finishErrand, pushDesk } from '@/lib/api'
import {
  agoWords,
  alsoWaiting,
  approveWords,
  deskGroups,
  doneWords,
  isApproval,
  macbookCommands,
  NEED_LABEL,
  pushWords,
} from '@/lib/needs'
import { plainExcerpt } from '@/lib/plain'
import { useSettle } from '@/lib/settle'

const ANSWERED = 'Already answered elsewhere'

/** The command to copy: one block, and a button that puts it on the clipboard and says so. */
export function Command({ command }: { command: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard.writeText(command).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    })
  }
  return (
    <div className="flex items-start gap-2 rounded-lg border bg-muted/40 p-2">
      <code className="min-w-0 flex-1 font-mono text-sm wrap-anywhere whitespace-pre-wrap">{command}</code>
      <Button type="button" size="sm" onClick={copy} aria-label="Copy the command">
        {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  )
}

/**
 * The manual override of the desk pass: the same pass the owner's return starts, so every MacBook command that waits is pushed
 * as a dialog, oldest first, one at a time. Shown only while one waits.
 */
export function PushToMacbook({ items, onSent }: { items: readonly NeedItem[]; onSent: (message: string) => void }) {
  const waiting = macbookCommands(items)
  const push = useSettle<void, DeskPushReply>({
    send: () => pushDesk(),
    keys: [['needs'], ['errands']],
    onSent: (reply) => onSent(pushWords(reply)),
  })
  if (waiting === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" variant="primary" disabled={push.disabled} onClick={() => push.send()}>
        Push what waits to my MacBook ({waiting})
      </Button>
      {push.error ? <Alert tone="bad">{push.error}</Alert> : null}
    </div>
  )
}

/** One Errand at the desk: what to do, the command to copy, and the two ways to close it. */
function DeskItem({ item, onSent }: { item: NeedItem; onSent: (message: string) => void }) {
  const keys = [['needs'], ['errands']]
  const done = useSettle<void, ErrandReply>({
    send: () => finishErrand(item.id, ''),
    keys,
    onSent: (reply) => onSent(doneWords(reply)),
    onConflict: () => onSent(ANSWERED),
  })
  const needless = useSettle<void>({
    send: () => finishErrand(item.id, '', 'not_needed'),
    keys,
    onSent: () => onSent('Marked not needed'),
    onConflict: () => onSent(ANSWERED),
  })
  const approve = useSettle<void>({
    send: () => approveErrand(item.id),
    keys,
    onSent: () => onSent(approveWords),
    onConflict: () => onSent(ANSWERED),
  })
  const approval = isApproval(item)
  const busy = done.disabled || needless.disabled || approve.disabled
  const error = done.error ?? needless.error ?? approve.error
  const summary = plainExcerpt(item.summary)
  return (
    <Card flush render={<article aria-label={item.title} />}>
      <CardBand title={item.title} wrap />
      <div className="grid gap-3 px-(--basalt-card-edge) pb-(--basalt-card-edge)">
        <div className="grid gap-1">
          {summary && summary !== item.title ? (
            <p className="text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground">{summary}</p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {[
              item.repo ?? item.source,
              item.need ? NEED_LABEL[item.need] : null,
              item.joined > 0 ? `also awaited by ${alsoWaiting(item)}` : null,
              `raised ${agoWords(item.ageMs)}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {item.screenWait ? <p className="text-sm text-muted-foreground">{item.screenWait}</p> : null}
        {item.tried ? (
          // oxlint-disable-next-line basalt/tw-off-law -- what the last try said, in red as part of the errand; Alert would announce it as an alert at every load and Status takes one verdict word
          <p className="text-sm wrap-anywhere text-destructive">{item.tried}</p>
        ) : null}
        {item.command ? <Command command={item.command} /> : null}
        {approval ? (
          <p className="text-sm text-muted-foreground">
            Approve runs this command on the mini, as the factory&apos;s own user, with no MacBook and no 1Password. It
            vouches for the command above and nothing else.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {approval ? (
            <Button type="button" variant="primary" disabled={busy} onClick={() => approve.send()}>
              Approve
            </Button>
          ) : null}
          <Button
            type="button"
            variant={approval ? 'secondary' : 'primary'}
            disabled={busy}
            onClick={() => done.send()}
          >
            Done
          </Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => needless.send()}>
            Not needed
          </Button>
        </div>
        {error ? <Alert tone="bad">{error}</Alert> : null}
      </div>
    </Card>
  )
}

/**
 * Back at desk: the open Errands grouped by what the owner must physically do (the MacBook, the iPhone, a portal), each
 * with its command to copy and the buttons to close it. The same Errands the list shows, laid out to be worked through.
 */
export function Desk({ items, onSent }: { items: readonly NeedItem[]; onSent: (message: string) => void }) {
  const groups = deskGroups(items)
  return (
    <div className="grid min-w-0 gap-8">
      {groups.map((group) => (
        <Section key={group.host} title={`${group.label} (${group.items.length})`}>
          <div className="grid min-w-0 gap-3">
            {group.items.map((item) => (
              <DeskItem key={item.id} item={item} onSent={onSent} />
            ))}
          </div>
        </Section>
      ))}
    </div>
  )
}
