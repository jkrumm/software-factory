import type { SetByYou } from '@software-factory/contract'
import { CopyIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { DividedItem, DividedList } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { InfoHint } from '@/components/kit'
import { SayInChat } from '@/components/talk/say-in-chat'
import { issueNumber, setWords } from '@/lib/needs'
import { goOnFor } from '@/lib/product'
import { useThreads } from '@/queries/threads'

/** The paused Issue or the switched project opens its page; the whole queue's switch has none. */
function Title({ setting }: { setting: SetByYou }) {
  const className = 'font-medium wrap-anywhere'
  const link = `${className} inline-flex min-h-6 items-center rounded-sm underline underline-offset-4 focus-ring pointer-coarse:min-h-11`
  if (setting.issue)
    return (
      <Link to="/issues/$id" params={{ id: issueNumber(setting.issue) }} className={link}>
        {setting.title}
      </Link>
    )
  if (setting.repo)
    return (
      <Link to="/projects/$name" params={{ name: setting.repo }} className={link}>
        {setting.title}
      </Link>
    )
  return <p className={className}>{setting.title}</p>
}

const copy = (command: string) =>
  navigator.clipboard.writeText(command).catch((error: unknown) => console.warn('Copy failed', error))

/**
 * What the owner set himself, in the form of the standing words above it: the whole title and reason at every width, since
 * when, and the way to lift it: Undo into the product's chat for a repo's switch, else the command. Nothing here asks
 * anything of him.
 */
export function SetByYouList({ settings, now }: { settings: readonly SetByYou[]; now: number }) {
  const threads = useThreads()
  if (settings.length === 0) return null
  return (
    <section aria-label="Set by you" className="grid min-w-0 gap-1">
      <div className="flex items-center gap-1 text-sm text-muted-foreground">
        <p>Set by you</p>
        <InfoHint word="set by you" />
      </div>
      <DividedList padding="none">
        {settings.map((setting) => {
          const command = setting.doThis.command
          const goOn = setting.kind === 'switch' && threads.data ? goOnFor(setting.repo, threads.data.on) : null
          return (
            <DividedItem key={setting.id}>
              <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 py-3">
                <div className="grid min-w-0 flex-1 basis-60 justify-items-start gap-1">
                  <Title setting={setting} />
                  {setting.summary ? (
                    <p className="text-sm wrap-anywhere text-muted-foreground">{setting.summary}</p>
                  ) : null}
                  <p className="text-sm text-muted-foreground">{setWords(setting, now)}</p>
                </div>
                {goOn ? (
                  <SayInChat to={{ product: goOn.product }} text={goOn.text} label="Undo" />
                ) : command === null || command === undefined ? null : (
                  <Button variant="ghost" size="sm" onClick={() => void copy(command)}>
                    <CopyIcon />
                    Copy the command
                  </Button>
                )}
              </div>
            </DividedItem>
          )
        })}
      </DividedList>
    </section>
  )
}
