import { useConnection } from '@/lib/connection'
import { timeWords } from '@/lib/sealed'

/** Under a page's head while the server cannot be reached: how old what he sees is. */
export function OfflineWords() {
  const { offline, newestDataAt, now } = useConnection()
  if (!offline || newestDataAt === 0) return null
  return (
    <p data-testid="offline-words" className="m-0 text-sm text-muted-foreground tabular-nums">
      You see the page as it was at {timeWords(new Date(newestDataAt).toISOString(), now)}.
    </p>
  )
}
