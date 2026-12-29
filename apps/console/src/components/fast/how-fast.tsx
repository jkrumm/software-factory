import { useControl } from 'basalt-ui'
import { filters, filter } from 'basalt-ui/controls'
import { Section } from 'basalt-ui/page'
import { ByProduct } from '@/components/fast/by-product'
import { Folds } from '@/components/fast/folds'
import { TakesLongest } from '@/components/fast/longest'
import { HeadPart, Part } from '@/components/overview/part'
import { RoomHead } from '@/components/overview/rooms'
import { Page } from '@/components/page'
import { fastFilters } from '@/lib/filters'
import { headSentences, shippedWords } from '@/lib/fast'
import { open } from '@/lib/sealed'
import { ROOMS } from '@/lib/rooms'
import { useWayReading } from '@/queries/now'

const [, , , , , , ROOM] = ROOMS

/**
 * How fast work gets live: every change as a dot by product, what takes longest, and folded under it the targets, what
 * changes to the factory brought and the wasted work (`docs/design/fast.md`).
 */
export function HowFast() {
  const [window] = useControl(fastFilters.field.window)
  const { reading, note } = useWayReading(window)
  const model = open(reading)
  const controls = filters([filter(fastFilters.field.window, 'Window', { as: 'segmented' })])
  const answer = (
    <HeadPart name="way-head" testId="way-head" reading={reading}>
      {(value) => {
        const { title, facts } = headSentences(value)
        return { sentence: title, facts: [facts] }
      }}
    </HeadPart>
  )
  return (
    <Page>
      <RoomHead here={ROOM} reading={reading} answer={answer} controls={controls} {...(note ? { note } : {})}>
        <div className="@container flex min-w-0 flex-col gap-8">
          <Section title="Filed to live, by product" {...(model ? { summary: shippedWords(model.head) } : {})}>
            <Part name="way-products" reading={reading} height={360}>
              {(value) => <ByProduct model={value} />}
            </Part>
          </Section>
          <Part name="way-longest" reading={reading} height={280} stamp={false}>
            {(value) => <TakesLongest model={value} />}
          </Part>
          <Folds model={model} />
        </div>
      </RoomHead>
    </Page>
  )
}
