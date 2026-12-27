import type { LeadChanges } from '@software-factory/contract'
import { ArrowClockwiseIcon, CaretDownIcon, CaretRightIcon } from '@phosphor-icons/react'
import { DiffView } from 'basalt-ui/diff'
import { DividedItem, DividedList } from 'basalt-ui/page'
import { Button, Pressable } from 'basalt-ui/ui/button'
import { Num } from 'basalt-ui/ui/num'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { useState } from 'react'
import { Section } from '@/components/kit/section'
import { clockTime } from '@/lib/agent'
import { ApiError } from '@/lib/api'
import { useLeadChanges } from '@/queries/story'

type ChangedFile = LeadChanges['files'][number]

const WITHHELD: Record<NonNullable<ChangedFile['withheld']>, string> = {
  secret: 'not shown: its name says secret',
  binary: 'binary',
  cut: 'too large to show here',
}

type Read = ReturnType<typeof useLeadChanges>

/** What the lead's tree holds beside the default branch, read when he opens it and on "Again". */
export function ChangesSoFar({ session }: { session: string }) {
  const read = useLeadChanges(session, true)
  return (
    <Section title="Changes so far" aside={<ReadAgain read={read} />}>
      <Files read={read} />
    </Section>
  )
}

/** The same over the page, where it is too narrow to stand beside the story. */
export function ChangesSheet({
  session,
  open,
  onOpenChange,
}: {
  session: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const read = useLeadChanges(session, open)
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent title="Changes so far">
        <div className="flex justify-end text-sm text-muted-foreground">
          <ReadAgain read={read} />
        </div>
        <Files read={read} />
      </SheetContent>
    </Sheet>
  )
}

function ReadAgain({ read }: { read: Read }) {
  return (
    <span className="flex items-center gap-2">
      {read.data ? <span className="tabular-nums">{clockTime(read.data.at)}</span> : null}
      <Button variant="ghost" size="sm" disabled={read.isFetching} onClick={() => void read.refetch()}>
        <ArrowClockwiseIcon />
        Again
      </Button>
    </span>
  )
}

function Files({ read }: { read: Read }) {
  const gone = read.error instanceof ApiError && read.error.detail === 'ended'
  return (
    <>
      {read.error ? (
        <p className="text-sm text-muted-foreground">
          {gone ? 'Its worktree is gone.' : 'The changes could not be read. Press Again.'}
        </p>
      ) : !read.data ? (
        <div aria-busy="true" aria-label="Reading the changes" className="h-24" data-skeleton />
      ) : read.data.files.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing has changed yet.</p>
      ) : (
        <>
          <DividedList label="Changed files">
            {read.data.files.map((file) => (
              <DividedItem key={file.path}>
                <FileRow file={file} />
              </DividedItem>
            ))}
          </DividedList>
          {read.data.more > 0 ? (
            <p className="pt-2 text-sm text-muted-foreground">{read.data.more} more files are not listed.</p>
          ) : null}
        </>
      )}
    </>
  )
}

function FileRow({ file }: { file: ChangedFile }) {
  const [open, setOpen] = useState(false)
  const figures = file.untracked ? (
    <span className="text-muted-foreground">new, not tracked</span>
  ) : file.withheld ? (
    <span className="text-muted-foreground">{WITHHELD[file.withheld]}</span>
  ) : (
    <span className="flex gap-2">
      <Num tone="good" value={file.added} format={{ signDisplay: 'always' }} />
      <Num tone="bad" value={file.removed === null ? null : -file.removed} format={{ signDisplay: 'always' }} />
    </span>
  )
  const name = <span className="min-w-0 flex-1 text-left font-mono text-xs wrap-anywhere">{file.path}</span>
  if (file.text === null) {
    return (
      <p className="flex items-baseline gap-3 py-2 text-sm">
        {name}
        {figures}
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      <Pressable size="row" className="w-full" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="flex w-full min-w-0 items-baseline gap-3 text-sm">
          {open ? <CaretDownIcon /> : <CaretRightIcon />}
          {name}
          {figures}
        </span>
      </Pressable>
      {open ? <DiffView patch={file.text} /> : null}
    </div>
  )
}
