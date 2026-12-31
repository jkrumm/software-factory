/**
 * `make shot [SHOT_ROUTES="/ /work"]`: the design round's shots of this tree's Console on the live server's data. `basalt-ui shot
 * <route…> --dist dist --api /v1=<the live Console>` reads through GET and HEAD alone (every other method is 405) into
 * apps/console/.shots/live, emptied first and never committed. A bare run walks Overview, Work, Results, Limits, Yours, the chat he
 * wrote in last and the manifest's named states, and ends on one line a page: what its first window at 1800 by 1200 says (the figures
 * `basalt-ui shot detect` reads its density findings from, printed under the number too). `SHOT_API` names another server; without one, `make shot SHOT_SEEDED=1` (shot.ts).
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

const APP = join(import.meta.dir, '..', '..', 'apps', 'console')
const OUT = '.shots/live'
const API = process.env.SHOT_API ?? 'http://127.0.0.1:7795'
const PLACES = ['/', '/work', '/results', '/limits', '/yours']

const Metrics = z.object({
  pages: z.array(
    z.object({
      route: z.string(),
      scheme: z.string(),
      viewport: z.string(),
      density: z
        .object({
          words: z.number(),
          lists: z.array(
            z.object({
              list: z.string(),
              rows: z.number(),
              cut: z.number(),
              repeated: z.array(z.object({ text: z.string(), rows: z.number() })),
            }),
          ),
        })
        .optional(),
    }),
  ),
})

/** Words, the text most rows of one list repeat (from five rows on) and the cut names, per page. */
async function sayDensity(): Promise<void> {
  const { pages } = Metrics.parse(await Bun.file(join(APP, OUT, 'metrics.json')).json())
  const lines = ['route\twords\tmost repeated\tcut names']
  for (const { route, scheme, viewport, density } of pages) {
    if (scheme !== 'light' || viewport !== '1800x1200' || !density) continue
    const most = density.lists
      .flatMap((list) => list.repeated.map((text) => ({ ...text, of: list.rows })))
      .filter((text) => text.rows >= 5)
      .sort((a, b) => b.rows - a.rows)[0]
    const cut = density.lists.filter((list) => list.cut).map((list) => `${list.list} ${list.cut}/${list.rows}`)
    const repeated = most ? `"${most.text}" ${most.rows}/${most.of} rows` : '-'
    lines.push(`${route}\t${density.words}\t${repeated}\t${cut.join(', ') || '-'}`)
  }
  console.log(lines.join('\n'))
}

const Chats = z.object({
  threads: z.array(z.object({ thread: z.number(), standing: z.boolean(), hisAt: z.string().nullable() })),
})

async function lastChat(): Promise<string> {
  const response = await fetch(new URL('/v1/threads', API)).catch(() => null)
  if (!response?.ok)
    throw new Error(`no server answers at ${API}: name one with SHOT_API, or run make shot SHOT_SEEDED=1`)
  const [chat] = Chats.parse(await response.json())
    .threads.filter((t) => !t.standing && t.hisAt)
    .sort((a, b) => (b.hisAt ?? '').localeCompare(a.hisAt ?? ''))
  if (!chat) throw new Error(`${API} holds no chat he wrote in`)
  return `/chats/${chat.thread}`
}

const asked = process.argv.slice(2)
const chat = await lastChat()
// routes asked for are walked alone; a bare run adds every named state
const routes = asked.length ? [...asked, '--own-states'] : [...PLACES, chat]
await rm(join(APP, OUT), { recursive: true, force: true })
const shot = Bun.spawn(
  [
    './node_modules/.bin/basalt-ui',
    'shot',
    ...routes,
    '--profile',
    'app',
    '--dist',
    'dist',
    ...['/v1', '/health', '/marks'].flatMap((prefix) => ['--api', `${prefix}=${API}`]),
    '--out',
    OUT,
  ],
  { cwd: APP, stdout: 'inherit', stderr: 'inherit' },
)
process.exitCode = await shot.exited
await sayDensity()
