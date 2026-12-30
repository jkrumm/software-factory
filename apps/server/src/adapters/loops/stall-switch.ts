import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/** The drill's switch, in the data directory: `drill/stall-<loop>` holds that loop's next pass for as long as the file exists. */
const DIR = 'drill'
const PREFIX = 'stall-'
/** `drill/cut-<host>` holds the link to that lead host down for as long as the file exists (`adapters/remote/link.ts`). */
const CUT_PREFIX = 'cut-'

/**
 * What a held pass is held against: `limitMs` is the hang limit the file names (its content, a number of milliseconds), so the
 * drill need not wait out the loop's own limit; null when the file is empty and the loop's own limit stands.
 */
export interface Stall {
  limitMs: number | null
}

/** Whether the file for `loop` exists now, read on every call: the drill puts it down and the boot takes it away. */
export function stallSwitch(dataDir: string): (loop: string) => Stall | null {
  return (loop) => {
    let text: string
    try {
      text = readFileSync(join(dataDir, DIR, `${PREFIX}${loop}`), 'utf8')
    } catch {
      return null
    }
    const limit = Number(text.trim())
    return { limitMs: Number.isInteger(limit) && limit > 0 ? limit : null }
  }
}

/** Whether the link to `host` is cut now, read on every call. */
export function linkCut(dataDir: string, host: string): () => boolean {
  return () => existsSync(join(dataDir, DIR, `${CUT_PREFIX}${host}`))
}

/** Boot: removes every switch (stall and cut), so a stall that outlived its process (a kill, a crash) never holds a pass of the next one. */
export function clearStallSwitches(dataDir: string): void {
  const dir = join(dataDir, DIR)
  try {
    mkdirSync(dir, { recursive: true })
    const switches = [PREFIX, CUT_PREFIX]
    for (const name of readdirSync(dir))
      if (switches.some((prefix) => name.startsWith(prefix))) rmSync(join(dir, name), { force: true })
  } catch (error) {
    console.error(`drill: switches not cleared: ${error instanceof Error ? error.message : String(error)}`)
  }
}
