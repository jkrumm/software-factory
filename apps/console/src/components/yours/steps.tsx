import { HIDDEN_STEP } from '@software-factory/contract'
import { DividedItem, DividedList } from 'basalt-ui/page'
import { buttonVariants } from 'basalt-ui/ui/button'
import { CopyButton } from 'basalt-ui/ui/copy-button'
import type { ReactNode } from 'react'
import { stepParts } from '@/lib/yours'

/**
 * The steps, numbered. A web address gets Open, a name or line in backticks Copy. Without written steps the command is
 * the step; with them it is copied at the step the page keeps under the whole text, else below the list.
 */
export function Steps({
  steps,
  command,
  phone,
  run = null,
  shown = false,
}: {
  /** the command is printed under the steps: what Run runs stands where he presses it */
  shown?: boolean
  /** his Run, at the step that holds the command */
  run?: ReactNode
  steps: readonly string[]
  command: string | null
  /** a command is not run from a phone: it is named as the MacBook's, with no button to copy it */
  phone: boolean
}) {
  const hidden = steps.indexOf(HIDDEN_STEP)
  const commandRow = (here: string) => ({
    words: shown
      ? 'Press Run. It runs the command below.'
      : `${phone ? 'Run the command at the MacBook.' : here} It reads under The whole text.`,
    url: null,
    copy: phone ? null : command,
  })
  const rows = steps.map((step, index) => {
    const parts = stepParts(step)
    return index === hidden && command !== null ? commandRow('Copy the command and run it.') : parts
  })
  if (command !== null && steps.length === 0) rows.push(commandRow('Run the command.'))
  if (rows.length === 0) return null
  return (
    <div className="grid justify-items-start gap-3">
      <div className="justify-self-stretch rounded-xl bg-muted/40 px-4" data-testid="matter-steps">
        <DividedList padding="none">
          {rows.map((row, index) => (
            // two hidden steps read the same, so the place is part of the key
            <DividedItem key={`${index} ${row.words}`}>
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
                {command !== null && row.copy === command ? run : null}
                {row.copy === null ? null : (
                  <CopyButton
                    value={row.copy}
                    showLabel
                    label={row.copy === command ? 'the command' : row.words}
                    variant="secondary"
                  />
                )}
              </div>
            </DividedItem>
          ))}
        </DividedList>
      </div>
      {shown && command !== null ? (
        <code
          className="justify-self-stretch font-mono text-sm wrap-anywhere whitespace-pre-wrap"
          data-testid="matter-command"
        >
          {command}
        </code>
      ) : null}
      {command === null || steps.length === 0 || hidden !== -1 ? null : (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-muted-foreground">The command for these steps:</span>
          {phone ? (
            <span className="text-sm text-muted-foreground">at the MacBook</span>
          ) : (
            <>
              {run}
              <CopyButton value={command} showLabel label="the command" variant="secondary" />
            </>
          )}
        </div>
      )}
    </div>
  )
}
