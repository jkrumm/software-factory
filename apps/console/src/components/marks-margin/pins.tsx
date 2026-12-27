import { Button } from 'basalt-ui/ui/button'
import { vars } from 'basalt-ui/core/cn'

export interface Pin {
  id: string
  n: number
  /** from the top left of the document it stands on */
  top: number
  left: number
}

/**
 * The numbers standing at the passages and on the pictures of a document. They lie over the text, never inside it: the
 * text a quote is found in holds no number.
 */
export function Pins({ pins, onOpen }: { pins: readonly Pin[]; onOpen: (id: string) => void }) {
  return pins.map((pin) => (
    // drawn at three quarters: a number of the button's own height would lie on the letters under it
    <span
      key={pin.id}
      className="absolute top-(--top) left-(--left) scale-75 pointer-coarse:scale-100"
      style={vars({ '--top': `${pin.top}px`, '--left': `${pin.left}px` })}
    >
      <Button
        type="button"
        variant="primary"
        shape="round"
        size="sm"
        aria-label={`Comment ${pin.n}`}
        data-pin={pin.id}
        data-basalt-hit=""
        onClick={(event) => {
          event.stopPropagation()
          onOpen(pin.id)
        }}
      >
        {pin.n}
      </Button>
    </span>
  ))
}
