import { Loading } from '@/components/loading'
import type { LeadChanges } from '@software-factory/contract'
import { ArrowClockwiseIcon } from '@phosphor-icons/react'
import { useFormat } from 'basalt-ui'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { DiffView } from 'basalt-ui/diff'
import { EmptyState } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { useState } from 'react'
import { clockTime } from '@/lib/agent'
import { ApiError } from '@/lib/api'
import { useLeadChanges } from '@/queries/story'

type ChangedFile = LeadChanges['files'][number]
type Row = NonNullable<RowListProps['items']>[number]

const WITHHELD: Record<NonNullable<ChangedFile['withheld']>, string> = {
  secret: 'not shown: its name says secret',
  binary: 'binary',
  cut: 'too large to show here',
}

type Read = ReturnType<typeof useLeadChanges>

/** What the lead's tree holds beside the default branch, read when he opens it and on "Again". */
export function LeadFiles({ session }: { session: string }) {
  const read = useLeadChanges(session, true)
  return (
    <section aria-label="Changes so far" className="flex flex-col gap-2">
      <div className="flex justify-end text-sm text-muted-foreground">
        <ReadAgain read={read} />
      </div>
      <Files read={read} />
    </section>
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
        <Loading what="the changes" rows={3} />
      ) : read.data.files.length === 0 ? (
        <EmptyState tier="line" cause="Nothing has changed yet." />
      ) : (
        <>
          <ChangedRows files={read.data.files} />
          {read.data.more > 0 ? (
            <p className="pt-2 text-sm text-muted-foreground">{read.data.more} more files are not listed.</p>
          ) : null}
        </>
      )}
    </>
  )
}

function figures(file: ChangedFile, f: ReturnType<typeof useFormat>): string {
  if (file.untracked) return 'new, not tracked'
  return [file.added, file.removed === null ? null : -file.removed]
    .filter((n) => n !== null)
    .map((n) => f.number(n, { signDisplay: 'always' }))
    .join(' ')
}

/** The file's name on up to two lines, and under it why its diff is not shown, then its folder: the reason is never what is cut. */
function named({ path, withheld }: ChangedFile): { label: string; labelLines: 2; detail?: string } {
  const cut = path.lastIndexOf('/')
  const under = [withheld === null ? null : WITHHELD[withheld], cut === -1 ? null : path.slice(0, cut)]
    .filter((part) => part !== null)
    .join(' · ')
  return { label: path.slice(cut + 1), labelLines: 2, ...(under === '' ? {} : { detail: under }) }
}

/** One row per file; a press opens its diff under it, and any number stay open. */
function ChangedRows({ files }: { files: readonly ChangedFile[] }) {
  const f = useFormat()
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const toggle = (path: string) =>
    setOpen((paths) => new Set(paths.has(path) ? [...paths].filter((one) => one !== path) : [...paths, path]))
  return (
    <RowList
      size={72}
      label="Changed files"
      mono
      items={files.map((file): Row => {
        const item = {
          key: file.path,
          ...named(file),
          ...(file.withheld && !file.untracked ? {} : { value: figures(file, f) }),
        }
        const { text } = file
        if (text === null) return item
        const press = { ...item, onClick: () => toggle(file.path) }
        return open.has(file.path) ? { ...press, below: <DiffView patch={text} /> } : press
      })}
    />
  )
}
