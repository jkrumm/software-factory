import type { SetByYou } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { InfoHint } from '@/components/kit'
import { issueNumber, setWords } from '@/lib/needs'
import { cn } from 'basalt-ui/core/cn'

const LINK =
  'rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

/** The words of a row: the paused Issue or the switched project opens its page; the whole queue's switch has none. */
function SettingTitle({ setting }: { setting: SetByYou }) {
  const className = `${LINK} min-w-0 truncate text-sm font-medium`
  if (setting.issue)
    return (
      <Link to="/issues/$id" params={{ id: issueNumber(setting.issue) }} className={className}>
        {setting.title}
      </Link>
    )
  if (setting.repo)
    return (
      <Link to="/projects/$name" params={{ name: setting.repo }} className={className}>
        {setting.title}
      </Link>
    )
  return <span className="min-w-0 truncate text-sm font-medium">{setting.title}</span>
}

/** What the owner set himself: one row each, with since when. Nothing here asks anything of him, so no card opens. */
export function SetByYouList({ settings, now }: { settings: readonly SetByYou[]; now: number }) {
  if (settings.length === 0) return null
  return (
    <section aria-labelledby="needs-set-by-you" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
      <div className="flex items-center gap-1">
        <h2 id="needs-set-by-you" className="text-sm font-medium text-muted-foreground">
          Set by you <span className="tabular-nums">{settings.length}</span>
        </h2>
        <InfoHint word="set by you" />
      </div>
      <ul
        className="divide-y rounded-xl bg-card px-3 text-card-foreground"
        style={{ boxShadow: 'var(--basalt-shadow-card)' }}
      >
        {settings.map((setting) => (
          <li key={setting.id} className="flex min-w-0 flex-col gap-0.5 py-2.5">
            <div className="flex min-w-0 items-baseline justify-between gap-3">
              <SettingTitle setting={setting} />
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground" title={setting.since}>
                {setWords(setting, now)}
              </span>
            </div>
            {setting.summary ? (
              // a switch says who, why and what it does: it wraps, as the whole queue's has no page to read it on
              <p
                className={cn(
                  'text-[13px] [overflow-wrap:anywhere] text-muted-foreground',
                  setting.kind === 'pause' && 'line-clamp-1',
                )}
              >
                {setting.summary}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}
