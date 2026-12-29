/** The sizes and the one link look the parts of the drawing share. */

export const BAND = 128
/** A change's mark is the shipped one, 12 px. */
export const MARK = 12
/** The px of a station's name, count and usual time above the band. */
export const HEAD = 48
export const SHIPPED_WIDE = 168

/** The line under a count: it opens the list it counted. */
export const COUNT =
  'rounded-sm font-semibold tabular-nums focus-ring underline decoration-muted-foreground/40 underline-offset-4 hover:decoration-foreground pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center'

/** By touch a mark is too small to hit: a station's name is stretched over its whole column instead. */
export const STRETCH = 'pointer-coarse:after:absolute pointer-coarse:after:inset-0 pointer-coarse:after:z-1'
