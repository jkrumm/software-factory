import { MACBOOK, OWNER_WORDS } from '@software-factory/contract'

// A file of its own, so that both the machines' figures and the accounts' words take it without importing each other.

/** A machine named by its key alone, as the subject of a sentence: the accounts' readings carry no presence. */
export const theMachine = (key: string): string => {
  const word = key === 'macbook' ? MACBOOK : OWNER_WORDS[key]
  return word === undefined ? key.charAt(0).toUpperCase() + key.slice(1) : `The ${word}`
}
