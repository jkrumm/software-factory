import { DividedItem, DividedList } from 'basalt-ui/page'
import { CopyButton } from 'basalt-ui/ui/copy-button'
import { buttonVariants } from 'basalt-ui/ui/button'
import { stepParts } from '@/lib/yours'

/** The steps, numbered. A web address gets Open, a name or line in backticks Copy, and the command is the last step. */
export function Steps({ steps, command }: { steps: readonly string[]; command: string | null }) {
  const rows = [
    ...steps.map((step) => ({ key: step, ...stepParts(step) })),
    ...(command === null
      ? []
      : [{ key: command, words: 'Run the command. It reads under The whole text.', url: null, copy: command }]),
  ]
  if (rows.length === 0) return null
  return (
    <div className="rounded-xl bg-muted/40 px-4" data-testid="matter-steps">
      <DividedList padding="none">
        {rows.map((row, index) => (
          <DividedItem key={row.key}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
              <span className="w-6 shrink-0 text-center text-sm text-muted-foreground tabular-nums">{index + 1}</span>
              <span className="min-w-48 flex-1 wrap-anywhere">{row.words}</span>
              {row.url === null ? null : (
                <a
                  href={row.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonVariants({ size: 'sm', variant: index === 0 ? 'primary' : 'secondary' })}
                >
                  Open
                </a>
              )}
              {row.copy === null ? null : (
                <CopyButton value={row.copy} showLabel label={row.words} variant="secondary" />
              )}
            </div>
          </DividedItem>
        ))}
      </DividedList>
    </div>
  )
}
