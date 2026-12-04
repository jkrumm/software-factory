import { useState } from 'react'
import { Button } from 'basalt-ui/ui/button'
import { ageWords } from '@/lib/age'
import { useConnection } from '@/lib/connection'
import { updateNow, useUpdatePhase } from '@/lib/update'

/**
 * The two things the Console says above the screen, and only when they are true: a new version that has not taken for two
 * minutes (one button), and a read of the screen or the frame that is older than it polls for. Both lines hold no height when
 * there is nothing to say.
 */
export function Notices() {
  const phase = useUpdatePhase()
  const { stale } = useConnection()
  const [pressed, setPressed] = useState(false)
  // the screen's own oldest read, else the frame's: nothing else says that one is old
  const oldest = stale.find((read) => !read.frame) ?? stale[0]
  return (
    <>
      {phase === 'stuck' ? (
        <div className="@container shrink-0">
          <div
            role="alert"
            className="flex items-center gap-3 border-b bg-muted px-4 py-1.5 text-sm @wide:px-8"
            data-testid="update-notice"
          >
            <span className="min-w-0 flex-1">A new version of the Console is ready but has not taken over.</span>
            <Button
              size="sm"
              variant="secondary"
              disabled={pressed}
              onClick={() => {
                setPressed(true)
                void updateNow()
              }}
            >
              Update now
            </Button>
          </div>
        </div>
      ) : null}
      {oldest ? (
        <div className="@container shrink-0">
          <output
            className="block border-b bg-muted px-4 py-1 text-xs text-muted-foreground @wide:px-8"
            data-testid="stale-notice"
          >
            This screen shows data from {ageWords(oldest.ageMs)} ({oldest.label}).
          </output>
        </div>
      ) : null}
    </>
  )
}
