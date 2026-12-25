/** Who can see a shipped change, the widest audience first: a change others and the owner can see is `others`. */
export const SEEN_BY = ['others', 'him', 'library', 'agents', 'nobody'] as const
export type SeenBy = (typeof SEEN_BY)[number]
