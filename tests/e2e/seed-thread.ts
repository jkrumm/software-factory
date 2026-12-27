import type { SQL } from 'bun'

/** The product of the seeded world whose chats are on (`FACTORY_THREADS` in global-setup.ts). */
export const THREAD_PRODUCT = 'argo'

const MINUTE_MS = 60_000

/** What he asks and what the agent says back, one day of it: 30 messages with their answers, a question and news. */
const DAY: readonly { text: string; answer?: string; kind?: 'question' | 'news' }[] = [
  { text: 'Where does the queue stand?', answer: 'Four steps are filed, two are being built. Nothing waits on you.' },
  {
    text: 'The phone view of the accounts page cuts the weekly figure.',
    answer: 'Filed it. A lead starts once a place is free.',
  },
  { text: 'The nightly import ran and took 1,240 rows.', kind: 'news' },
  { text: 'Can the export keep the column order I set?', answer: 'Yes. It is one step; I added it to the plan.' },
  { text: 'Do the weekly totals count refunds?', answer: 'They do, as negative lines. Say if they should not.' },
  { text: 'Should the CSV export include archived rows?', kind: 'question' },
  { text: 'No, leave archived rows out.', answer: 'Noted in the step.' },
  {
    text: 'Why did yesterday evening take so long?',
    answer:
      'One lead waited **47 minutes** for a test slot. The slot queue is the cause:\n\n- two full checks ran at once\n- a third step waited behind them',
  },
  { text: 'Move the dark mode step before the export.', answer: 'Done. Dark mode is next.' },
  { text: 'Is the sync job healthy?', answer: 'It ran 96 times today with no failure.' },
  { text: 'Drop the old import screen.', answer: 'Cancelled the step that polished it and filed its removal.' },
  { text: 'What shipped today?', answer: 'The filter bar and the faster list. Both are live.' },
  { text: 'The list still jumps when a row is added.', answer: 'Reproduced. Filed with the recording.' },
  { text: 'Two ships are live: the filter bar and the faster list.', kind: 'news' },
  { text: 'Keep the list where it is when a row is added.', answer: 'That is what the filed step says now.' },
  { text: 'Is anything waiting on me?', answer: 'No. The next question will be about the export.' },
  { text: 'Good. Go on.', answer: 'Going on.' },
]

export interface SeededChat {
  /** the chat of the seeded day */
  day: number
  /** a chat that has ended */
  ended: number
}

/** A chat with its title, as the server would have made it. */
export async function makeChat(sql: SQL, title: string, at: Date, ended?: Date): Promise<number> {
  const [row] = await sql`
    INSERT INTO factory.threads (made_id, title, product, products, made_at, ended_at, end_why)
    VALUES (${`seed-${title}-${at.getTime()}`}, ${title}, ${THREAD_PRODUCT}, ARRAY[${THREAD_PRODUCT}], ${at},
      ${ended ?? null}, ${ended ? 'done' : null})
    RETURNING thread`
  return Number(row.thread)
}

export async function addMessage(
  sql: SQL,
  thread: number,
  message: {
    id: string
    kind: string
    author: string
    text: string
    at: Date
    to?: number
    answeredAt?: Date
    options?: readonly { answer: string; means: string }[]
    answers?: number
  },
): Promise<number> {
  const asked = message.author === 'owner'
  const [row] = await sql`
    INSERT INTO factory.thread_messages
      (id, thread, author, kind, to_n, text, options, answers_n, stored_at, taken_at, answered_at)
    VALUES (${message.id}, ${thread}, ${message.author}, ${message.kind}, ${message.to ?? null}, ${message.text},
      ${message.options ?? null}::jsonb, ${message.answers ?? null}, ${message.at}, ${asked && message.answeredAt ? message.at : null}, ${message.answeredAt ?? null})
    RETURNING n`
  return Number(row.n)
}

/** Writes the day, oldest first, the last message an hour ago, and an ended chat beside it. */
export async function seedThread(sql: SQL, now = new Date()): Promise<SeededChat> {
  let at = now.getTime() - 20 * 60 * MINUTE_MS
  const day = await makeChat(sql, 'The export and the queue', new Date(at))
  for (const [i, line] of DAY.entries()) {
    at += 65 * MINUTE_MS
    const said = new Date(at)
    if (line.kind) {
      await addMessage(sql, day, { id: `seed-${i}`, kind: line.kind, author: 'thread', text: line.text, at: said })
      continue
    }
    const answeredAt = new Date(at + 4 * MINUTE_MS)
    const n = await addMessage(sql, day, {
      id: `seed-${i}`,
      kind: 'message',
      author: 'owner',
      text: line.text,
      at: said,
      answeredAt,
    })
    await addMessage(sql, day, {
      id: `thread:answer:${n}`,
      kind: 'answer',
      author: 'thread',
      text: line.answer ?? '',
      at: answeredAt,
      to: n,
    })
  }
  // a question he answered by a tap, then one that waits, three answers each
  const asked = await addMessage(sql, day, {
    id: 'seed-asked',
    kind: 'question',
    author: 'thread',
    text: 'Where should the weekly total stand?',
    at: new Date(at + 10 * MINUTE_MS),
    options: [
      { answer: 'Above the table', means: 'It is read first, the table stays as it is' },
      { answer: 'In a column of its own', means: 'Each row carries its own week' },
      { answer: 'Nowhere', means: 'The export holds it already' },
    ],
  })
  const tapped = await addMessage(sql, day, {
    id: 'seed-tapped',
    kind: 'message',
    author: 'owner',
    text: 'Above the table',
    at: new Date(at + 12 * MINUTE_MS),
    answers: asked,
    answeredAt: new Date(at + 13 * MINUTE_MS),
  })
  await addMessage(sql, day, {
    id: `thread:answer:${tapped}`,
    kind: 'answer',
    author: 'thread',
    text: 'It stands above the table now.',
    at: new Date(at + 13 * MINUTE_MS),
    to: tapped,
  })
  await addMessage(sql, day, {
    id: 'seed-open',
    kind: 'question',
    author: 'thread',
    text: 'Shall I switch the export to the new columns?',
    at: new Date(at + 20 * MINUTE_MS),
    options: [
      { answer: 'Sunday, 10:00', means: 'Nobody exports then. The way back takes two minutes' },
      { answer: 'Right away', means: 'The first export after it has the new columns' },
      { answer: 'Not now', means: 'I do not bring it up again, the switch stays one word away' },
    ],
  })

  const old = new Date(now.getTime() - 72 * 60 * MINUTE_MS)
  const ended = await makeChat(sql, 'The old import screen', old, new Date(old.getTime() + 60 * MINUTE_MS))
  await addMessage(sql, ended, {
    id: 'seed-ended',
    kind: 'message',
    author: 'owner',
    text: 'Is the old import screen still there?',
    at: old,
    answeredAt: old,
  })
  return { day, ended }
}
