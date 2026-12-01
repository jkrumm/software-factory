/** A figure within this share of the one it was filed against has not moved: the one rule of flat, for every loop and the retro. */
const FLAT_WITHIN = 0.1

/** Whether a relative change (`(after - before) / |before|`) is flat. */
export const isFlat = (change: number): boolean => Math.abs(change) < FLAT_WITHIN
