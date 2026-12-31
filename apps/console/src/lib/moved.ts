// What the address just followed said about a move, kept until the shell is on screen to show it.

let waiting: string | undefined

export const keepMoved = (words: string): void => {
  waiting = words
}

export function takeMoved(): string | undefined {
  const words = waiting
  waiting = undefined
  return words
}

/** The tabs Chain and Figures went on 31 December 2026: their addresses say what moved until this day. */
export const MOVED_SAID_UNTIL = Date.parse('2027-01-08T00:00:00Z')
