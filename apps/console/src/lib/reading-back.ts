import { createContext } from 'react'

/** The way back from a document's own page, to where he came from. */
export const ReadingBack = createContext<(() => void) | undefined>(undefined)
