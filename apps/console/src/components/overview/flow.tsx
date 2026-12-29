import { cn } from 'basalt-ui/core/cn'
import { useNow } from 'basalt-ui'
import { Moved } from '@/components/flow/moved'
import { Picture } from '@/components/flow/picture'
import { Part } from '@/components/overview/part'
import type { FlowPicture } from '@/lib/flow-picture'
import type { Reading } from '@/lib/sealed'

/**
 * Flow: what comes in, where each change stands by its time against the usual, what came back and who acts, then what just
 * moved. Grey as a whole where one of its reads is old.
 */
export function Flow({ reading }: { reading: Reading<FlowPicture> }) {
  const now = useNow(30_000)
  return (
    <section aria-label="Flow" data-shot="flow" className="@container min-w-0">
      <Part name="flow" reading={reading} height={720}>
        {(picture, { old }) => (
          <div className={cn('flex min-w-0 flex-col gap-8', old && 'grayscale')}>
            <Picture picture={picture} old={old} now={now} />
            <Moved moves={picture.moves} />
          </div>
        )}
      </Part>
    </section>
  )
}
