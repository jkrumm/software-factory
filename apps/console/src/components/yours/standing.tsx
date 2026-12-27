import type { SetByYou } from '@software-factory/contract'
import { ArrowUUpLeftIcon } from '@phosphor-icons/react'
import { useFormat, useNow } from 'basalt-ui'
import { DividedItem, DividedList } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { useState } from 'react'
import { Fold } from '@/components/kit'
import { keptLine } from '@/lib/marks'
import { useKeptMarks } from '@/queries/marks'
import { useNeeds } from '@/queries/needs'
import { KeptMarks } from './kept-marks.tsx'
import { SetByYouList } from './set-by-you.tsx'
import { useTakeBack } from './take-back.ts'

/**
 * The foot of Yours: one closed line over everything he told the factory to keep to, his standing words first, then the
 * switches, pauses and settings he set himself; under it the line of the kept marks. Nothing here asks anything of him.
 */
export function Standing() {
  const needs = useNeeds()
  const marks = useKeptMarks()
  const now = useNow(30_000)
  const settings = needs.data?.setByYou ?? []
  const words = settings.filter((setting) => setting.kind === 'permission')
  const set = settings.filter((setting) => setting.kind !== 'permission')
  return (
    <div className="flex max-w-3xl min-w-0 flex-col gap-2 empty:hidden" data-testid="standing">
      {!needs.data && needs.error ? (
        <p className="text-sm text-muted-foreground">What you told it to keep to could not be read.</p>
      ) : null}
      {settings.length === 0 ? null : (
        <Fold title={`What you told it to keep to, ${settings.length}`} quiet>
          <div className="flex min-w-0 flex-col gap-4">
            {words.length === 0 ? null : (
              <DividedList padding="none">
                {words.map((word) => (
                  <DividedItem key={word.id}>
                    <Word word={word} />
                  </DividedItem>
                ))}
              </DividedList>
            )}
            <SetByYouList settings={set} now={now} />
          </div>
        </Fold>
      )}
      <KeptMarks line={keptLine(marks.data?.marks ?? [])} />
    </div>
  )
}

const usedWords = (used: number): string =>
  used === 0 ? 'not used yet' : used === 1 ? 'used once' : `used ${used} times`

/** One standing word: his words, what they cover, since when and how often used, and the way to take it back. */
function Word({ word }: { word: SetByYou }) {
  const f = useFormat()
  const takeBack = useTakeBack()
  const [busy, setBusy] = useState(false)
  const since = word.since === null ? '' : `Since ${f.date(new Date(word.since), 'long')}, `
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 py-3">
      <div className="grid min-w-0 flex-1 basis-60 gap-1">
        <p className="font-medium wrap-anywhere whitespace-pre-line">{word.title}</p>
        <p className="text-sm wrap-anywhere text-muted-foreground">{word.summary}</p>
        <p className="text-sm text-muted-foreground">{`${since}${usedWords(word.used ?? 0)}`}</p>
      </div>
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          void takeBack([word.id], `Taken back. It comes to you again: ${word.summary}`).finally(() => setBusy(false))
        }}
      >
        <ArrowUUpLeftIcon />
        Take back
      </Button>
    </div>
  )
}
