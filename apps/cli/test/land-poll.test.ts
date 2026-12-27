// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { calls, land, state, useLandWorld } from './land-support.ts'

/** The gaps between the CI reads of `factory land` (land-support.ts), read off the timers of the land itself. */
setDefaultTimeout(60_000)
useLandWorld()

/** Every timer of the land goes into the fakes' call log, so each gap stands between the reads around it. */
const TIMERS = `import { appendFileSync } from 'node:fs'
const real = globalThis.setTimeout
globalThis.setTimeout = Object.assign((...args: Parameters<typeof real>) => {
  appendFileSync(\`\${process.env.LAND_STATE}/calls\`, \`timer \${args[1]}\\n\`)
  return real(...args)
}, real)
`

/** Checks: pending, but the second read names a rate limit and the fourteenth and later are green. */
const GH = `#!/bin/sh
if [ "$1 $2" = "pr checks" ]; then
  n=$(($(cat "$LAND_STATE/reads" 2>/dev/null || echo 0) + 1))
  echo "$n" > "$LAND_STATE/reads"
  [ "$n" = 2 ] && { echo "gh $*" >> "$LAND_STATE/calls"; echo "gh: API rate limit exceeded for user ID 1" >&2; exit 1; }
  [ "$n" -lt 14 ] && { echo "gh $*" >> "$LAND_STATE/calls"; echo '[{"name":"ci","bucket":"pending"}]'; exit 0; }
fi
exec "$(dirname "$0")/gh-world" "$@"
`

describe('the gap between CI reads', () => {
  test('grows while CI runs, is the longest after a rate limit and the base before the confirming read', async () => {
    const gh = join(state, '..', 'bin', 'gh')
    await rename(gh, `${gh}-world`)
    await writeFile(gh, GH)
    await chmod(gh, 0o755)
    const timers = join(state, 'timers.ts')
    await writeFile(timers, TIMERS)
    const base = 101
    const result = await land([], { FACTORY_LAND_POLL_MS: String(base), LAND_PRELOAD: timers }).done
    expect({ code: result.code, err: result.code === 0 ? '' : result.err }).toEqual({ code: 0, err: '' })
    // the first timer of a gap's size after each read of the checks, none for the last read of a wait
    const gaps = (await calls())
      .split(/^gh pr checks.*$/m)
      .slice(1)
      .map((after) =>
        [...after.matchAll(/^timer (\d+(?:\.\d+)?)$/gm)]
          .map((found) => Number(found[1]))
          .find((ms) => ms >= base && ms <= base * 4 && (ms * 4) % base === 0),
      )
    expect(gaps[1]).toBe(base * 4)
    expect(gaps[12]).toBe(base * 4)
    // read 14 is the first green one: the confirming read comes after the base gap
    expect(gaps[13]).toBe(base)
  })
})
