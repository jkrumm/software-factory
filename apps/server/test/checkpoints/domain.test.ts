import { describe, expect, test } from 'bun:test'
import {
  imageRefs,
  readableText,
  readAnnotation,
  readComment,
  readSubmission,
  renderDecisionForm,
} from '../../src/domains/checkpoints/artifact.ts'
import { placeComment, readDoc } from '../../src/domains/checkpoints/place.ts'
import type { Format } from '../../src/domains/checkpoints/artifact.ts'
import { needOf } from '../../src/domains/errands/need.ts'
import { type ImageAnchor, srcHash } from '@software-factory/contract'
import {
  defaultAt,
  defaultDue,
  type DecisionForm,
  mermaidNodes,
  readDecisionForm,
  refuseNoOpDefault,
  scrub,
} from '../../src/domains/checkpoints/decision.ts'
import { nextMorning } from '../../src/kernel/clock.ts'
import {
  checkErrandScreen,
  readErrand,
  refuseHostClass,
  refuseVaultSecret,
  refuseUndialogable,
  screenByFuture,
  screenByRule,
  raiseRefusal,
  refuseNotYet,
  screenByNeed,
} from '../../src/domains/errands/errand.ts'
import {
  answerLink,
  decisionPage,
  decisionPageKey,
  deepLink,
  errandPage,
  sittingPage,
  isQuiet,
  issueHead,
  pageBackoffMs,
  quote,
  redact,
  reviewPageKey,
} from '../../src/domains/checkpoints/page.ts'

/** A comment made on `quote` alone, looked for in one revision: what the place rules say without context or heading. */
const anchorIn = (content: string, format: Format, quote: string, image: ImageAnchor | null = null) => {
  const comment = { revision: 1, quote, occurrence: null, prefix: null, suffix: null, path: null, image }
  return placeComment(comment, null, new Map([[1, readDoc(content, format)]]), 1).anchored ? 'anchored' : 'unanchored'
}
const anchorOf = (content: string, format: Format, quote: string) => anchorIn(content, format, quote)
const imageAnchorOf = (content: string, format: Format, image: ImageAnchor) => anchorIn(content, format, '', image)

const RAW = {
  class: 'direction',
  whyYours: 'What the server logs is what its users can ask support about.',
  question: 'Which logging library should the server use?',
  recommendation: 'pino',
  checked: 'Read the package sizes and the Bun support notes.',
  options: [
    { label: 'pino', leadsTo: 'JSON lines on stdout', reversible: true, cost: 'one dependency, fast' },
    { label: 'winston', leadsTo: 'transports to files', reversible: true, cost: 'heavier, more transports' },
    { label: 'drop the table', leadsTo: 'no log table at all', reversible: false, cost: 'the rows are gone' },
  ],
  noAnswer: { consequence: 'The lead logs with console until someone answers.', default: 'pino', waitMinutes: 30 },
}

const NO_DEFAULT = { consequence: RAW.noAnswer.consequence }

const form = (): DecisionForm => {
  const read = readDecisionForm(RAW)
  if (!read.ok) throw new Error(read.error.detail)
  return read.value
}

describe('readDecisionForm', () => {
  test('a complete form reads', () => {
    expect(form()).toMatchObject({ recommendation: 'pino', noAnswer: { default: 'pino', waitMinutes: 30 } })
  })

  test('a missing field is refused with the field named', () => {
    const { recommendation: _gone, ...without } = RAW
    const read = readDecisionForm(without)
    expect(read).toMatchObject({ ok: false, error: { kind: 'missing_field' } })
    expect(!read.ok && read.error.fields).toContain('recommendation')
    expect(!read.ok && read.error.detail).toContain('--recommendation "<label>"')
  })

  test('every missing field is named at once, nested ones by their path', () => {
    const read = readDecisionForm({
      question: 'q',
      options: [
        { label: 'a', reversible: true },
        { label: 'b', cost: 'x' },
      ],
    })
    expect(!read.ok && read.error.fields).toEqual(
      expect.arrayContaining([
        'recommendation',
        'checked',
        'options[0].cost',
        'options[1].reversible',
        'noAnswer.consequence',
      ]),
    )
  })

  test('a non-object is refused, not thrown on', () => {
    expect(readDecisionForm(null).ok).toBe(false)
    expect(readDecisionForm('a question').ok).toBe(false)
  })

  test('the recommendation and the default must be options; a default must be reversible and carry its wait', () => {
    const fields = (patch: Record<string, unknown>) => {
      const read = readDecisionForm({ ...RAW, ...patch })
      return read.ok ? [] : read.error.fields
    }
    expect(fields({ recommendation: 'bunyan' })[0]).toContain('recommendation')
    expect(fields({ noAnswer: { consequence: 'c', default: 'bunyan', waitMinutes: 5 } })[0]).toContain(
      'noAnswer.default',
    )
    expect(fields({ noAnswer: { consequence: 'c', default: 'drop the table', waitMinutes: 5 } })[0]).toContain(
      'not reversible',
    )
    expect(fields({ noAnswer: { consequence: 'c', default: 'pino' } })[0]).toContain('noAnswer.waitMinutes')
    expect(fields({ noAnswer: { consequence: 'c', waitMinutes: 5 } })[0]).toContain('noAnswer.default')
  })

  test('a recommendation that is no option lists the options, every violation at once', () => {
    const read = readDecisionForm({
      ...RAW,
      recommendation: 'use pino because it is fast',
      noAnswer: { consequence: 'c', default: 'bunyan', waitMinutes: 5 },
    })
    expect(read.ok).toBe(false)
    const fields = read.ok ? [] : read.error.fields
    expect(fields).toHaveLength(2)
    for (const field of fields) expect(field).toContain('the options are: pino | winston | drop the table')
    expect(!read.ok && read.error.detail).toContain('recommendation (not one of the options')
  })

  test('a Decision without a default needs only its consequence', () => {
    const read = readDecisionForm({ ...RAW, noAnswer: { consequence: 'It waits.' } })
    expect(read).toMatchObject({ ok: true, value: { noAnswer: { default: null, waitMinutes: null } } })
  })

  test('one option is no decision; labels are unique', () => {
    expect(readDecisionForm({ ...RAW, options: [RAW.options[0]] }).ok).toBe(false)
    const twice = readDecisionForm({ ...RAW, options: [RAW.options[0], { ...RAW.options[0], label: 'PINO' }] })
    expect(!twice.ok && twice.error.fields.join()).toContain('same label')
  })
})

describe('the form of a Decision', () => {
  const fields = (patch: Record<string, unknown>) => {
    const read = readDecisionForm({ ...RAW, ...patch })
    return read.ok ? [] : read.error.fields
  }
  const long = (n: number) => 'x'.repeat(n)
  const opts = RAW.options.slice(0, 2)

  test("a class that reaches him is one of five; any other word is refused, and says the choice is the lead's", () => {
    const { class: _gone, ...without } = RAW
    const missing = readDecisionForm(without)
    expect(!missing.ok && missing.error.fields[0]).toContain(
      'class (one of spend | direction | irreversible | people | security',
    )
    expect(!missing.ok && missing.error.fields[0]).toContain('is yours')
    expect(fields({ class: 'taste' })[0]).toContain('"taste" is none')
    for (const known of ['spend', 'direction', 'irreversible', 'people', 'security'])
      expect(
        fields({ class: known, ...(known === 'people' || known === 'security' ? { noAnswer: NO_DEFAULT } : {}) }),
      ).toEqual([])
    expect(fields({ class: 'look' })[0]).toContain('"look" is none')
  })

  test('a Decision about people or security takes no default and waits for his answer', () => {
    for (const held of ['people', 'security']) {
      const refused = fields({ class: held })
      expect(refused).toHaveLength(1)
      expect(refused[0]).toContain('noAnswer.default (a Decision of class people or security takes no default')
      expect(fields({ class: held, noAnswer: { ...NO_DEFAULT, waitMinutes: 30 } })[0]).toContain('takes no default')
      const open = readDecisionForm({ ...RAW, class: held, noAnswer: NO_DEFAULT })
      expect(open).toMatchObject({ ok: true, value: { noAnswer: { default: null, waitMinutes: null } } })
    }
    for (const kept of ['spend', 'direction', 'irreversible']) expect(fields({ class: kept })).toEqual([])
  })

  test('the question and the labels say what he sees: no backtick, path or code name', () => {
    const named = (patch: Record<string, unknown>) =>
      fields(patch).filter((field) => !field.startsWith('recommendation'))
    expect(named({ question: 'Keep the StatCard inset, or fixed heights?' })[0]).toContain(
      'question (holds the code name StatCard: say what he sees, or show it in an exhibit)',
    )
    expect(named({ question: 'Does focusNotObscured fail the card?' })[0]).toContain('focusNotObscured')
    expect(named({ question: 'Keep `make check` red?' })[0]).toContain('question (holds a backtick')
    for (const path of ['Move apps/server/src/a.ts?', 'Is /scenarios/x fine?', 'Is ~/notes ok?', 'Use ./run now?'])
      expect(named({ question: path })[0]).toContain('holds the path')
    const labelled = named({
      options: [{ ...opts[0], label: 'Keep StatCard' }, opts[1]],
      recommendation: 'Keep StatCard',
      noAnswer: { ...RAW.noAnswer, default: 'Keep StatCard' },
    })
    expect(labelled[0]).toContain('options[0].label (holds the code name StatCard')
    // words he reads pass: the listed product names, one slash without an extension, a hump and an acronym
    for (const question of [
      'Does the iPhone app on iOS and macOS use GitHub and TypeScript?',
      'Does the MacBook dialog or the TestFlight build need Touch ID?',
      'Should contact messages go through an outside AI filter, yes/no?',
      'Does the PR need an API key from OpenAI?',
    ])
      expect(named({ question })).toEqual([])
  })

  test('why it is his is one line of at most 140 characters', () => {
    expect(fields({ whyYours: undefined })).toContain('whyYours')
    expect(fields({ whyYours: long(141) })[0]).toContain('whyYours (141 characters: at most 140)')
    expect(fields({ whyYours: 'a\nb' })[0]).toContain('whyYours (one line')
  })

  test('the question is one sentence of at most 200 characters that ends in a question mark', () => {
    expect(fields({ question: 'Use pino.' })).toContain('question (one sentence that ends in a question mark)')
    expect(fields({ question: `${long(200)}?` })[0]).toContain('question (201 characters: at most 200)')
    expect(fields({ question: 'Which?\nAnd?' })[0]).toContain('question (one line')
  })

  test('two to four options, each with a label of at most 80, what it leads to and its cost of at most 160', () => {
    expect(fields({ options: opts.slice(0, 1) })).toContain('options (at least 2)')
    expect(fields({ options: [...RAW.options, { ...opts[0], label: 'a' }, { ...opts[0], label: 'b' }] })[0]).toContain(
      'options (at most 4, got 5)',
    )
    expect(fields({ options: [{ ...opts[0], label: long(81) }, opts[1]], recommendation: long(81) })).toEqual(
      expect.arrayContaining([expect.stringContaining('options[0].label (81 characters: at most 80)')]),
    )
    expect(fields({ options: [{ ...opts[0], leadsTo: undefined }, opts[1]] })).toEqual(['options[0].leadsTo'])
    expect(fields({ options: [{ ...opts[0], leadsTo: long(161) }, opts[1]] })[0]).toContain(
      'options[0].leadsTo (161 characters',
    )
    expect(fields({ options: [{ ...opts[0], cost: long(161) }, opts[1]] })[0]).toContain(
      'options[0].cost (161 characters',
    )
  })

  test('what was checked is at most three lines of 160 characters', () => {
    expect(fields({ checked: 'a\nb\nc' })).toEqual([])
    expect(fields({ checked: 'a\nb\nc\nd' })[0]).toContain('checked (4 lines: at most 3)')
    expect(fields({ checked: long(161) })[0]).toContain('checked line 1 (161 characters: at most 160)')
  })

  test('every violation is named at once', () => {
    const read = readDecisionForm({ question: 'q', options: [{ label: 'a' }, { label: 'b' }] })
    expect(!read.ok && read.error.fields.map((field) => field.split(' ')[0])).toEqual(
      expect.arrayContaining([
        'class',
        'whyYours',
        'question',
        'recommendation',
        'checked',
        'options[0].leadsTo',
        'options[1].cost',
        'noAnswer.consequence',
      ]),
    )
  })
})

describe('the exhibit of a Decision', () => {
  const read = (exhibit: unknown, patch: Record<string, unknown> = {}) =>
    readDecisionForm({ ...RAW, ...patch, exhibit })
  const fields = (exhibit: unknown, patch: Record<string, unknown> = {}) => {
    const result = read(exhibit, patch)
    return result.ok ? [] : result.error.fields
  }
  const long = (n: number) => 'x'.repeat(n)
  const labels = RAW.options.map((option) => option.label)

  test('no exhibit is fine; prose, an unknown kind or a non-object is not an exhibit', () => {
    expect(readDecisionForm(RAW)).toMatchObject({ ok: true, value: { exhibit: null } })
    expect(fields('some prose')).toEqual(['exhibit (a JSON object with a kind)'])
    expect(fields({ kind: 'essay' })[0]).toContain(
      'exhibit.kind (one of before_after | pictures | diagram | table | numbers; prose is not an exhibit)',
    )
  })

  test('before_after: one to three lines of at most 160 on each side', () => {
    expect(read({ kind: 'before_after', today: ['a'], after: ['b', 'c', 'd'] }).ok).toBe(true)
    expect(fields({ kind: 'before_after', today: [], after: ['b'] })).toEqual(['exhibit.today (1 to 3 lines, got 0)'])
    expect(fields({ kind: 'before_after', today: ['a'], after: ['1', '2', '3', '4'] })).toEqual([
      'exhibit.after (1 to 3 lines, got 4)',
    ])
    expect(fields({ kind: 'before_after', today: [long(161)], after: ['b'] })[0]).toContain(
      'exhibit.today[0] (161 characters',
    )
  })

  test('pictures: one per option, an https link, from the linked Spec', () => {
    const pictures = labels.map((option) => ({ option, image: `https://img.example.com/${option.length}.png` }))
    expect(read({ kind: 'pictures', pictures }, { artifact: 'artifact_1' }).ok).toBe(true)
    expect(fields({ kind: 'pictures', pictures })[0]).toContain('needs --artifact')
    expect(fields({ kind: 'pictures', pictures: pictures.slice(0, 2) }, { artifact: 'artifact_1' })[0]).toContain(
      'one for each option, once: missing drop the table',
    )
    expect(
      fields(
        {
          kind: 'pictures',
          pictures: [{ option: 'bunyan', image: 'https://a.example.com/x.png' }, ...pictures.slice(1)],
        },
        { artifact: 'artifact_1' },
      )[0],
    ).toContain('exhibit.pictures[0].option (not one of the options')
    expect(
      fields(
        { kind: 'pictures', pictures: pictures.map((p) => ({ ...p, image: 'http://a/x.png' })) },
        { artifact: 'artifact_1' },
      )[0],
    ).toContain('an https link')
  })

  test('diagram: a caption and one Mermaid figure of at most twelve nodes and 2000 characters', () => {
    const nodes = (n: number) =>
      `flowchart LR\n${Array.from({ length: n }, (_, i) => `  n${i} --> n${i + 1}`).join('\n')}`
    expect(mermaidNodes(nodes(11))).toBe(12)
    expect(read({ kind: 'diagram', caption: 'The flow', mermaid: nodes(11) }).ok).toBe(true)
    expect(fields({ kind: 'diagram', caption: 'The flow', mermaid: nodes(12) })).toEqual([
      'exhibit.mermaid (13 nodes: at most 12)',
    ])
    expect(mermaidNodes('stateDiagram-v2\n  [*] --> a: filed\n  a --> b: done\n  b --> [*]')).toBe(2)
    expect(mermaidNodes('flowchart TD\n  A[Start] -->|yes| B{Ok?}\n  A & C --> B')).toBe(3)
    expect(fields({ kind: 'diagram', mermaid: 'flowchart LR\n a --> b' })).toEqual(['exhibit.caption'])
    expect(fields({ kind: 'diagram', caption: 'c', mermaid: `flowchart LR\n a --> b\n%% ${long(2000)}` })[0]).toContain(
      'exhibit.mermaid (',
    )
  })

  test('table: the options against one to four criteria, one cell each', () => {
    const rows = labels.map((option) => ({ option, cells: ['a', 'b'] }))
    expect(read({ kind: 'table', criteria: ['speed', 'size'], rows }).ok).toBe(true)
    expect(fields({ kind: 'table', criteria: ['1', '2', '3', '4', '5'], rows })[0]).toBe(
      'exhibit.criteria (1 to 4 lines, got 5)',
    )
    expect(
      fields({
        kind: 'table',
        criteria: ['speed', 'size'],
        rows: [{ option: labels[0], cells: ['a'] }, ...rows.slice(1)],
      })[0],
    ).toContain('exhibit.rows[0].cells (one per criterion: 2, got 1)')
    expect(
      fields({
        kind: 'table',
        criteria: ['speed', 'size'],
        rows: rows.map((r) => ({ ...r, cells: [long(81), 'b'] })),
      })[0],
    ).toContain('exhibit.rows[0].cells[0] (81 characters')
    expect(fields({ kind: 'table', criteria: ['speed', 'size'], rows: rows.slice(1) })[0]).toContain(
      'exhibit.rows (one for each option, once',
    )
  })

  test('numbers: at most three figures, each with its unit', () => {
    const figure = { label: 'cost', value: '12', unit: 'USD a month' }
    expect(read({ kind: 'numbers', figures: [figure, figure, figure] }).ok).toBe(true)
    expect(fields({ kind: 'numbers', figures: [figure, figure, figure, figure] })).toEqual([
      'exhibit.figures (1 to 3, got 4)',
    ])
    expect(fields({ kind: 'numbers', figures: [{ ...figure, unit: '' }] })).toEqual(['exhibit.figures[0].unit'])
    expect(fields({ kind: 'numbers', figures: [{ ...figure, value: long(25) }] })[0]).toContain(
      'exhibit.figures[0].value (25 characters',
    )
  })
})

describe('the default', () => {
  test('the default is due once the wait has run out, and not before', () => {
    const asked = new Date('2026-03-01T12:00:00Z')
    expect(defaultDue(form(), asked, new Date('2026-03-01T12:29:59Z'))).toBeNull()
    expect(defaultDue(form(), asked, new Date('2026-03-01T12:30:00Z'))).toBe('pino')
    expect(defaultAt(form(), asked)?.toISOString()).toBe('2026-03-01T12:30:00.000Z')
    const noDefault = readDecisionForm({ ...RAW, noAnswer: { consequence: 'It waits.' } })
    expect(noDefault.ok && defaultDue(noDefault.value, asked, new Date('2027-01-01T00:00:00Z'))).toBeNull()
  })
})

describe('what leaves for a model', () => {
  test('a factory id is no secret, however long', () => {
    const id = 'errand_01a28e50-e812-772a-be22-88da60fd90ff'
    expect(scrub(`superseded by ${id}`)).toContain(id)
  })
  test('a secret flag with a space loses its value, as with an equals sign', () => {
    expect(scrub('x --api-key abcd1234efgh --token "wxyz9876abcd" --db-password\thunter2hunter2')).toBe(
      'x --api-key [redacted] --token "[redacted]" --db-password\t[redacted]',
    )
    for (const kept of [
      'run --token --next-flag-here',
      'the token expired yesterday, rotate the password tomorrow',
      'retry --token errand_01a28e50-e812-772a-be22-88da60fd90ff',
      'gh auth --with-token\nauthenticated',
    ])
      expect(scrub(kept)).toBe(kept)
  })
  test('secrets are scrubbed from what leaves for the model', () => {
    expect(scrub('use token=abcd1234efgh and Bearer abcdefghijkl1234 at https://u:p@host/x')).not.toMatch(
      /abcd1234efgh|abcdefghijkl1234|u:p@/,
    )
  })
})

describe('artifacts', () => {
  test('a submission names what is missing', () => {
    const read = readSubmission({ kind: 'memo', title: '', content: 'x' })
    expect(!read.ok && read.error.fields.join()).toMatch(/title.*kind/)
    expect(readSubmission({ kind: 'spec', title: 'T', content: '# T' })).toMatchObject({
      ok: true,
      value: { format: 'markdown' },
    })
    expect(readSubmission({ kind: 'decision', title: 'T', content: 'x' }).ok).toBe(false)
  })

  test('an annotation needs its quote and its comment', () => {
    const read = readAnnotation({ path: '' })
    expect(!read.ok && read.error.fields).toEqual(expect.arrayContaining(['quote', 'comment']))
    expect(readAnnotation({ quote: 'a', comment: 'b' })).toMatchObject({
      ok: true,
      value: { path: null, occurrence: null, prefix: null, suffix: null, image: null },
    })
  })

  test('an annotation may name its occurrence and the text around the quote; all three are optional', () => {
    expect(readAnnotation({ quote: 'a', comment: 'b', occurrence: 2, prefix: 'before ', suffix: ' after' })).toEqual({
      ok: true,
      value: { quote: 'a', path: null, occurrence: 2, prefix: 'before ', suffix: ' after', image: null, comment: 'b' },
    })
    // a space at the edge is part of the context, an empty one is none
    expect(readAnnotation({ quote: 'a', comment: 'b', occurrence: 0, prefix: '', suffix: ' x' })).toMatchObject({
      value: { occurrence: 0, prefix: null, suffix: ' x' },
    })
    for (const bad of [
      { occurrence: -1 },
      { occurrence: 1.5 },
      { occurrence: 2_147_483_648 },
      { occurrence: '1' },
      { prefix: 3 },
      { suffix: 'x'.repeat(500) },
    ]) {
      const read = readAnnotation({ quote: 'a', comment: 'b', ...bad })
      expect(read.ok).toBe(false)
    }
  })

  test('an annotation may hang on a picture: the quote is derived, a spot is both coordinates, the text fields are not kept', () => {
    expect(
      readAnnotation({
        quote: 'ignored',
        occurrence: 4,
        prefix: 'x',
        path: ' Screens ',
        comment: ' b ',
        image: { occurrence: 1, srcHash: 'a1b2c3d4', label: '  Overview \n page ' },
      }),
    ).toEqual({
      ok: true,
      value: {
        quote: 'Image 2: Overview page',
        path: 'Screens',
        occurrence: null,
        prefix: null,
        suffix: null,
        image: { occurrence: 1, srcHash: 'a1b2c3d4', label: 'Overview page', x: null, y: null },
        comment: 'b',
      },
    })
    expect(readAnnotation({ comment: 'b', image: { occurrence: 0, srcHash: '', x: 0.25, y: 1 } })).toMatchObject({
      ok: true,
      value: { quote: 'Image 1 · spot 25% / 100%', image: { label: '', x: 0.25, y: 1 } },
    })
    // a null x and y are none
    expect(readAnnotation({ comment: 'b', image: { occurrence: 0, srcHash: '', x: null, y: null } })).toMatchObject({
      value: { image: { x: null, y: null } },
    })
  })

  test('a picture annotation names each wrong field of its image, and still needs its comment', () => {
    const fields = (raw: Record<string, unknown>) => {
      const read = readAnnotation({ comment: 'b', ...raw })
      return read.ok ? [] : read.error.fields
    }
    expect(fields({ image: {} })).toEqual([
      'image.occurrence (a whole number from 0)',
      "image.srcHash ('' or up to 8 lowercase hex characters)",
    ])
    expect(fields({ image: 'first' })).toEqual(['image (an object: occurrence, srcHash, label, x, y)'])
    expect(fields({ comment: ' ', image: { occurrence: 0, srcHash: '' } })).toEqual(['comment'])
    const good = { occurrence: 0, srcHash: 'abcdef12' }
    for (const [image, field] of [
      [{ ...good, occurrence: -1 }, 'image.occurrence'],
      [{ ...good, occurrence: 1.5 }, 'image.occurrence'],
      [{ ...good, occurrence: 2_147_483_648 }, 'image.occurrence'],
      [{ ...good, occurrence: '1' }, 'image.occurrence'],
      [{ ...good, srcHash: 'ABCDEF12' }, 'image.srcHash'],
      [{ ...good, srcHash: 'abcdef123' }, 'image.srcHash'],
      [{ ...good, srcHash: 7 }, 'image.srcHash'],
      [{ ...good, label: 3 }, 'image.label'],
      [{ ...good, label: 'x'.repeat(301) }, 'image.label'],
      [{ ...good, x: 0.5 }, 'image.x and image.y'],
      [{ ...good, y: 0.5 }, 'image.x and image.y'],
      [{ ...good, x: 1.1, y: 0.5 }, 'image.x and image.y'],
      [{ ...good, x: 0.5, y: -0.1 }, 'image.x and image.y'],
      [{ ...good, x: '0.5', y: 0.5 }, 'image.x and image.y'],
    ] as const) {
      expect(fields({ image }).map((f) => f.split(' (')[0])).toEqual([field])
    }
    // a label of exactly the cap is fine once its whitespace is folded
    expect(readAnnotation({ comment: 'b', image: { ...good, label: ` ${'x'.repeat(300)} ` } }).ok).toBe(true)
  })

  test('an edited comment is trimmed, not empty and not over the cap', () => {
    expect(readComment({ comment: '  fixed  ' })).toEqual({ ok: true, value: 'fixed' })
    for (const raw of [{}, { comment: '   ' }, { comment: 'x'.repeat(100_000) }, null]) {
      expect(readComment(raw).ok).toBe(false)
    }
  })

  test('a Markdown quote is found through the marks that do not show', () => {
    const md = '# Plan\n\nWe **keep** the _queue_ in [Postgres](https://example.com/pg).\n\n- first\n- second'
    expect(readableText(md, 'markdown')).toBe('Plan We keep the queue in Postgres. first second')
    expect(anchorOf(md, 'markdown', 'keep the queue in Postgres')).toBe('anchored')
    expect(anchorOf(md, 'markdown', 'keep the queue in Redis')).toBe('unanchored')
  })

  test('a Markdown quote is found across table cells, raw tags, escapes and entities, as the page shows them', () => {
    const md = [
      '| Option | Cost |',
      '|:-|-:|',
      '| Fair queue | low \\| cost |',
      '',
      'Alpha<br>beta &amp; gamma \\*not bold\\* caf&eacute; &check;',
    ].join('\n')
    expect(readableText(md, 'markdown')).toBe('Option Cost Fair queue low | cost Alphabeta & gamma *not bold* café ✓')
    // a quote taken from the rendered page: cells come apart with a tab, which folds to a space
    for (const quote of [
      'Option Cost',
      'Fair queue low | cost',
      'Fair queue\tlow | cost',
      'Alphabeta & gamma *not bold* café ✓',
    ])
      expect(anchorOf(md, 'markdown', quote)).toBe('anchored')
    expect(anchorOf(md, 'markdown', 'Option Redis')).toBe('unanchored')
  })

  test('an autolink keeps its text, a raw tag does not', () => {
    const md = 'See <https://example.com/wait> or mail <me@example.com>, then a<br>b and <span>kept</span>.'
    expect(readableText(md, 'markdown')).toBe('See https://example.com/wait or mail me@example.com, then ab and kept.')
    for (const quote of ['https://example.com/wait', 'mail me@example.com', 'ab and kept.'])
      expect(anchorOf(md, 'markdown', quote)).toBe('anchored')
  })

  test('blocks nested in a list or a quote stay apart from the words before them', () => {
    expect(readableText('- Storage\n  - Postgres keeps the queue\n\n> said\n> - so', 'markdown')).toBe(
      'Storage Postgres keeps the queue said so',
    )
  })

  test('the words of a details block are on the page, those of other raw HTML are not', () => {
    const source =
      '<details><summary>Why Postgres</summary> the detail </details>\n\n<details>\n<summary>More</summary>\n\nInside.\n\n</details>\n\n<div>gone</div>'
    expect(readableText(source, 'markdown')).toBe('Why Postgres the detail More Inside.')
  })

  test('a rule row of a table shows nothing, and a plain rule or list marker is not one', () => {
    expect(readableText('| a | b |\n|-|-|\n| c | d |', 'markdown')).toBe('a b c d')
    expect(readableText('above\n\n---\n\n- item - with a dash', 'markdown')).toBe('above item - with a dash')
  })

  test('an HTML quote is found in its text, not its tags or scripts', () => {
    const html =
      '<h1>Plan</h1><p>We keep the <b>queue</b> in Postgres &amp; Redis.</p><script>const secret = "hidden"</script>'
    expect(anchorOf(html, 'html', 'keep the queue in Postgres & Redis')).toBe('anchored')
    expect(anchorOf(html, 'html', 'hidden')).toBe('unanchored')
    expect(anchorOf(html, 'html', '<b>')).toBe('unanchored')
  })

  test('an HTML quote matches what the browser shows: marks kept, inline tags glued, entities decoded', () => {
    const html =
      '<p>Run <code>make</code>, then <code>make_check</code> &middot; see &#183; and &#xB7; &mdash; <em>done</em>.</p><!-- hidden --><div>a</div><div>b</div>'
    expect(readableText(html, 'html')).toBe('Run make, then make_check \u00b7 see \u00b7 and \u00b7 \u2014 done. a b')
    for (const quote of ['make,', 'make_check', 'make_check \u00b7 see', 'see \u00b7 and \u00b7 \u2014 done.', 'a b'])
      expect(anchorOf(html, 'html', quote)).toBe('anchored')
    for (const quote of ['make ,', 'makecheck', 'hidden', '&middot;'])
      expect(anchorOf(html, 'html', quote)).toBe('unanchored')
  })

  test('typographic quotes and common symbols decode', () => {
    expect(readableText('<p>don&rsquo;t &ldquo;stop&rdquo; at 5&deg; &ne; 6</p>', 'html')).toBe(
      'don’t “stop” at 5° ≠ 6',
    )
    // the accented letters of Latin-1 and a check mark, written by name, as a page shows them
    expect(readableText('<p>caf&eacute; na&iuml;ve&nbsp;&check; &Uuml;ber</p>', 'html')).toBe('café naïve ✓ Über')
  })

  test('numeric entities out of range or unknown named ones stay as written', () => {
    expect(readableText('<p>&#0; &#x110000; &bogus; &lt;b&gt;</p>', 'html')).toBe('&#0; &#x110000; &bogus; <b>')
  })

  test('a Markdown quote keeps its own marks stripped, as its source (regression)', () => {
    const md = 'Run `make_check` and keep the *queue*.'
    expect(anchorOf(md, 'markdown', 'make_check and keep the queue')).toBe('anchored')
    expect(anchorOf(md, 'markdown', 'keep the *queue*')).toBe('anchored')
  })

  test('the pictures of an HTML document: a figure is one, a bare img or svg is one, one inside an svg is not', () => {
    const html = [
      '<figure><img src="/a.png" alt="alt a"><figcaption>The <b>first</b>\n shot</figcaption></figure>',
      '<img src="/b.png" alt="  Shot  b ">',
      '<svg aria-label="Diagram"><svg aria-label="inner"><circle/></svg><img src="/in.png" alt="inside"></svg>',
      '<figure><figcaption>Late caption</figcaption><svg aria-label="chart"></svg><img src="/skipped.png"></figure>',
      '<figure><p>no picture</p></figure>',
      '<figure><div><figure><img src="/n.png" alt="nested"></figure></div></figure>',
      "<IMG SRC='/c.png' ALT=Upper>",
      '<img data-src="/lazy.png" alt="no src">',
    ].join('\n')
    expect(imageRefs(html, 'html')).toEqual([
      { hash: srcHash('/a.png'), label: 'The first shot' },
      { hash: srcHash('/b.png'), label: 'Shot b' },
      { hash: '', label: 'Diagram' },
      { hash: '', label: 'Late caption' },
      { hash: srcHash('/n.png'), label: 'nested' },
      { hash: srcHash('/c.png'), label: 'Upper' },
      { hash: '', label: 'no src' },
    ])
  })

  test('an image src is read as written: entities decoded, quotes stripped; comments, scripts and styles hide pictures', () => {
    const html = [
      '<img src="/x.png?a=1&amp;b=2" alt="Fish &amp; chips">',
      '<!-- <img src="/commented.png"> -->',
      '<script>document.write(\'<img src="/script.png">\')</script>',
      '<style>img[src="/style.png"] { color: red }</style>',
    ].join('')
    expect(imageRefs(html, 'html')).toEqual([{ hash: srcHash('/x.png?a=1&b=2'), label: 'Fish & chips' }])
  })

  test('an inline svg is labelled as the frame labels it: aria-label, else its <title> (an alt, a caption or none otherwise)', () => {
    const html = [
      '<svg><title>Queue &amp; flow</title><rect/></svg>',
      '<svg aria-label="Named"><title>Ignored</title></svg>',
      '<svg><g/></svg><svg><title>Second title</title></svg>',
      '<figure><svg><title>In a figure</title></svg><figcaption>Caption wins</figcaption></figure>',
      '<svg/><svg><title>After a self-closed one</title></svg>',
      '<svg><svg><circle/></svg><title>After a nested one</title></svg>',
    ].join('')
    expect(imageRefs(html, 'html')).toEqual([
      { hash: '', label: 'Queue & flow' },
      { hash: '', label: 'Named' },
      { hash: '', label: '' },
      { hash: '', label: 'Second title' },
      { hash: '', label: 'Caption wins' },
      { hash: '', label: '' },
      { hash: '', label: 'After a self-closed one' },
      { hash: '', label: 'After a nested one' },
    ])
  })

  test('the pictures of a Markdown document: every image in order, with its title cut off, none in fenced code', () => {
    const md = [
      '# Shots',
      '![First  shot](https://x.test/1.png)',
      'text ![](https://x.test/2.png "A title") and [a link](https://x.test/3.png)',
      '```md',
      '![in code](https://x.test/code.png)',
      '```',
      '~~~',
      '![in tilde](https://x.test/tilde.png)',
      '~~~',
      '![last](./4.png)',
    ].join('\n')
    expect(imageRefs(md, 'markdown')).toEqual([
      { hash: srcHash('https://x.test/1.png'), label: 'First shot' },
      { hash: srcHash('https://x.test/2.png'), label: '' },
      { hash: srcHash('./4.png'), label: 'last' },
    ])
  })

  test('a picture comment is anchored while a picture of the revision resolves from it', () => {
    const image = { occurrence: 1, srcHash: srcHash('/b.png'), label: 'b', x: null, y: null }
    const two = '<img src="/a.png" alt="a"><img src="/b.png" alt="b">'
    expect(imageAnchorOf(two, 'html', image)).toBe('anchored')
    expect(imageAnchorOf('<img src="/b.png" alt="b"><img src="/a.png" alt="a">', 'html', image)).toBe('anchored')
    expect(imageAnchorOf('<img src="/a.png" alt="a"><img src="/c.png" alt="c">', 'html', image)).toBe('unanchored')
    expect(imageAnchorOf('<p>no pictures</p>', 'html', image)).toBe('unanchored')
    expect(imageAnchorOf('![b](/b.png)', 'markdown', image)).toBe('anchored')
  })

  test('an empty quote anchors nowhere', () => {
    expect(anchorOf('text', 'markdown', '  ')).toBe('unanchored')
  })

  test('a Decision renders as its form', () => {
    const text = renderDecisionForm(form())
    expect(text).toContain('# Which logging library should the server use?')
    expect(text).toContain('**drop the table** (not reversible)')
    expect(text).toContain('After 30 minutes the default is taken: **pino**')
  })

  test('a table exhibit keeps a pipe in a cell inside its cell', () => {
    const text = renderDecisionForm({
      ...form(),
      exhibit: {
        kind: 'table',
        criteria: ['Speed | cost'],
        rows: [
          { option: 'pino', cells: ['fast | cheap'] },
          { option: 'winston', cells: ['slow'] },
        ],
      },
    })
    expect(text).toContain('| Option | Speed \\| cost |')
    expect(text).toContain('| pino | fast \\| cheap |')
  })
})

describe('errands', () => {
  test('an Errand needs its summary', () => {
    expect(readErrand({ detail: 'x', tried: 'y', need: 'hands' }).ok).toBe(false)
    expect(
      readErrand({ summary: ' Approve the portal ', tried: ' looked for a token ', need: 'hands', host: 'portal' }),
    ).toMatchObject({
      ok: true,
      value: { summary: 'Approve the portal', tried: 'looked for a token' },
    })
  })

  test('an Errand for his hands or a secret carries the command he runs, or names the portal or the phone', () => {
    const base = { summary: 'Approve the build', tried: 'looked for a token' }
    const refused = (raw: Record<string, unknown>) => {
      const read = readErrand({ ...base, ...raw })
      return read.ok ? [] : read.error.fields.filter((field) => field.startsWith('cmd'))
    }
    for (const need of ['hands', 'secret']) {
      expect(refused({ need })[0]).toContain("--cmd '<command>' --host macbook")
      expect(refused({ need, host: 'macbook' })).toHaveLength(1)
      expect(refused({ need, cmd: 'make secrets-seed', host: 'macbook' })).toEqual([])
      expect(refused({ need, host: 'portal' })).toEqual([])
      expect(refused({ need, host: 'iphone' })).toEqual([])
    }
    // a step done by hand has no command to give; a secret always does
    expect(refused({ need: 'hands', host: 'any' })).toEqual([])
    expect(refused({ need: 'secret', host: 'any' })[0]).toContain('--need hands --host any')
    // a place Errand is held by its own rule, not by this one
    expect(refused({ need: 'place' })).toEqual([])
  })

  test('an Errand names what was tried, and the refusal says so', () => {
    const read = readErrand({ summary: 'Approve the portal', need: 'hands' })
    expect(read.ok).toBe(false)
    expect(!read.ok && read.error.fields[0]).toStartWith('tried')
  })

  test('an Errand for what the host does is refused with the route to take', () => {
    const refusal = (summary: string, tried = 'looked around', detail: string | null = null) =>
      refuseHostClass({
        summary,
        detail,
        tried,
        check: null,
        doneWhen: null,
        command: null,
        host: null,
        needKey: null,
        about: null,
        thing: null,
        join: null,
        need: 'hands',
      })
    // Issue 409: a token mint and a door route.
    expect(refusal('Mint a door token for kuma and set its route')).toContain('factory door token new')
    // Issue 412: monitor routes into other repos: a lead routes to any project itself.
    expect(refusal('Set the 11 HyperDX monitor routes to the other repos')).toContain('route a monitor to any project')
    // Issue 425: installs.
    expect(refusal('Install exiftool and magick on the mini')).toContain('Makefile target')
    expect(refusal('Run brew install exiftool')).toContain('Makefile target')
    // Issue 483: a sudo step, unless the lead shows what it ran without.
    expect(refusal('Run sudo launchctl bootstrap for the agent')).toContain('without root')
    expect(
      refusal('Run sudo launchctl bootstrap for the agent', 'tried it without sudo: the plist needs /Library'),
    ).toBeNull()
    // Issue 1114: a sudo step that is the owner's MacBook command passes, whatever the words say.
    expect(
      refuseHostClass({
        summary: 'Run sudo launchctl bootstrap for the agent',
        detail: null,
        tried: 'looked around',
        check: null,
        doneWhen: null,
        command: 'sudo launchctl bootstrap system /Library/LaunchDaemons/x.plist',
        host: 'macbook',
        needKey: null,
        about: null,
        thing: null,
        join: null,
        need: 'secret',
      }),
    ).toBeNull()
    expect(refusal('Run sudo launchctl bootstrap for the agent')).toContain('MacBook-only')
    // Issues 379 and 443: a verdict pointer for a Report.
    expect(refusal('Point the owner at the verdict: the Report does not show in Yours')).toContain(
      '--repo software-factory',
    )
    // A person's hands pass.
    expect(refusal('Approve the App Store build in the portal')).toBeNull()
    expect(refusal('Plug the cable into the device')).toBeNull()
  })
})

describe('a secret in a vault the mini serves', () => {
  const raised = (summary: string, tried: string, detail: string | null = null) =>
    refuseHostClass({
      summary,
      detail,
      tried,
      check: null,
      doneWhen: null,
      command: null,
      host: null,
      needKey: null,
      about: null,
      thing: null,
      join: null,
      need: 'secret',
    })

  test('a raise to create a field or read a missing ref is refused with both commands', () => {
    const refusal = raised('Create the field api-key on item deploy in 1Password', 'looked at the docs')
    expect(refusal).toContain('secrets-run read')
    expect(refusal).toContain('secrets-run put')
    expect(raised('Create the field X on item Y', 'checked the vault')).toContain('secrets-run put')
    // a command that runs the full seal on his MacBook is his biometric pass
    expect(
      refuseHostClass({
        summary: 'The ref op://dev/app/token is missing from the mini cache',
        detail: null,
        tried: 'looked around',
        check: null,
        doneWhen: null,
        command: 'make secrets-seed',
        host: 'macbook',
        needKey: null,
        about: null,
        thing: null,
        join: null,
        need: 'secret',
      }),
    ).toBeNull()
    // a gate that fails closed is no refusal of secrets-run
    expect(raised('Create the field X on item Y', 'the deploy gate fails closed on a missing ref')).toContain(
      'secrets-run put',
    )
    // a rate limit of another tool is no refusal of secrets-run
    expect(raised('Create the field X on item Y', 'gh api hit a rate limit')).toContain('secrets-run put')
    expect(raised('Reseal the secrets cache', 'looked around')).toContain('secrets-run read')
    expect(raised('The ref op://dev/app/token is missing from the mini cache', 'looked around')).toContain(
      'secrets-run read',
    )
  })

  test('a tried that quotes the refusal of secrets-run is raised', () => {
    for (const tried of [
      'secrets-run read op://dev/app/token: vault not served',
      'secrets-run put failed: the work account is not reachable',
      'secrets-run: rate limit, retry in 900s',
    ])
      expect(raised('Create the field X on item Y', tried)).toBeNull()
  })

  test('the work account, a biometric and a passphrase reach the owner as before', () => {
    expect(raised('Reseal the cache for the work account', 'looked around')).toBeNull()
    expect(raised('Create the field X on item Y: needs a biometric', 'looked around')).toBeNull()
    expect(raised('Unlock the vault with the passphrase and add the item', 'looked around')).toBeNull()
  })

  test('factory errand request gets the same class', () => {
    const request = (summary: string, detail: string | null = null) =>
      refuseVaultSecret({ summary, detail, command: null, host: null })
    const refusal = request('Create the field X on item Y')
    expect(refusal).toContain('secrets-run read')
    expect(refusal).toContain('secrets-run put')
    expect(request('Create the field X on item Y', 'secrets-run put: vault not served')).toBeNull()
    // a one-line request has no detail: its summary carries the quote
    expect(request('Create the field X on item Y: secrets-run put says vault not served')).toBeNull()
    expect(request('Ref v2.3.0 missing from the build cache on the mini; the release needs a rerun')).toBeNull()
    expect(request('Secrets cache: 1 new ref missing from the mini cache', 'one biometric pass')).toBeNull()
    expect(request('Plug the cable into the device')).toBeNull()
    // a web form or a build cache is not a vault
    expect(request('Create a new item in the Shopify admin and add the field SKU')).toBeNull()
    expect(request('The build cache lacks refs for the next run')).toBeNull()
    expect(request('1Password ref dev/app/token missing from the cache; needs fetching')).toContain('secrets-run read')
    expect(request('Ref v3.1 missing from the yarn cache; rerun the install')).toBeNull()
    expect(request('1Password ref dev/app/token is missing from the cache; the portal is down')).toContain(
      'secrets-run read',
    )
    expect(request('1Password admin: missing ref op://dev/app/token from the mini cache')).toContain('secrets-run read')
    expect(request('Ref v2.3.0 missing from the build cache; the release needs a rerun')).toBeNull()
    expect(request('Add the SKU field to the item in the Shopify admin')).toBeNull()
    expect(request('Add the item to the HashiCorp Vault config')).toBeNull()
    expect(request('Refresh the token; it is missing from the cache')).toBeNull()
  })
})

describe('a command the dialog can run', () => {
  const refusal = (command: string | null) =>
    refuseUndialogable({
      summary: 's',
      detail: null,
      tried: 't',
      check: null,
      doneWhen: null,
      command,
      host: 'macbook',
      needKey: null,
      about: null,
      thing: null,
      join: null,
      need: 'hands',
    })

  test('ssh -t and a sudo that asks on a terminal are refused with the sudo -S route', () => {
    for (const command of [
      'ssh -t homelab sudo systemctl restart x',
      'ssh -tt homelab "sudo -S true"',
      'ssh -o RequestTTY=yes homelab true',
      'ssh -i ~/.ssh/k -t homelab uptime',
      'sudo launchctl bootstrap system /Library/LaunchDaemons/x.plist',
      'ssh homelab sudo sysctl -w kern.maxvnodes=1',
      "ssh homelab 'sudo -u root restic unlock'",
      'cd /tmp && sudo make install',
    ]) {
      expect({ command, refusal: refusal(command) }).toEqual({
        command,
        refusal: expect.stringContaining('sudo -S'),
      })
    }
  })

  test('sudo -S piped from op, sudo -n, a plain command and a remote -t flag pass', () => {
    for (const command of [
      null,
      'make keys',
      'op read "op://Private/homelab-server/password" --account <account> | ssh homelab \'sudo -S restic unlock\'',
      'ssh homelab sudo -n true',
      'sudo -u root -S true',
      'ssh homelab ls -t /var/log',
      'ssh-keygen -t ed25519 -f /tmp/k',
      'ssh -o BatchMode=yes homelab true',
      'echo pseudo-sudoers',
    ])
      expect({ command, refusal: refusal(command) }).toEqual({ command, refusal: null })
  })
})

describe('the Errand screen', () => {
  test('a root step with a MacBook command reaches the owner by rule, and a rule turn-away never names the password', () => {
    expect(
      screenByNeed({ summary: 'Install the daemon', detail: null, command: 'sudo make install', host: 'macbook' }),
    ).toMatchObject({ need: 'secret', note: expect.stringContaining('sudo password') })
    expect(screenByNeed({ summary: 'Install the daemon', detail: null, command: null, host: null })).toBeNull()
    expect(
      screenByNeed({ summary: 'Click the button', detail: null, command: 'make deploy', host: 'macbook' }),
    ).toBeNull()
    expect(screenByNeed({ summary: 'Install', detail: null, command: 'sudo make install', host: 'iphone' })).toBeNull()
    expect(screenByRule({ summary: 'Bootstrap', detail: 'Run `launchctl bootstrap` with sudo' })).toBeNull()
  })

  test('a release for the mini reaches the owner by rule as an approval, a reseal as a secret, and neither asks the model', () => {
    expect(
      screenByNeed({
        summary: "Release the colleague's commit",
        detail: null,
        command: "ssh mini 'make -C ~/gate deploy-release SHA=78088f16'",
        host: 'macbook',
      }),
    ).toMatchObject({ need: 'approval' })
    expect(
      screenByNeed({
        summary: 'Reseal the mini secrets',
        detail: null,
        command: "cd ~/SourceRoot/dotfiles && hc run --timeout 900 'make secrets-seed'",
        host: 'macbook',
      }),
    ).toMatchObject({ need: 'secret' })
    // a command that names a secret is never an approval, whatever it is addressed to
    expect(
      screenByNeed({ summary: 'Install', detail: null, command: "ssh mini 'sudo make install'", host: 'macbook' }),
    ).toMatchObject({ need: 'secret' })
  })

  test('a MacBook command that runs op reaches the owner by rule, whatever the verb, flags or pipe (issue 1664)', () => {
    const command = "op item get shutterflow-masters-b2 --account acct --fields label=key --reveal | ssh box 'b2 ls'"
    expect(
      screenByNeed({ summary: 'Read-only B2 listing probe', detail: null, command, host: 'macbook' }),
    ).toMatchObject({ need: 'secret' })
    for (const line of [
      'op --account acct item get x',
      'op document get x > f',
      'op inject -i a.tpl',
      'echo 1 | op whoami',
    ])
      expect(screenByNeed({ summary: 'List it', detail: null, command: line, host: 'macbook' })).toMatchObject({
        need: 'secret',
      })
    // an unrelated word that starts with op, and an op command addressed to no MacBook, are left to the screen
    expect(screenByNeed({ summary: 'List it', detail: null, command: 'ops item get x', host: 'macbook' })).toBeNull()
    const protect = 'gh api -X PUT repos/jkrumm/free-planning-poker/branches/v1/protection --input p.json'
    expect(screenByNeed({ summary: 'Protect v1', detail: null, command: protect, host: 'macbook' })).toMatchObject({
      need: 'place',
    })
    expect(
      screenByNeed({
        summary: 'Add a ruleset',
        detail: null,
        command: 'gh api repos/o/r/rulesets -f name=x',
        host: 'macbook',
      }),
    ).toMatchObject({ need: 'place' })
    expect(
      screenByNeed({
        summary: 'Read rules',
        detail: null,
        command: 'gh api -X GET repos/o/r/rulesets',
        host: 'macbook',
      }),
    ).toBeNull()
    expect(
      screenByNeed({
        summary: 'Read protection',
        detail: null,
        command: 'gh api repos/o/r/branches/v1/protection',
        host: 'macbook',
      }),
    ).toBeNull()
    const quoted = "gh api -X PUT 'repos/jkrumm/x/branches/v1/protection' --input p.json"
    expect(screenByNeed({ summary: 'Protect v1', detail: null, command: quoted, host: 'macbook' })).toMatchObject({
      need: 'place',
    })
    const equalsForm = 'gh api -X=DELETE repos/o/r/rulesets/1'
    expect(
      screenByNeed({ summary: 'Drop a ruleset', detail: null, command: equalsForm, host: 'macbook' }),
    ).toMatchObject({
      need: 'place',
    })
    const lastMethod = 'gh api -X GET repos/o/r/rulesets -X DELETE repos/o/r/rulesets/1'
    expect(
      screenByNeed({ summary: 'Drop a ruleset', detail: null, command: lastMethod, host: 'macbook' }),
    ).toMatchObject({ need: 'place' })
    expect(
      needOf({
        summary: 'Ruleset for the browser release check',
        detail: null,
        command: 'gh api -X PUT repos/o/r/rulesets -f name=x',
        host: 'macbook',
      }),
    ).toBe('place')
    expect(screenByNeed({ summary: 'List it', detail: null, command: command, host: 'portal' })).toBeNull()
  })

  test('an Errand whose words say it cannot be done yet is turned back (2026-12-17: a TestFlight tap before the build)', () => {
    const summary = 'Tap two ASK notifications on the next TestFlight build'
    const detail =
      'The build would start about 12:53 local at the earliest; two ASK notifications will arrive on the phone.'
    expect(screenByFuture({ summary, detail })).toMatchObject({ verdict: 'turn_away' })
    expect(screenByFuture({ summary, detail })?.reason.length).toBeLessThanOrEqual(300)
    expect(refuseNotYet({ summary, detail })).toContain('Nothing was raised')
    expect(
      screenByFuture({ summary: 'Wait for it', detail: 'Once the release workflow finishes, tap Approve' }),
    ).not.toBeNull()
    expect(screenByFuture({ summary: 'Plug in the phone', detail: 'It is on the desk' })).toBeNull()
    expect(
      screenByFuture({ summary: 'Approve the App Store build 41', detail: 'It is processed and live in TestFlight' }),
    ).toBeNull()
    expect(refuseNotYet({ summary: 'Enable Push in the portal', detail: null })).toBeNull()
    // an act word beside a wait does not hide it
    for (const both of [
      'Approve the release once the release workflow finishes',
      'Tap Approve once the next build is live',
      'The next release is not built yet; when you are back, check it',
    ])
      expect(screenByFuture({ summary: both, detail: null })).not.toBeNull()
    // what his own tap starts is no wait
    for (const own of [
      'Approve the release: once you tap it, the release ships to the store',
      'Tap Approve on the deploy gate: the deploy will start on the mini',
      'Tap the update prompt on the phone',
    ])
      expect(screenByFuture({ summary: own, detail: null })).toBeNull()
    // a reaction Errand is raised with the thing it reacts to, not before it exists
    for (const early of [
      'Tap the ASK notification on the phone: it will arrive in a minute',
      'Answer the question the lead is about to send',
      'Approve the notification once it arrives on the phone',
      'Tap the notification: it has not been sent yet',
      'Answer the question the lead is about to send; the Allow prompt is already on the phone',
      'Tap the ASK notification that is coming in an hour',
      'Tap the ASK notification once you are back: it is coming in an hour',
      'Tap the ASK notification that will arrive after you approve the deploy',
      'Tap the ASK notification after you approve the deploy: it arrives in an hour',
      'Approve the deploy notification: once you approve it, the ASK notification will arrive in an hour, then tap it',
    ])
      expect(screenByFuture({ summary: early, detail: null })).not.toBeNull()
    // a prompt already in front of him is shown as today
    for (const now of [
      'Tap the Allow Notifications prompt that is already on screen',
      'Tap Allow on the prompt; once you tap it, the confirmation shows up',
      'Tap the notification that is already showing for build 1.2, though a second will arrive after it',
      'Answer the ASK notification on the lock screen',
      'Tap the notification that is already showing, though a second will arrive after it',
    ])
      expect(screenByFuture({ summary: now, detail: null })).toBeNull()
    // the raise path refuses it before an Issue waits
    expect(
      raiseRefusal(
        {
          summary,
          detail,
          tried: 'looked',
          check: null,
          doneWhen: null,
          command: null,
          host: null,
          needKey: null,
          about: null,
          thing: null,
          join: null,
          need: 'hands',
        },
        null,
      ),
    ).toMatchObject({ rule: 'not_yet' })
  })

  test('a command a token can run is turned away by rule', () => {
    expect(screenByRule({ summary: 'Run `make deploy`', detail: null })).toMatchObject({ verdict: 'turn_away' })
    expect(screenByRule({ summary: 'Deploy it', detail: 'Use `gh pr merge 12` for this' })).toMatchObject({
      verdict: 'turn_away',
    })
    expect(screenByRule({ summary: 'Deploy it', detail: '```\nmake deploy\n```' })).toMatchObject({
      verdict: 'turn_away',
    })
    expect(screenByRule({ summary: 'Deploy it', detail: '$ git push' })?.reason.length).toBeLessThanOrEqual(300)
  })

  test('a hands word, or no command, keeps the Errand', () => {
    expect(
      screenByRule({ summary: 'Run the deploy', detail: 'Tap the button in the portal after `make deploy`' }),
    ).toBeNull()
    expect(screenByRule({ summary: 'Call the bank to lift the card block', detail: null })).toBeNull()
    expect(screenByRule({ summary: 'Run the deploy', detail: null })).toBeNull()
    expect(screenByRule({ summary: 'Deploy it', detail: 'Run `make deploy` on the MacBook' })).toBeNull()
    for (const words of [
      'Approve the prompt',
      'Press OK',
      'Answer the dialog',
      'Watch the screen',
      'On the laptop',
      'The sim card',
      'Grant the permission prompt',
    ])
      expect(screenByRule({ summary: words, detail: 'then run `make deploy`' })).toBeNull()
    expect(screenByRule({ summary: 'Approve the App Store build', detail: null })).toBeNull()
    expect(screenByRule({ summary: 'Plug in the phone', detail: 'It is on the desk' })).toBeNull()
  })

  test('an answer is held to its shape', () => {
    expect(checkErrandScreen({ verdict: 'pass', reason: ' a person ' })).toEqual({ action: 'pass', note: 'a person' })
    expect(checkErrandScreen({ verdict: 'turn_away', reason: ` ${'x'.repeat(400)} ` })).toEqual({
      action: 'turn_away',
      reason: 'x'.repeat(300),
    })
    expect(checkErrandScreen({ verdict: 'turn_away', reason: '   ' }).action).toBe('refused')
  })
})

describe("the owner's line", () => {
  test("a lead's words are quoted, redacted and cut", () => {
    const text = quote('Use op://vault/item/field and 10.0.0.12 at /Users/someone/secret/path/file.txt "now"')
    expect(text).toBe("“Use [secret] and [host] at …/file.txt 'now'”")
    expect(quote('word '.repeat(80))).toHaveLength(202)
    expect(redact('https://example.com/a?token=abc#frag')).toBe('https://example.com/a')
  })

  test('the head names the number and the repo, never a path', () => {
    expect(issueHead({ id: 'issue_12', repo: '/Users/someone/SourceRoot/software-factory' })).toBe(
      'Issue 12 (software-factory)',
    )
  })

  test("a page key is the checkpoint's: a replay finds the page it planned", () => {
    expect(decisionPageKey('decision_1')).toBe(decisionPageKey('decision_1'))
    expect(reviewPageKey('artifact_1', 1)).not.toBe(reviewPageKey('artifact_1', 2))
  })

  const paged = (labels: string[], fallback: string | null = null) =>
    decisionPage({
      issue: { id: 'issue_3', repo: 'example' },
      link: deepLink('https://console.example.test', 'decision_1'),
      answerUrl: answerLink('https://console.example.test/', 'decision_1'),
      decision: 'decision_1',
      question: 'Which logger?',
      options: labels.map((label) => ({ label })),
      default: fallback,
      form: 'f1',
    })

  test('three options are three lines, the default marked, and three buttons that answer', () => {
    const page = paged(['pino', 'winston', 'none'], 'winston')
    expect(page.body.split('\n').slice(1)).toEqual(['1. “pino”', '2. “winston” (default)', '3. “none”'])
    const url = 'https://console.example.test/v1/decisions/decision_1/answer'
    expect(page.actions).toEqual(
      ['pino', 'winston', 'none'].map((label) => ({ label, url, body: `{"answer":"${label}","form":"f1"}` })),
    )
  })

  test('four options give the lines and no button, and so does a label the line may not carry', () => {
    const four = paged(['a', 'b', 'c', 'd'])
    expect(four.body.split('\n')).toHaveLength(5)
    expect(four.actions).toEqual([])
    const secret = paged(['use op://vault/item/field', 'keep'])
    expect(secret.actions).toEqual([])
    expect(secret.body).toContain('1. “use [secret]”')
  })

  test("an Errand's page says the act, the minutes and what stops, never the command", () => {
    const about = { link: deepLink('https://console.example.test/', 'errand_1'), errand: 'errand_1', act: 'Release it' }
    const stops = { id: 'issue_3', repo: '/w/example', title: 'ship the change' }
    const page = errandPage({ ...about, minutes: 2, stops, endsAt: null })
    expect(page).toMatchObject({
      kind: 'errand',
      issueId: 'issue_3',
      title: 'One step for you',
      link: 'https://console.example.test/yours?item=errand_1',
    })
    expect(page.body.split('\n')).toEqual([
      '“Release it”, 2 minutes.',
      'Issue 3 (example) “ship the change” waits for it.',
    ])
    const ending = errandPage({ ...about, minutes: null, stops: null, endsAt: new Date(2026, 10, 29, 23, 5) })
    expect(ending.body.split('\n')).toEqual(['“Release it”', 'It ends at 23:05.'])
    expect(ending.issueId).toBe('')
  })

  test("the sitting's notice gives the minutes and its address", () => {
    const at = new Date('2026-11-29T10:00:00Z')
    expect(sittingPage({ consoleUrl: 'https://console.example.test/', minutes: 8, at })).toMatchObject({
      body: '8 minutes here, whenever you like',
      link: 'https://console.example.test/yours/sitting',
    })
    expect(nextMorning(new Date(2026, 10, 29, 6, 0)).getDate()).toBe(29)
    expect(nextMorning(new Date(2026, 10, 29, 7, 0)).getDate()).toBe(30)
  })

  test('the quiet hours run from 23:00 to 07:00 local', () => {
    const at = (hour: number, minute = 0) => isQuiet(new Date(2026, 10, 29, hour, minute))
    expect([at(22, 59), at(23), at(2), at(6, 59), at(7), at(12)]).toEqual([false, true, true, true, false, false])
  })

  test('the backoff doubles from 30 s to 5 min', () => {
    expect([1, 2, 3, 4, 5, 6].map(pageBackoffMs)).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000])
  })
})

describe('refuseNoOpDefault', () => {
  const withLabel = (label: string): DecisionForm => ({
    ...form(),
    recommendation: label,
    noAnswer: { consequence: 'x', default: null, waitMinutes: null },
  })

  test.each([
    'Keep waiting',
    'keep waiting for the review',
    'Wait for review',
    'Do nothing',
    'Hold',
    'No-op',
    'Park',
    'Park until image-gateway ships portrait',
    'Park the Issue until the vendor releases',
    'Close and refile',
    'close as dropped and refile it',
    'Drop it',
  ])('%s is no choice', (label) => {
    expect(refuseNoOpDefault(withLabel(label))).toContain('factory errand raise')
  })

  test.each([
    'pino',
    'Wait for Issue 12 to land, then ship',
    'Wait for Issue 12 to land then ship',
    'Hold the release and ship the hotfix instead',
    'Merge when CI is green',
    'Park the old route and ship the new one',
    'Drop the legacy route and ship the new one',
    'Drop A or keep it',
    'Drop',
  ])('%s is a choice', (label) => {
    expect(refuseNoOpDefault(withLabel(label))).toBeNull()
  })

  test('a no-op default is refused even when the recommendation is real', () => {
    const base = form()
    const read = { ...base, noAnswer: { consequence: 'x', default: 'Keep waiting', waitMinutes: 30 } }
    expect(refuseNoOpDefault(read)).toContain('"Keep waiting"')
  })
})
