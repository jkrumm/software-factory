import type { ComponentProps } from 'react'
import { Button } from 'basalt-ui/ui/button'
import { Tooltip } from 'basalt-ui/ui/tooltip'

/**
 * One verdict button: the word on it, what it does to the lead in its tooltip and, for a screen reader, as its description.
 * A disabled verdict remains focusable so its explanation is still available.
 */
export function VerdictButton({
  id,
  consequence,
  children,
  ...props
}: { id: string; consequence: string } & Omit<
  Extract<ComponentProps<typeof Button>, { shape?: 'default' }>,
  'id' | 'aria-describedby'
>) {
  return (
    <>
      <Tooltip label={consequence}>
        <Button {...props} focusableWhenDisabled aria-describedby={id} className="w-full">
          {children}
        </Button>
      </Tooltip>
      <span id={id} className="sr-only">
        {consequence}
      </span>
    </>
  )
}
