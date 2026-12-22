import { alpha, BASALT } from 'basalt-ui/tokens'
import tokens from '@/basalt.tokens'

/** A token reference as a chart's series colour: the variable already follows the scheme. */
const token = (ref: string) => ({ light: ref, dark: ref })

/** The colours a Console chart draws a series in: the series file's slot 1, slot 9 (the quiet ink) and the inks. */
export const SERIES = {
  first: tokens.series.console.s1,
  quiet: token(BASALT.inkMuted),
  ink: token(BASALT.ink),
  faint: token(BASALT.inkFaint),
  /** nothing was measured: a band barely there */
  blank: token(alpha(BASALT.inkMuted, 0.18)),
  warn: token(BASALT.warn),
}
