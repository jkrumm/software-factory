import { Meter } from 'basalt-ui/ui/meter'
import { METER_END } from '@/lib/places'

/** The load now against its limit, the tick on the track; nothing without a share. One definition for the Overview and the machines. */
export function LoadMeter({
  name,
  load,
  full = false,
}: {
  name: string
  load: { share: number | null; words: string }
  /** a machine at its limit draws warn; the Overview line never does */
  full?: boolean
}) {
  if (load.share === null) return null
  return (
    <Meter
      bare
      sentence={`${name}: ${load.words} of its limit`}
      value={Math.min(load.share, METER_END)}
      max={METER_END}
      target={1}
      tone={full ? 'warn' : 'neutral'}
    />
  )
}
