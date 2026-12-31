import {
  type ArtifactDetail,
  type EndedDaysModel,
  type EndedModel,
  type ErrandList,
  type WordList,
  type WordMemoView,
  type LeadLive,
  NOW_WORDS,
  type NowModel,
  type ProductModel,
  type QueueOrder,
  type SignalList,
  type TestFailuresModel,
  whenWords,
} from '@software-factory/contract'
import type * as z from 'zod'
import { noticeLine } from './exit.ts'
import { cut, numbered } from './plain-forms.ts'
import type { Invocation } from './operation.ts'

type Of<T extends z.ZodType> = z.infer<T>
type Annotation = ArtifactDetail['annotations'][number]

/** One value on one line: whitespace runs (a tab, a line break) become a space, so a field never splits the line. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Where an annotation stands in the revision shown: its quote, a picture, the whole document, or no place at all. */
const placeOf = (note: Annotation, unanchored: boolean): string => {
  if (unanchored) return 'unanchored'
  if (note.now) return cut(note.now.quote, 120)
  return note.image ? 'picture' : 'whole document'
}

const annotationLine = (note: Annotation, unanchored: boolean): string =>
  [
    note.id,
    note.disposition?.disposition ?? 'open',
    placeOf(note, unanchored),
    oneLine(note.comment),
    note.disposition ? oneLine(note.disposition.note) || '-' : '-',
  ].join('\t')

/**
 * `artifact show --format plain`: a head (id, kind, state, revision, then the title), the verdicts, the annotations
 * (id, state, place, the words, the reply), then the text as stored. The annotations come before the text, so the 8 KB cut takes the text first.
 */
export function artifactShowPlain(data: unknown): string {
  const detail = data as ArtifactDetail
  const { artifact } = detail
  const head = [
    artifact.id,
    artifact.kind,
    artifact.retiredAt ? 'retired' : 'shown',
    `revision ${detail.revision}`,
    oneLine(artifact.title),
  ].join('\t')
  const verdicts = detail.verdicts.map((verdict) =>
    [
      'verdict',
      verdict.verdict,
      `revision ${verdict.revision}`,
      whenWords(verdict.at),
      verdict.by,
      oneLine(verdict.note ?? '') || '-',
    ].join('\t'),
  )
  const annotations = [
    ...detail.annotations.map((note) => annotationLine(note, false)),
    ...detail.unanchored.map((note) => annotationLine(note, true)),
  ]
  return [
    head,
    ...(verdicts.length > 0 ? verdicts : ['no verdicts']),
    ...(annotations.length > 0 ? annotations : ['no annotations']),
    'text',
    detail.content,
  ].join('\n')
}

/** `queue order --format plain`: one line per Issue, in the order it is looked at; the notes go to stderr as one line. */
export function queueOrderPlain(data: unknown): string {
  const { queue } = data as Of<typeof QueueOrder>
  if (queue.length === 0) return 'no queued Issues'
  return queue
    .map((entry, index) =>
      [
        index + 1,
        numbered(entry.issue),
        entry.project ?? entry.repo,
        entry.kind,
        [
          entry.reason ? oneLine(entry.reason.message) : 'nothing holds it',
          ...(entry.lineWaiting ? [`later because ${entry.lineWaiting} landings wait in its merge line`] : []),
        ].join('; '),
      ].join('\t'),
    )
    .join('\n')
}

/** The notes of `queue order` as one stderr line, so the stdout keeps one line per Issue. */
export function queueOrderNotice(data: unknown): string {
  const { notes } = data as Of<typeof QueueOrder>
  return notes.length > 0 ? noticeLine({ kind: 'correction', message: notes.map(oneLine).join('; '), fix: '' }) : ''
}

/** `errand list --format plain`: id, state, need, when it was raised, the summary last. */
export function errandListPlain(data: unknown, flags: Invocation['flags']): string {
  const { errands } = data as Of<typeof ErrandList>
  if (errands.length === 0) return flags.open === 'yes' ? 'no open Errands' : 'no Errands'
  return errands
    .map((errand) =>
      [
        errand.id,
        errand.closedKind ?? 'open',
        errand.need ?? '-',
        whenWords(errand.raisedAt),
        oneLine(errand.summary),
      ].join('\t'),
    )
    .join('\n')
}

/** `word list --format plain`: when, the route, what it wrote on, then his words or that there are none. */
export function wordListPlain(data: unknown): string {
  const { writes } = data as Of<typeof WordList>
  if (writes.length === 0) return 'no writes by Hermes'
  return writes
    .map(({ at, route, target, word }) =>
      [
        whenWords(at),
        route,
        target || '-',
        word ? `memo ${word.memo} ${word.sentences}: ${oneLine(word.text)}` : 'no word of his',
      ].join('\t'),
    )
    .join('\n')
}

/** `word show --format plain`: the memo's sentences as `--sentences` counts them, quoted material and corrections marked. */
export function wordShowPlain(data: unknown): string {
  const { memo, at, device, notCounted, sentences } = data as Of<typeof WordMemoView>
  const head = `memo ${memo}, ${whenWords(at)}, ${device}${notCounted ? `, no word of his: it ${notCounted}` : ''}`
  const lines = sentences.map(
    (s) => `${s.n}\t${s.quoted ? '> quoted, not his words: ' : s.correction ? '(correction) ' : ''}${s.text}`,
  )
  return [head, ...lines].join('\n')
}

/** `signal list --format plain`: id, source, state, the Issue it became, the title last. */
export function signalListPlain(data: unknown, flags: Invocation['flags']): string {
  const { signals } = data as Of<typeof SignalList>
  if (signals.length === 0) return typeof flags.state === 'string' ? `no ${flags.state} signals` : 'no signals'
  return signals
    .map((signal) =>
      [signal.id, signal.source, signal.state, signal.issue ? numbered(signal.issue) : '-', oneLine(signal.title)].join(
        '\t',
      ),
    )
    .join('\n')
}

/** The newest steps a lead's live read shows: an older one is counted, not printed. */
const STEPS_SHOWN = 12

/**
 * `lead live --format plain`: the Issue and session, the last sentence the lead said, then its newest steps, oldest
 * first (who ran each, the tool, ok or failed, its line). The answer carries no times and no phase: none is printed.
 */
export function leadLivePlain(data: unknown): string {
  const live = data as Of<typeof LeadLive>
  const said = live.sentences.at(-1)
  const steps = live.acts.slice(-STEPS_SHOWN)
  const earlier = live.acts.length - steps.length
  return [
    [live.issue, live.session].join('\t'),
    said ? `said\t${cut(said.text, 120)}` : 'said\tnothing yet',
    ...(earlier > 0 ? [`earlier\t${earlier} steps not shown`] : []),
    ...(steps.length > 0
      ? steps.map((act) =>
          [
            act.agentId ? `helper ${act.agentId}` : 'lead',
            act.tool,
            act.failed ? 'failed' : 'ok',
            cut(act.line, 120),
          ].join('\t'),
        )
      : ['no steps yet']),
    ...(live.skipped > 0 ? [`skipped\t${live.skipped} lines of the file could not be read`] : []),
  ].join('\n')
}

/** A figure the server did not read is a dash, never a zero. */
const figure = (value: number | null): string => (value === null ? '-' : String(value))

/** One figure beside its word, as the screen words it: "at work 4". */
const worded = (word: string, value: number | null): string => `${word} ${figure(value)}`

type FigureRow = { atWork: number | null; proving: number | null; queued: number | null; shipped: number | null }

const figureLine = (name: string, row: FigureRow, holds: string): string =>
  [name, figure(row.atWork), figure(row.proving), figure(row.queued), figure(row.shipped), holds].join('\t')

/**
 * `read now --format plain`: the head's title and line, one line of counts in the screen's words, a line for each part the newest read did not answer (its state, when it was read), a line
 * per queue reason that cannot start (its kind, its words, its count), then a line per product and one for the work
 * repos (other): at work, proving, queued, shipped and the reason that holds most of its queue, a dash with none.
 */
export function nowPlain(data: unknown): string {
  const now = data as Of<typeof NowModel>
  const { counts, head } = now
  const headline = [oneLine(head.title), head.line ? oneLine(head.line) : '-'].join('\t')
  const figures = [
    worded(NOW_WORDS.atWork.word, counts.atWork),
    worded(NOW_WORDS.proving.word, counts.proving),
    worded(NOW_WORDS.queued.word, counts.queued),
    worded(NOW_WORDS.canStart.word, counts.canStart),
    worded(NOW_WORDS.cannotYet.word, counts.cannotYet),
    worded(NOW_WORDS.shipped.word, counts.shipped),
  ].join(', ')
  const stale = (['work', 'queue', 'clock', 'lasts'] as const)
    .map((name) => ({ name, part: now.parts[name] }))
    .filter(({ part }) => part.state !== 'ok')
    .map(({ name, part }) => ['part', name, part.state, part.readAt ? whenWords(part.readAt) : 'never'].join('\t'))
  const reasons = now.cannotYetReasons.map((reason) => [reason.kind, oneLine(reason.words), reason.count].join('\t'))
  const products = now.products.map((product) =>
    figureLine(oneLine(product.product), product, product.own ? oneLine(product.own.words) : '-'),
  )
  const other = now.other ? [figureLine('other', now.other, '-')] : []
  return [headline, figures, ...stale, ...reasons, ...products, ...other].join('\n')
}

/**
 * `read ended --format plain`: a head (how many ended in the last 24 hours, shipped, dropped), then a line per change:
 * number, outcome, product, when it closed, minutes worked, plan or chat, title and, for a dropped one, why.
 */
export function endedPlain(data: unknown): string {
  const model = data as Of<typeof EndedModel>
  if (model.rows.length === 0) return 'no agent ended in the last 24 h'
  const dropped = model.rows.filter((row) => row.outcome === 'dropped').length
  const head = [`${model.rows.length} ended in 24 h`, `${model.rows.length - dropped} shipped`, `${dropped} dropped`]
  return [head.join('\t'), ...model.rows.map(endedLine)].join('\n')
}

const endedLine = (row: Of<typeof EndedModel>['rows'][number]): string =>
  [
    row.number,
    row.outcome,
    oneLine(row.product),
    whenWords(row.endedAt),
    `${Math.round(row.workedMs / 60_000)} min`,
    row.from ? oneLine(row.from) : '-',
    cut(oneLine(row.title), 200),
    row.reason ? cut(oneLine(row.reason), 200) : '-',
  ].join('\t')

/**
 * `read ended-days --format plain`: a head (how many match in the 30 days, how many of them were dropped), then the
 * page's lines as `read ended` writes them and, with an older page left, the `--cursor` that reads it.
 */
export function endedDaysPlain(data: unknown): string {
  const model = data as Of<typeof EndedDaysModel>
  const ended = model.days.reduce((sum, day) => sum + day.ended, 0)
  if (ended === 0) return 'no ended agent matches in the last 30 days'
  const dropped = model.days.reduce((sum, day) => sum + day.dropped, 0)
  const head = [`${ended} ended in 30 d`, `${ended - dropped} shipped`, `${dropped} dropped`].join('\t')
  const older = model.next ? [`older: --cursor ${model.next}`] : []
  return [head, ...model.rows.map(endedLine), ...older].join('\n')
}

const testName = (test: { suite: string; name: string }): string =>
  oneLine([test.suite, test.name].filter(Boolean).join(' '))

/** How many CI tests the plain form names, and how many branches of each. */
const CI_SHOWN = 10
const CI_BRANCHES_SHOWN = 3

/** The CI part of `read test-failures`: how far the logs are read, then a line per test; nothing where CI said nothing. */
function ciLines({ ci }: Of<typeof TestFailuresModel>): string[] {
  if (ci.tests.length === 0 && ci.unread === 0) return []
  const read = ci.readUntil ? `logs read up to ${whenWords(ci.readUntil)}` : 'no log read'
  const head = ['ci', `${ci.tests.length} tests red in CI`, read, `${ci.unread} red runs unread`].join('\t')
  const tests = ci.tests.slice(0, CI_SHOWN).map((test) => {
    const more = test.branches - Math.min(test.on.length, CI_BRANCHES_SHOWN)
    const on = [...test.on.slice(0, CI_BRANCHES_SHOWN).map(oneLine), ...(more > 0 ? [`+${more} more`] : [])]
    return [
      'ci-test',
      oneLine(`${test.file} ${test.name}`),
      `${test.branches} branches${on.length > 0 ? `: ${on.join(', ')}` : ''}`,
      `${test.runs} runs, ${test.greenOnRerun} green on a rerun`,
      `since ${whenWords(test.since)}`,
      test.issue ?? '-',
    ].join('\t')
  })
  return [head, ...tests]
}

/**
 * `read test-failures --format plain`: a head (repo, red runs, failed tests, hours, the test asked for), the
 * counts by step and by test, the tests red in CI (the ten on the most branches), then a line per red run: when,
 * step, exit code, branch, its failed tests, and how many more of them the run had past those named. A run that named
 * no test says why.
 */
export function testFailuresPlain(data: unknown): string {
  const model = data as Of<typeof TestFailuresModel>
  if (model.totalRuns === 0) {
    const none = model.test
      ? `no red run of ${model.repo} in ${model.hours} h with a failed test matching ${oneLine(model.test)}`
      : `no red runs of ${model.repo} in ${model.hours} h`
    return [none, ...ciLines(model)].join('\n')
  }
  const head = [
    model.repo,
    `${model.totalRuns} red runs`,
    `${model.totalTests} failed tests`,
    `${model.hours} h`,
    model.test ? `test ${oneLine(model.test)}` : '-',
  ].join('\t')
  const steps = model.byStep.map((step) => ['step', oneLine(step.step), `${step.runs} runs`].join('\t'))
  const tests = model.byTest.map((test) =>
    ['test', testName(test), `${test.runs} runs`, `${test.failedRuns} failed`].join('\t'),
  )
  const runs = model.runs.map((run) => {
    const named = run.tests.map((test) => `${test.status === 'flaky' ? 'flaky ' : ''}${testName(test)}`)
    const more = run.omitted > 0 ? `+${run.omitted} more` : ''
    const failed = [...named, more].filter((part) => part !== '').join('; ')
    const why = run.results === 0 ? 'no test named' : 'failed outside a test'
    return [
      'run',
      whenWords(run.at),
      oneLine(run.step),
      figure(run.exitCode),
      run.branch ? oneLine(run.branch) : '-',
      failed === '' ? why : cut(failed, 200),
    ].join('\t')
  })
  // before the runs: the plain cut takes the end
  return [head, ...steps, ...tests, ...ciLines(model), ...runs].join('\n')
}

/** How many of a product's newest ships its plain form names. */
const SHIPS_SHOWN = 5

/**
 * `read product --format plain`: the name and key, the sentence, the counts and the hours of work left, then a line per
 * open plan (built of total, standing), the last ships, the open chats, the faults and what is his. A list the answer
 * holds only the head of says how many are not shown.
 */
export function productPlain(data: unknown): string {
  const product = data as ProductModel
  const { counts } = product
  const count = (value: number | null) => value ?? '-'
  const rest = (kind: string, total: number, shown: number) =>
    total > shown ? [`${kind}\t${total - shown} more not shown`] : []
  return [
    [product.name, product.key].join('\t'),
    product.sentence,
    [
      'counts',
      `${count(counts.atWork)} ${NOW_WORDS.atWork.word}`,
      `${count(counts.proving)} ${NOW_WORDS.proving.word}`,
      `${count(counts.queued)} ${NOW_WORDS.queued.word}`,
      `${count(counts.shipped)} shipped in 24 h`,
      `${counts.shippedWeek} in 7 days`,
    ].join('\t'),
    `work left\t${product.lastsHours === null ? 'no pace to say it by' : `${product.lastsHours} h`}`,
    ...(product.plans.length > 0
      ? product.plans.map((plan) =>
          ['plan', plan.plan, `${plan.built}/${plan.total}`, oneLine(plan.standing)].join('\t'),
        )
      : ['no open plans']),
    ...(product.cameOut.length > 0
      ? product.cameOut
          .slice(0, SHIPS_SHOWN)
          .map((ship) =>
            ['shipped', numbered(ship.issue), whenWords(ship.at), cut(oneLine(ship.line || ship.title), 140)].join(
              '\t',
            ),
          )
      : ['nothing shipped lately']),
    ...(product.chatList.length > 0
      ? product.chatList.map((chat) =>
          ['chat', chat.thread, chat.state, cut(oneLine(chat.title), 60), oneLine(chat.sentence)].join('\t'),
        )
      : ['no open chats']),
    ...rest('chat', product.chats.open, product.chatList.length),
    ...(product.faultList.length > 0
      ? product.faultList.map((fault) =>
          ['fault', fault.issue === null ? 'nobody on it' : `#${fault.issue}`, oneLine(fault.what)].join('\t'),
        )
      : ['no faults']),
    ...rest('fault', product.faults, product.faultList.length),
    ...(product.matters.length > 0
      ? product.matters.map((matter) =>
          ['yours', matter.id, matter.minutes === null ? '-' : `${matter.minutes} min`, oneLine(matter.act)].join('\t'),
        )
      : ['nothing of yours']),
    ...rest('yours', product.his, product.matters.length),
  ].join('\n')
}
