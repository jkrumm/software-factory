import { newChoice, newNameOf } from './for-picker.ts'

/** What a chat is for, as the server takes it: one product is its home, several have none, nothing is a talk. */
export const forBody = (chosen: readonly string[]) => {
  const newProduct = chosen.length === 1 ? newNameOf(chosen[0] ?? '') : null
  // a new product has no slug yet: its name goes, and no home
  if (newProduct !== null) return { product: null, products: [], newProduct }
  return {
    product: chosen.length === 1 ? (chosen[0] ?? null) : null,
    products: chosen.length === 1 ? [] : [...chosen],
  }
}

/** What a kept new chat was for, as "For" holds it: `forBody` the other way round. */
export const choiceOf = (kept: {
  product?: string | null | undefined
  products?: readonly string[] | undefined
  newProduct?: string | undefined
}): string[] => {
  if (kept.newProduct !== undefined) return [newChoice(kept.newProduct)]
  return kept.product ? [kept.product] : [...(kept.products ?? [])]
}
