import type { ErrandId } from './errand.ts'

/** The note an Errand closes under when it is joined into another: how the survivor knows what it took over. */
export const joinedNote = (into: ErrandId): string => `Superseded: joined to ${into}`
