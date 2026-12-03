/** The tones the kit paints state with. A tone is chosen by the caller or an explicit map, never derived from a word. */
export type Tone = 'good' | 'warn' | 'bad' | 'accent' | 'neutral'

/** Text in a tone: used on a tint of the same tone, never as a series colour. The `-text` tokens (styles/index.css) are darker than the mark colour in the light scheme so it holds AA. */
export const TONE_TEXT: Record<Tone, string> = {
  good: 'text-[color:var(--basalt-good)]',
  warn: 'text-[color:var(--basalt-warn)]',
  bad: 'text-[color:var(--basalt-bad)]',
  accent: 'text-[color:var(--basalt-brand)]',
  neutral: 'text-[color:var(--basalt-ink)]',
}

/** The 12 % tint a tone's text sits on. */
export const TONE_TINT: Record<Tone, string> = {
  good: 'bg-[color-mix(in_srgb,var(--basalt-good)_12%,transparent)]',
  warn: 'bg-[color-mix(in_srgb,var(--basalt-warn)_12%,transparent)]',
  bad: 'bg-[color-mix(in_srgb,var(--basalt-bad)_12%,transparent)]',
  accent: 'bg-[color-mix(in_srgb,var(--basalt-brand)_12%,transparent)]',
  neutral: 'bg-[color-mix(in_srgb,var(--basalt-ink-faint)_12%,transparent)]',
}

/** The colour of a mark (a line, a fill) in a tone, as a CSS value. */
export const TONE_MARK: Record<Tone, string> = {
  good: 'var(--basalt-good)',
  warn: 'var(--basalt-warn)',
  bad: 'var(--basalt-bad)',
  accent: 'var(--basalt-brand)',
  neutral: 'var(--basalt-ink-muted)',
}

/** A mark colour at a share of its strength, over whatever sits behind. */
export const mix = (colour: string, percent: number): string => `color-mix(in srgb, ${colour} ${percent}%, transparent)`

/** A meter takes the warn tone from this share of its ceiling. */
const METER_WARN_AT = 0.75
/** A meter takes the bad tone from this share of its ceiling. */
const METER_BAD_AT = 0.9

/** A whole percent as a meter's readout; figure spaces hold its width, so bars in a column end at one place. */
export const meterPercent = (percent: number): string => `${String(Math.round(percent)).padStart(3, '\u2007')} %`

/** Graphite below 75 %, warn from 75 %, bad from 90 %; a meter has no series colour. */
export function meterTone(share: number): Tone {
  if (share >= METER_BAD_AT) return 'bad'
  if (share >= METER_WARN_AT) return 'warn'
  return 'neutral'
}
