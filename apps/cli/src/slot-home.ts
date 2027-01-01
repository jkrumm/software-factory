import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { send } from '@software-factory/client'
import { SLOT_HOME_MARKER, SlotHomeView, slotHomeOf } from '@software-factory/contract'
import { credentialOf } from './credentials.ts'
import { lockDirOf } from './lock-dir.ts'
import { endpointOf } from './endpoint.ts'
import { EXIT, FactoryError, usage } from './exit.ts'
import { type Io } from './operation.ts'
import { render } from './output.ts'

const USAGE = 'usage: slot home [--off --until <time> | --on] [--format json|plain]'

const markerOf = (env: Io['env']): string => join(lockDirOf(env), SLOT_HOME_MARKER)

/** The switch as a call reads it: its end while set, null when it is not, `unread` when its file says nothing usable. */
export async function slotHomeNow(env: Io['env']): Promise<ReturnType<typeof slotHomeOf>> {
  try {
    return slotHomeOf(await readFile(markerOf(env), 'utf8'), new Date())
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    return { unread: error instanceof Error ? error.message : String(error) }
  }
}

type Words = { off: boolean; on: boolean; until?: string | undefined; format: 'json' | 'plain' }

function wordsOf(words: readonly string[]): Words {
  const read: Words = { off: false, on: false, format: 'plain' }
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (word === '--off') read.off = true
    else if (word === '--on') read.on = true
    else if (word === '--until' && words[i + 1] !== undefined) read.until = words[++i]
    else if (word === '--format' && (words[i + 1] === 'json' || words[i + 1] === 'plain'))
      read.format = words[++i] as Words['format']
    else throw usage(`slot home: unknown argument ${word}`, USAGE)
  }
  if (read.off && read.on) throw usage('slot home: --off or --on, not both', USAGE)
  if (read.off !== (read.until !== undefined))
    throw usage('slot home: --off takes --until <time>, and only it does', USAGE)
  return read
}

/** The view as plain lines: the switch, what stays on the mini and what ran there since. */
function slotHomeLines(view: SlotHomeView): string {
  const head = view.unread
    ? `the switch cannot be read, so steps run on the mini: ${view.unread}`
    : view.off
      ? `test steps are off the mini until ${view.off.until}; these still run on it`
      : 'test steps run on the mini as usual; with the switch set, these still would'
  const stays = view.stays.map((row) => `  ${row.step}\t${row.why}`)
  const ran = view.ran.map((row) => `  ${row.step}\t${row.runs}\t${row.why}`)
  return [head, ...stays, ...(view.off ? ['ran on the mini since it was set (step, runs, why):', ...ran] : [])].join(
    '\n',
  )
}

/** `factory slot home`: the switch that keeps test steps off the mini, set with `--off --until`, ended with `--on`. */
export async function slotHomeVerb(words: readonly string[], io: Io): Promise<number> {
  const asked = wordsOf(words)
  const marker = markerOf(io.env)
  if (asked.off) {
    const text = `off until ${asked.until}`
    const read = slotHomeOf(text, new Date())
    if (read === null) throw usage(`slot home: --until ${asked.until} is in the past`, USAGE)
    if ('unread' in read)
      throw usage(`slot home: --until ${asked.until} is no time such as 2027-01-03T18:00:00Z`, USAGE)
    await mkdir(lockDirOf(io.env), { recursive: true })
    await writeFile(marker, `${text}\n`)
  }
  if (asked.on) await rm(marker, { force: true })
  const { token } = await credentialOf(io.env)
  const answer = await send({ ...endpointOf(io.env), method: 'GET', path: '/slots/home', token })
  if (!answer.reached)
    throw new FactoryError(
      'network',
      `the switch is ${asked.off ? 'set' : asked.on ? 'ended' : 'unchanged'}, but the server does not answer: ${answer.reason}`,
    )
  const view = SlotHomeView.safeParse(answer.json)
  if (answer.status !== 200 || !view.success)
    throw new FactoryError('general', `the server answered ${answer.status} to GET /slots/home`)
  io.out(render(asked.format, view.data, slotHomeLines(view.data)))
  return EXIT.ok
}
