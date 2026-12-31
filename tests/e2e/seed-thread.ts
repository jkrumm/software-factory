import type { SQL } from 'bun'
import { join } from 'node:path'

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
  /** a chat that shows a document, a shipped change with its picture and a picture */
  shown: number
  /** the Issue of the shipped change it shows */
  shipped: number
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

export interface SeededPlan {
  /** the plan row's key */
  key: string
  title: string
  needs?: string[]
  /** an Issue the row was filed as, `issue_<n>` */
  issue?: string | undefined
}

/** A plan of the chats' product that the chat holds, its rows written as a sync of their files would. */
export async function holdPlan(
  sql: SQL,
  thread: number,
  plan: { folder: string; name: string; outcome: string; steps: readonly SeededPlan[] },
): Promise<string> {
  const ref = `${THREAD_PRODUCT}/${plan.folder}`
  const at = new Date()
  await sql`
    INSERT INTO factory.plans (id, project, plan, name, outcome, blob, commit, synced_at)
    VALUES (${ref}, ${THREAD_PRODUCT}, ${plan.folder}, ${plan.name}, ${plan.outcome}, 'b', 'c', ${at})`
  for (const step of plan.steps) {
    const key = `${plan.folder}-${step.key}`
    const needs = step.needs?.map((one) => `${plan.folder}-${one}`)
    await sql`
      INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at)
      VALUES (${THREAD_PRODUCT}, ${key}, ${plan.folder}, ${`docs/plan/${plan.folder}/${key}.yaml`}, true, 'b', 'c',
        ${JSON.stringify({ title: step.title, ...(needs ? { needs } : {}) })}::text::jsonb, '{}'::jsonb, ${at})`
    if (step.issue)
      await sql`
        INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at, plan)
        VALUES (${THREAD_PRODUCT}, ${key}, ${step.issue}, ${at}, ${ref})`
  }
  await sql`
    INSERT INTO factory.thread_plans (thread, project, plan, since)
    VALUES (${thread}, ${THREAD_PRODUCT}, ${plan.folder}, ${at})`
  return ref
}

/** Takes the plans of the folders given out again, so the other suites of this world see the plans they seeded. */
export async function dropPlans(sql: SQL, folders: readonly string[]): Promise<void> {
  const list = sql([...folders])
  await sql`DELETE FROM factory.thread_plans WHERE project = ${THREAD_PRODUCT} AND plan IN ${list}`
  await sql`DELETE FROM factory.planning_filed_rows WHERE project = ${THREAD_PRODUCT} AND split_part(plan, '/', 2) IN ${sql([...folders])}`
  await sql`DELETE FROM factory.plan_rows WHERE project = ${THREAD_PRODUCT} AND plan IN ${sql([...folders])}`
  await sql`DELETE FROM factory.plans WHERE project = ${THREAD_PRODUCT} AND plan IN ${sql([...folders])}`
}

/** The plan of the drawing: a first step, two behind it, one waiting on both and one his to try. */
export const MAIL_PLAN = {
  folder: 'phone-mail',
  name: 'Answer mail on the phone',
  outcome: 'I answer a mail from the sofa with one thumb',
  steps: [
    { key: 'bar', title: 'Answer bar' },
    { key: 'speak', title: 'Speak an answer', needs: ['bar'] },
    { key: 'undo', title: 'Undo for 10 seconds', needs: ['bar'] },
    { key: 'send', title: 'Send and next mail', needs: ['undo'] },
    { key: 'try', title: 'Try it on your phone', needs: ['speak', 'send'] },
  ],
} satisfies Parameters<typeof holdPlan>[2]

const LONG_TITLES = [
  'The answer bar stays above the keyboard while a long mail scrolls behind it',
  'A spoken answer is shown as text before it is sent and can be corrected by hand',
  'Attachments of a mail open in place and come back to the same line afterwards',
  'Sending waits ten seconds and says in one line what it is about to send and to whom',
  'The next unread mail opens by itself once the answer is on its way, with a way back',
]

/** A plan as large as the ones he has: 130 steps with long names, one chain in five, for what a short seeded plan never shows. */
export const LONG_PLAN = {
  folder: 'phone-long',
  name: 'Every screen of mail on the phone, each state of it, answered and filed with one thumb',
  outcome: 'I read, answer and file every mail from the sofa with one thumb and lose no line of it on the way',
  steps: Array.from({ length: 130 }, (_, i) => ({
    key: `s${i}`,
    title: `${LONG_TITLES[i % LONG_TITLES.length]} (${i + 1})`,
    ...(i % LONG_TITLES.length ? { needs: [`s${i - 1}`] } : {}),
  })),
} satisfies Parameters<typeof holdPlan>[2]

/** A closed Issue that shipped, for a built step of a plan. */
export async function builtIssue(sql: SQL, number: number, title: string, at: Date): Promise<string> {
  const id = `issue_${number}`
  await sql`
    INSERT INTO factory.issues (id, repo, state, version, outcome) VALUES (${id}, ${THREAD_PRODUCT}, 'closed', 2, 'done')`
  for (const [version, kind, state] of [
    [1, 'filed', 'queued'],
    [2, 'closed', 'closed'],
  ] as const)
    await sql`
      INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`ev_shot_${number}_${version}`}, ${id}, ${`k_shot_${number}_${version}`}, ${kind},
        ${JSON.stringify({ repo: THREAD_PRODUCT, title, kind: 'feature', origin: 'you' })}::text::jsonb, 'owner', ${at},
        'applied', ${version}, ${state})`
  return id
}

/** Three chips as a message and a box of the shot round carry them. */
export const shotChips = (now: Date) =>
  [
    {
      label: 'Speak an answer',
      value: 'waits for Answer bar',
      read: 'plan-graph',
      args: ['--plan', 'argo/phone-mail'],
    },
    { label: 'Limited by the merge line', value: '12 changes wait to merge', read: 'now', args: ['--window', '24h'] },
    {
      label: 'Answer mail on the phone',
      value: '1 of 5 steps built',
      read: 'plan-graph',
      args: ['--plan', 'argo/phone-mail'],
    },
  ].map((chip) => ({ ...chip, at: now.toISOString(), address: '/' }))

/** The chats the shot round draws the Plan tab with: the drawing's plan, a chat with none, one with 56 and one of 130 steps. */
export async function seedPlanShots(
  sql: SQL,
  now = new Date(),
): Promise<{ plan: number; none: number; many: number; long: number }> {
  const plan = await makeChat(sql, 'Answer mail on the phone', now)
  await addMessage(sql, plan, {
    id: 'shot-mail',
    kind: 'message',
    author: 'owner',
    text: 'I want to answer mails from the phone. On the sofa, one thumb.',
    at: now,
    answeredAt: now,
  })
  const [asked] = await sql`SELECT n::int AS n FROM factory.thread_messages WHERE id = 'shot-mail'`
  await sql`UPDATE factory.thread_messages SET about = ${JSON.stringify(shotChips(now))}::text::jsonb WHERE n = ${asked.n}`
  const built = await builtIssue(sql, 7001, 'Answer bar', now)
  await holdPlan(sql, plan, {
    ...MAIL_PLAN,
    steps: MAIL_PLAN.steps.map((step) => (step.key === 'bar' ? { ...step, issue: built } : step)),
  })
  await seedWords(sql, built, now)
  const none = await makeChat(sql, 'Why is the sync slow', now)
  const many = await makeChat(sql, 'The phone, all of it', now)
  for (let i = 1; i <= 56; i++)
    await holdPlan(sql, many, {
      folder: `all-${i}`,
      name: `Phone view ${i}: settings and the list behind it`,
      outcome: `Every screen of the phone view ${i} fits one thumb`,
      steps: MAIL_PLAN.steps.slice(0, 1 + (i % 4)),
    })
  const long = await makeChat(sql, 'Every screen of mail on the phone', now)
  await holdPlan(sql, long, LONG_PLAN)
  return { plan, none, many, long }
}

/** What the standing chat holds, two days of it. */
const TALK: readonly { text: string; answer: string }[] = [
  {
    text: 'I have nothing for you to do. I only think aloud. It is odd: since things get built without me, I look at them less.',
    answer:
      'That is easy to understand. While you make a thing, you look at it all the time. When it arrives finished, nothing makes you stop. Do you miss the making, or the looking?',
  },
  {
    text: 'The looking, I think. One evening with a coffee, walking through what came out. No list, nothing to decide.',
    answer:
      'Then keep it without a list. You could open the one thing you are most curious about and stay there for a while.',
  },
]

/** The talk that once was the only one, with words in it. */
async function seedTalk(sql: SQL, now: Date): Promise<void> {
  await sql`
    INSERT INTO factory.threads (made_id, title, products, made_at, standing)
    VALUES ('thread:talk', 'Just talk', ARRAY[]::text[], ${new Date(now.getTime() - 50 * 60 * MINUTE_MS)}, true)
    ON CONFLICT DO NOTHING`
  const [row] = await sql`SELECT thread FROM factory.threads WHERE standing`
  const thread = Number(row.thread)
  for (const [i, line] of TALK.entries()) {
    const said = new Date(now.getTime() - (i === 0 ? 30 : 2) * 60 * MINUTE_MS)
    const answeredAt = new Date(said.getTime() + 2 * MINUTE_MS)
    const n = await addMessage(sql, thread, {
      id: `seed-talk-${i}`,
      kind: 'message',
      author: 'owner',
      text: line.text,
      at: said,
      answeredAt,
    })
    await addMessage(sql, thread, {
      id: `thread:answer:${n}`,
      kind: 'answer',
      author: 'thread',
      text: line.answer,
      at: answeredAt,
      to: n,
    })
  }
}

/** What the drawing shows under the plan, and as many choices as one day of leads states. */
async function seedWords(sql: SQL, issue: string, now: Date): Promise<void> {
  const said = [
    'I want to answer mails from the phone. On the sofa, one thumb.',
    'Send at once, 10 seconds to undo',
    'No templates',
  ].map((words, i) => ({ date: `2026-12-0${3 - i}`, words }))
  await sql`
    UPDATE factory.plans SET decided = ${said}::jsonb WHERE id = ${`${THREAD_PRODUCT}/${MAIL_PLAN.folder}`}`
  const first = [
    'The bar sits at the bottom, not in a menu',
    'Speaking uses Iris',
    'Attachments open, but are not added yet',
  ]
  const decided = Array.from(
    { length: 134 },
    (_, i) => `${first[i] ?? `The list keeps its place after answer ${i}`}. Revert: put it back`,
  )
  await sql`
    INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES ('shot-words', ${issue}, 'shot-words', 'shipped', ${{ attempt: 1, decided }}::jsonb, 'lead', ${now},
      'applied', 90, 'closed')`
}

/** A wide picture of the repo stands in for a shot of a page: a narrow phone must not grow with it. */
const WIDE_PICTURE = join(import.meta.dir, '..', '..', 'docs', 'brand', 'social-1280x640.png')

const SHIPPED_ISSUE = 7101

/** A chat whose agent showed a document, a shipped change with its picture and a picture of its own. */
export async function seedShown(
  sql: SQL,
  dataDir: string,
  artifact: string,
  now = new Date(),
): Promise<{ shown: number; shipped: number }> {
  const bytes = await Bun.file(WIDE_PICTURE).bytes()
  const sha = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
  for (const folder of ['thread-files', 'ships']) await Bun.write(join(dataDir, folder, `${sha}.png`), bytes)
  const issue = await builtIssue(sql, SHIPPED_ISSUE, 'The sign-in page is shorter', now)
  await sql`UPDATE factory.issues SET title = 'The sign-in page is shorter' WHERE id = ${issue}`
  await sql`
    INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES ('ev_shown', ${issue}, 'k_shown', 'shipped',
      ${JSON.stringify({ tried: 'live', picture: `${sha}.png` })}::text::jsonb, 'lead', ${now}, 'applied', 3, 'closed')`
  const shown = await makeChat(sql, 'The sign-in page', now)
  await addMessage(sql, shown, {
    id: 'shown-ask',
    kind: 'message',
    author: 'owner',
    text: 'Show me the sign-in page as it is now, and what the plan says.',
    at: now,
    answeredAt: now,
  })
  const show = (id: string, text: string, card: string | null, files: string[] | null) => sql`
    INSERT INTO factory.thread_messages (id, thread, author, kind, text, card, files, stored_at)
    VALUES (${id}, ${shown}, 'thread', 'news', ${text}, ${card}, ${files}::jsonb, ${now})`
  await show('shown-document', 'Showed a document', artifact, null)
  await show('shown-change', 'Showed a shipped change', issue, null)
  await show('shown-picture', 'The sign-in page at 1280 wide', null, [sha])
  return { shown, shipped: SHIPPED_ISSUE }
}

/** Writes the day, oldest first, the last message an hour ago, and an ended chat beside it. */
export async function seedThread(sql: SQL, now = new Date()): Promise<Omit<SeededChat, 'shown' | 'shipped'>> {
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
  await seedTalk(sql, now)
  return { day, ended }
}
