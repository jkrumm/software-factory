/** A series and its labels as basalt-ui's small marks take them. */
export const sparkPoints = (values: readonly (number | null)[], labels?: readonly string[]) =>
  values.map((value, index) => ({ value, label: labels?.[index] }))
