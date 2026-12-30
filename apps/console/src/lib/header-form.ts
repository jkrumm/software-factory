import { usePhone, useSizeClass } from 'basalt-ui/page'

/** How the status at the top right is drawn: named bars on a desk, two groups on a tablet, bars alone on a phone. */
export type HeaderForm = 'full' | 'groups' | 'bars'

export function useHeaderForm(): HeaderForm {
  const narrow = useSizeClass() === 'compact'
  const phone = usePhone()
  if (!narrow) return 'full'
  return phone ? 'bars' : 'groups'
}
