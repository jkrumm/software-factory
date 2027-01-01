/** `gate_<n>`: how an owner gate is named to a person. */
export const gateRef = (id: number): string => `gate_${id}`

/** The number of `gate_<n>` or `<n>`; null for anything else. */
export function gateNumber(text: string): number | null {
  const digits = /^(?:gate_)?([1-9][0-9]{0,14})$/.exec(text)?.[1]
  return digits === undefined ? null : Number(digits)
}
