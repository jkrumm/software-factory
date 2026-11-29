import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as z from 'zod'
import type { HungPass } from '../../domains/improve/selfwatch-model.ts'

/** What the watchdog leaves for the next boot, in the data directory. */
const EXIT_FILE = 'watchdog-exit.json'

/** The server's launchd label (`deploy/com.jkrumm.software-factory.plist.template`). */
const SERVER_LABEL = 'com.jkrumm.software-factory'

const Exit = z.object({ loop: z.string().min(1), since: z.string(), at: z.string(), drill: z.literal(true).optional() })

const failed = (what: string, error: unknown) =>
  console.error(`watchdog: ${what}: ${error instanceof Error ? error.message : String(error)}`)

/**
 * Writes what the watchdog ends the process over, and marks the restart deliberate as `scripts/deploy.sh` does: one epoch
 * line the dotfiles heartbeat consumes, so a healed hang pages nobody (it honours the line after exit 0 only). Neither
 * write stops the exit: a failed one costs the finding or a false page.
 */
export function leaveWatchdogExit(where: { dataDir: string; home: string }, hung: HungPass): void {
  try {
    mkdirSync(where.dataDir, { recursive: true })
    writeFileSync(join(where.dataDir, EXIT_FILE), `${JSON.stringify(hung)}\n`)
  } catch (error) {
    failed(`${EXIT_FILE} not written`, error)
  }
  try {
    const marks = join(where.home, '.local', 'state', 'devhost', 'deliberate-restart')
    mkdirSync(marks, { recursive: true })
    appendFileSync(join(marks, SERVER_LABEL), `${Math.floor(Date.now() / 1000)}\n`)
  } catch (error) {
    failed('restart not marked deliberate', error)
  }
}

/** Reads and removes what the last process left, or null: no watchdog exit, or a file that cannot be read (removed too). */
export function takeWatchdogExit(dataDir: string): HungPass | null {
  const path = join(dataDir, EXIT_FILE)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failed(`${EXIT_FILE} not read`, error)
    return null
  }
  try {
    rmSync(path, { force: true })
    return Exit.parse(JSON.parse(text))
  } catch (error) {
    failed(`${EXIT_FILE} not taken`, error)
    return null
  }
}
