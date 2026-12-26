// The owner's words for the machines: the one place a machine gets its name on screen. A file of its own, so that both the
// machines' figures and the accounts' words take them without importing each other.

export const OWNER_WORDS: Partial<Record<string, string>> = { mini: 'mini', vps: 'VPS' }
export const MACBOOK = 'MacBook'

/** A machine named by its key alone, as the subject of a sentence: the accounts' readings carry no presence. */
export const theMachine = (key: string): string => {
  const word = key === 'macbook' ? MACBOOK : OWNER_WORDS[key]
  return word === undefined ? key.charAt(0).toUpperCase() + key.slice(1) : `The ${word}`
}
