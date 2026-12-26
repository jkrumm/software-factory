import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { Meter } from 'basalt-ui/ui/meter'
import { OldStamp, Part } from '@/components/overview/part'
import type { Load } from '@/lib/now'
import type { Reading } from '@/lib/sealed'

/** A meter ends a quarter past the limit, so the limit is a tick on the track and what is over it shows. */
const END = 1.25

function LoadMeter({ load }: { load: Load }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 @regular:gap-x-2">
      <span className="text-muted-foreground">{load.name}</span>
      {load.share === null ? null : (
        <span className="w-10 shrink-0 @regular:w-12">
          <Meter
            bare
            sentence={`${load.name}: ${load.words} of its limit`}
            value={Math.min(load.share, END)}
            max={END}
            target={1}
          />
        </span>
      )}
      <span className={cn(load.share === null && 'text-muted-foreground')}>{load.words}</span>
    </span>
  )
}

/** One line: how loaded each machine is and what GitHub still answers, now against the limit; it opens the machines. */
export function Loads({ machines, github }: { machines: Reading<Load[]>; github: Reading<Load[]> }) {
  return (
    <Link
      to="/factory"
      hash="machines"
      aria-label="Load of the machines and GitHub"
      data-testid="overview-loads"
      className="grid min-w-0 grid-cols-2 items-center gap-x-6 gap-y-2 rounded-md text-sm @regular:flex @regular:flex-wrap tabular-nums focus-ring hover:bg-muted"
    >
      <span className="col-span-2 w-full text-xs text-muted-foreground">
        Load against its limit
        <OldStamp reading={machines} />; GitHub by the reads of the hour
        <OldStamp reading={github} />
      </span>
      {[
        { key: 'machines', reading: machines },
        { key: 'github', reading: github },
      ].map(({ key, reading }) => (
        <Part key={key} name={key} reading={reading} height={24} stamp={false} className="contents">
          {(loads) => loads.map((load) => <LoadMeter key={load.key} load={load} />)}
        </Part>
      ))}
    </Link>
  )
}
