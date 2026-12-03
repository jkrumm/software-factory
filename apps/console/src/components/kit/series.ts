import { BASALT } from 'basalt-ui/tokens'
import tokens from '@/basalt.tokens'

/** A token reference as a chart's series colour: the variable already follows the scheme. */
const token = (ref: string) => ({ light: ref, dark: ref })

/** The colours a Console chart draws a series in: the series file's slot 1, slot 9 (the quiet ink) and the inks. */
export const SERIES = {
  first: tokens.series.console.s1,
  quiet: token(BASALT.inkMuted),
  ink: token(BASALT.ink),
  faint: token(BASALT.inkFaint),
  warn: token(BASALT.warn),
}

/** The colour of a palette slot for an HTML mark: 1 to 8 are the series file's pairs, 9 is the quiet "Other". */
export const seriesColour = (slot: number): string => {
  const n = Math.max(1, Math.min(9, slot))
  return n === 9 ? BASALT.inkMuted : `var(--basalt-console-s${n})`
}
