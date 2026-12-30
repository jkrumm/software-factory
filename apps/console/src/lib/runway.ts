// How long queued work lasts, in words. Nothing here fetches or draws.

/** Hours in a cell or a figure: "under 1 h", "5 h", "2 d". */
export const hoursWords = (hours: number): string => {
  if (hours < 1) return 'under 1 h'
  // under a day stays under 24 h: a runway that asks for a plan never reads as a whole day
  if (hours < 24) return `${Math.min(23, Math.round(hours))} h`
  if (hours < 48) return `${Math.round(hours)} h`
  return `${Math.round(hours / 24)} d`
}
