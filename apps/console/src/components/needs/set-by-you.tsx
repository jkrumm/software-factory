import type { SetByYou } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { CopyIcon } from '@phosphor-icons/react'
import { infoOf } from '@/components/kit'
import { issueNumber, setWords } from '@/lib/needs'

/** The paused Issue or the switched project opens its page; the whole queue's switch has none. */
function targetOf(setting: SetByYou) {
  if (setting.issue)
    return { href: navTarget(linkOptions({ to: '/issues/$id', params: { id: issueNumber(setting.issue) } })) }
  if (setting.repo) return { href: navTarget(linkOptions({ to: '/projects/$name', params: { name: setting.repo } })) }
  return {}
}

/** The command that lifts the setting a row stands for; the server wrote it. */
const liftOf = (settings: readonly SetByYou[], key: string | undefined): string | null =>
  settings.find((setting) => setting.id === key)?.doThis.command ?? null

/** What the owner set himself: one row each, with since when. Nothing here asks anything of him, so no card opens. */
export function SetByYouList({ settings, now }: { settings: readonly SetByYou[]; now: number }) {
  if (settings.length === 0) return null
  return (
    <section aria-label="Set by you" className="min-w-0">
      <RowList
        title="Set by you"
        subtitle={String(settings.length)}
        info={infoOf('set by you')}
        headingLevel={3}
        lines={2}
        separator="hairline"
        bodyRows={settings.length}
        items={settings.map((setting): RowListProps['items'][number] => ({
          key: setting.id,
          label: setting.title,
          value: setWords(setting, now),
          // a switch says who, why and what it does: it wraps, as the whole queue's has no page to read it on
          ...(setting.summary ? { detail: setting.summary } : {}),
          ...(setting.summary && setting.kind !== 'pause' ? { detailLines: 'all' as const } : {}),
          ...targetOf(setting),
        }))}
        actions={[
          {
            id: 'copy-lift',
            label: 'Copy the command that lifts it',
            icon: CopyIcon,
            enabled: (row) => liftOf(settings, row.key) !== null,
            run: (row) => {
              const command = liftOf(settings, row.key)
              if (command)
                navigator.clipboard.writeText(command).catch((error: unknown) => console.warn('Copy failed', error))
            },
          },
        ]}
        inlineActions={1}
      />
    </section>
  )
}
