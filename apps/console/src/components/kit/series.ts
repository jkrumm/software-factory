import { alpha, BASALT } from 'basalt-ui/tokens'
import tokens from '@/basalt.tokens'

/** A token reference as a chart's series colour: the variable already follows the scheme. */
const token = (ref: string) => ({ light: ref, dark: ref })

/** The colours a Console chart draws a series in: the series file's slot 1, slot 9 (the quiet ink) and the inks. */
export const SERIES = {
  first: tokens.series.console.s1,
  /** every bar that names no kind: grey is normal */
  bar: tokens.series.console.bar,
  quiet: token(BASALT.inkMuted),
  ink: token(BASALT.ink),
  faint: token(BASALT.inkFaint),
  /** the usual day, a thin line behind today's figures */
  usual: token(alpha(BASALT.inkMuted, 0.45)),
  /** a state that is not the answer (away, off, full): the same quiet grey in both schemes, under the ink's weight */
  idle: token(alpha(BASALT.inkMuted, 0.5)),
  /** nothing was measured: a band barely there */
  blank: token(alpha(BASALT.inkMuted, 0.18)),
  /** an hour with no agent: the strip's track, hardly seen */
  none: token(alpha(BASALT.ink, 0)),
  /** agents at work in an hour: one, two to three, four or more */
  shade1: token(alpha(BASALT.ink, 0.32)),
  shade2: token(alpha(BASALT.ink, 0.5)),
  shade3: token(alpha(BASALT.ink, 0.85)),
  warn: token(BASALT.warn),
  /** a run that failed */
  bad: token(BASALT.bad),
}
