import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import type { SQL } from 'bun'
import { chunk } from './seed-marks.ts'
import { addMessage, makeChat, THREAD_PRODUCT } from './seed-thread.ts'

/** A chat with three shipped results (a wide picture, a tall one, an address alone) and a batch of three marks. */

type Box = readonly [x: number, y: number, width: number, height: number, colour: number]

/** A picture of a page: a paper with blocks on it, enough to tell where a pin stands. */
function page(width: number, height: number, boxes: readonly Box[]): Uint8Array {
  const pixels = Buffer.alloc((width * 3 + 1) * height, 0xf0)
  for (let y = 0; y < height; y++) pixels[y * (width * 3 + 1)] = 0 // filter: none
  for (const [x, y, w, h, colour] of boxes)
    for (let row = y; row < Math.min(y + h, height); row++)
      for (let col = x; col < Math.min(x + w, width); col++)
        pixels.writeUIntBE(colour, row * (width * 3 + 1) + 1 + col * 3, 3)
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2 // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', new Uint8Array()),
  ])
}

/** Blocks down a page of this width: a side column, a heading and rows. */
const blocks = (width: number, height: number): Box[] => [
  [0, 0, Math.round(width / 6), height, 0xdde1e8],
  [Math.round(width / 5), 40, Math.round(width / 3), 36, 0x2f343d],
  ...Array.from({ length: Math.floor((height - 160) / 70) }, (_, i): Box => [
    Math.round(width / 5),
    130 + i * 70,
    Math.round(width / 2) + ((i * 97) % Math.round(width / 5)),
    34,
    i % 4 === 0 ? 0x4a72a8 : 0xaab0bb,
  ]),
]

const sha = (bytes: Uint8Array): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex')

async function keep(dataDir: string, bytes: Uint8Array): Promise<string> {
  const name = `${sha(bytes)}.png`
  await mkdir(join(dataDir, 'ships'), { recursive: true })
  await Bun.write(join(dataDir, 'ships', name), bytes)
  return name
}

async function shipped(sql: SQL, number: number, title: string, at: Date, ship: object): Promise<string> {
  const id = `issue_${number}`
  await sql`
    INSERT INTO factory.issues (id, repo, state, version, outcome, closed_at, title)
    VALUES (${id}, ${THREAD_PRODUCT}, 'closed', 3, 'done', ${at}, ${title})`
  for (const [version, kind, state, payload] of [
    [1, 'filed', 'queued', { repo: THREAD_PRODUCT, title, kind: 'feature', origin: 'you' }],
    [2, 'shipped', 'closed', ship],
  ] as const)
    await sql`
      INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`ev_res_${number}_${version}`}, ${id}, ${`k_res_${number}_${version}`}, ${kind},
        ${JSON.stringify(payload)}::text::jsonb, 'owner', ${at}, 'applied', ${version}, ${state})`
  return id
}

export interface SeededResults {
  thread: number
  batch: string
  /** the numbers of the three marks: answered with a crop after, one whose crop failed, one in work */
  marks: { answered: number; open: number; working: number }
}

/** `first` numbers the three Issues, so two seeds of one world do not collide. */
export async function seedResults(sql: SQL, dataDir: string, first = 8001, now = new Date()): Promise<SeededResults> {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000)
  const thread = await makeChat(sql, 'Mail on the desk', ago(300))
  const look = 'https://app.example.test/mail'
  const wide = await keep(dataDir, page(1800, 1200, blocks(1800, 1200)))
  const tall = await keep(dataDir, page(780, 2400, blocks(780, 2400)))
  const desk = await shipped(sql, first, 'Mail: the desk, newest mail open', ago(20), {
    picture: wide,
    look,
    live: 'the mini',
    tried: 'live',
    seenBy: 'him',
  })
  const phone = await shipped(sql, first + 1, 'Mail on the phone, one thumb', ago(90), {
    picture: tall,
    tried: 'tested',
    seenBy: 'him',
  })
  const address = await shipped(sql, first + 2, 'The export keeps your column order', ago(120), {
    look: 'https://app.example.test/export',
    live: 'the mini',
    seenBy: 'him',
  })

  const asked = await addMessage(sql, thread, {
    id: `results-ask-${thread}`,
    kind: 'message',
    author: 'owner',
    text: 'Show me the mail desk.',
    at: ago(60),
    answeredAt: ago(55),
  })
  await addMessage(sql, thread, {
    id: `thread:answer:${asked}`,
    kind: 'answer',
    author: 'thread',
    text: 'It is live. Look at it.',
    at: ago(55),
    to: asked,
  })
  for (const target of [desk, phone, address])
    await sql`
      INSERT INTO factory.thread_acts (thread, act, target, message, detail, at)
      VALUES (${thread}, 'issue.new', ${target}, ${asked}, '{}'::jsonb, ${ago(56)})`

  const batch = `results${thread}`
  const message = await addMessage(sql, thread, {
    id: `marks:${batch}`,
    kind: 'marks',
    author: 'owner',
    text: `3 marks on ${look} (batch ${batch})`,
    at: ago(10),
  })
  const before = join(dataDir, `result-before-${thread}.png`)
  const after = join(dataDir, `result-after-${thread}.png`)
  await Bun.write(before, page(360, 140, [[20, 40, 200, 30, 0xaab0bb]]))
  await Bun.write(after, page(360, 140, [[20, 40, 300, 44, 0x4a72a8]]))
  const session = `ms_results_${thread}`
  await sql`
    INSERT INTO factory.mark_sessions (id, repo, origin, pathname, url, created_at)
    VALUES (${session}, ${THREAD_PRODUCT}, 'https://app.example.test', ${`/mail`}, ${look}, ${ago(12)})
    ON CONFLICT (repo, origin, pathname) DO NOTHING`
  const [stored] = await sql`
    SELECT id FROM factory.mark_sessions WHERE repo = ${THREAD_PRODUCT} AND pathname = '/mail'`
  const mark = async (
    comment: string,
    y: number,
    over: { disposition?: string; note?: string; cropBefore: string; cropAfter?: string; issue?: string },
  ): Promise<number> => {
    const [row] = await sql`
      INSERT INTO factory.marks (key, session_id, repo, url, pathname, comment, element, element_path, bounding_box,
        viewport_width, viewport_height, dpr, payload, batch, issue_id, disposition, note, crop_before, crop_after,
        crop_before_tries, created_at, sent_at, answered_at, thread, thread_message)
      VALUES (${`${batch}-${y}`}, ${stored.id}, ${THREAD_PRODUCT}, ${look}, '/mail', ${comment}, 'row', 'main > ul > li',
        ${JSON.stringify({ x: 420, y, width: 600, height: 34 })}::text::jsonb, 1800, 1200, 2, '{}'::jsonb, ${batch},
        ${over.issue ?? null}, ${over.disposition ?? null}, ${over.note ?? null}, ${over.cropBefore},
        ${over.cropAfter ?? null}, 3, ${ago(11)}, ${ago(10)}, ${over.disposition ? ago(2) : null}, ${thread},
        ${message})
      RETURNING n`
    return Number(row.n)
  }
  const marks = {
    answered: await mark('When I read them they are not marked as read.', 140, {
      disposition: 'applied',
      note: 'Two seconds of reading marks a mail. Unread ones stand bold.',
      cropBefore: before,
      cropAfter: after,
    }),
    open: await mark('And the mails are cut off, I do not see the whole mail.', 420, {
      cropBefore: 'crop failed: the page did not load',
    }),
    working: await mark('The date should say the weekday too.', 700, { cropBefore: before, issue: address }),
  }
  return { thread, batch, marks }
}
