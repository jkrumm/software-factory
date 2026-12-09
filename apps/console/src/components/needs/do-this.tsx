import type { DoMachine, DoThis } from '@software-factory/contract'
import { Card } from 'basalt-ui/ui/card'
import { Command } from '@/components/needs/desk'
import { Labelled } from '@/components/needs/headings'

/** Where his hands go, as a label over the steps; an item with nothing to run says it is only to read. */
const MACHINE_LABEL: Record<DoMachine, string> = {
  console: 'In the Console',
  mini: 'On the mini',
  macbook: 'On the MacBook',
  iphone: 'On the iPhone',
  portal: 'In a web portal',
  anywhere: 'In any terminal',
}

/** What to do about the open item: the machine, one to three steps, the command to copy and when it ends by itself. The server built every word. */
export function DoThisBlock({ doThis }: { doThis: DoThis }) {
  return (
    <Card flush render={<section aria-label="Do this" data-testid="do-this" />} className="min-w-0">
      <div className="grid gap-1 p-(--basalt-card-edge)">
        <Labelled label="Do this">
          <p
            data-testid="do-this-machine"
            className="text-xs font-medium tracking-wide text-muted-foreground uppercase"
          >
            {doThis.machine ? MACHINE_LABEL[doThis.machine] : 'Read only'}
          </p>
          <ol className="grid list-decimal gap-1 pl-5 text-sm wrap-anywhere">
            {doThis.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          {doThis.command ? <Command command={doThis.command} /> : null}
          {doThis.ends ? (
            <p data-testid="do-this-ends" className="text-sm text-muted-foreground">
              {doThis.ends}
            </p>
          ) : null}
        </Labelled>
      </div>
    </Card>
  )
}
