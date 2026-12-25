import type { DecisionForm } from './decision.ts'
import { decisionPageKey, issueHead, redact, reviewPageKey } from './page.ts'

/**
 * What waits for the owner's answer, written as a question for the phone (Iris): the question, its options with what each
 * does, why it is asked and what it blocks. Finished text, no model. The limits are Iris's own
 * (`contracts/schema/asks.create.request.json` in its repo).
 */
export type AskKind = 'decision' | 'review' | 'gate'

export interface AskOption {
  id: string
  label: string
  detail?: string
  recommended?: boolean
  destructive?: boolean
}

/** A picture of a Decision's exhibit: the label of its option and the link the Spec gives it. */
export interface PictureLink {
  label: string
  link: string
}

export interface Question {
  /** Iris's idempotency key: the checkpoint's page key plus the digest of the form it was written for */
  key: string
  kind: AskKind
  /** the Decision, artifact or gate it is about */
  checkpoint: string
  /** the form digest: an amended checkpoint is another question */
  form: string
  /** the Issue it is about */
  issueId: string
  question: string
  /** the text Iris shows before the pictures: why it is the owner's, and what happens with no answer */
  context: string
  /** a Decision's exhibit pictures in option order; Iris gets each as an upload (`withPictures`) */
  pictures: PictureLink[]
  /** the last sentence of the context, after the pictures: the Issue the question is about */
  tail: string
  options: AskOption[]
  text: 'none' | 'optional' | 'required'
  /** what Iris shows as taken without an answer: only a reversible option whose time has not come */
  fallback: { option: string; at: Date } | null
  /** the Console's page for it */
  url: string
  /** what each option id stands for in the factory's words: a Decision's label, a verdict, a gate's answer */
  readings: Record<string, string>
}

const LIMIT = { question: 160, label: 40, detail: 140, sentence: 400, options: 5 } as const

const clean = (text: string): string => redact(text.replace(/\s+/g, ' ').trim())

function cut(text: string, max: number): string {
  const one = clean(text)
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one
}

/** A sentence that ends in a full stop, cut at `LIMIT.sentence`. */
const sentence = (text: string): string => `${cut(text, LIMIT.sentence).replace(/[.!?…\s]+$/, '')}.`

/** Iris takes only a question that ends in `?`, at most 160 characters. */
function fitQuestion(text: string): string {
  const one = clean(text).replace(/[?.!:…\s]+$/, '')
  return `${one.length > LIMIT.question - 1 ? `${one.slice(0, LIMIT.question - 2).trimEnd()}…` : one}?`
}

/** Labels cut to Iris's 40 characters; two that read alike once cut (Iris refuses a repeat) get a number each. */
function labelsOf(labels: readonly string[]): string[] {
  const cutLabels = labels.map((label) => cut(label, LIMIT.label))
  if (new Set(cutLabels.map((label) => label.toLowerCase())).size === cutLabels.length) return cutLabels
  return labels.map((label, at) => cut(`${at + 1}. ${label}`, LIMIT.label))
}

/** The key Iris holds an ask under: the page's key plus the form it was written for. */
const askKey = (pageKey: string, form: string): string => `${pageKey}:${form}`

const gatePageKey = (gate: string): string => `page:gate:${gate}`

type Head = { id: string; repo: string }

export function decisionQuestion(about: {
  issue: Head
  decision: string
  form: DecisionForm
  /** `formDigest(form)` */
  digest: string
  askedAt: Date
  now: Date
  link: string
}): Question {
  const { form } = about
  const head = issueHead(about.issue)
  const labels = labelsOf(form.options.map((option) => option.label))
  const options = form.options.map((option, at): AskOption => {
    const detail = cut(option.leadsTo ?? option.cost, LIMIT.detail)
    return {
      id: `o${at + 1}`,
      label: labels[at] ?? option.label,
      ...(detail === '' ? {} : { detail }),
      ...(option.label.toLowerCase() === form.recommendation.toLowerCase() && { recommended: true }),
      // an option nobody can take back, and every option of a question about spend, asks for a second look
      ...((!option.reversible || form.class === 'spend') && { destructive: true }),
    }
  })
  const due =
    form.noAnswer.default !== null && form.noAnswer.waitMinutes !== null
      ? new Date(about.askedAt.getTime() + form.noAnswer.waitMinutes * 60_000)
      : null
  const taken = options.find((_, at) => form.options[at]?.label === form.noAnswer.default)
  return {
    key: askKey(decisionPageKey(about.decision), about.digest),
    kind: 'decision',
    checkpoint: about.decision,
    form: about.digest,
    issueId: about.issue.id,
    question: fitQuestion(form.question),
    context: [
      ...(form.whyYours ? [sentence(`Yours because ${form.whyYours}`)] : []),
      ...(form.noAnswer.consequence ? [sentence(`With no answer: ${form.noAnswer.consequence}`)] : []),
    ].join(' '),
    pictures: picturesIn(form, labels),
    tail: sentence(`${head} waits for your answer`),
    options,
    text: 'optional',
    fallback:
      due !== null && due.getTime() > about.now.getTime() && taken && !taken.destructive
        ? { option: taken.id, at: due }
        : null,
    url: about.link,
    readings: Object.fromEntries(options.map((option, at) => [option.id, form.options[at]?.label ?? option.label])),
  }
}

export function reviewQuestion(about: {
  issue: Head
  artifact: string
  revision: number
  kind: 'concept' | 'spec'
  title: string
  link: string
}): Question {
  const head = issueHead(about.issue)
  const form = `r${about.revision}`
  return {
    key: askKey(reviewPageKey(about.artifact, about.revision), form),
    kind: 'review',
    checkpoint: about.artifact,
    form,
    issueId: about.issue.id,
    question: fitQuestion(`${head}: is the ${about.kind} ${cut(about.title, 80)} good to build on`),
    context: [
      sentence(`${head} waits for your verdict on revision ${about.revision}`),
      sentence(`Looks good lets the lead build on the ${about.kind} and apply your comments`),
      sentence('Needs changes sends it back for a new revision, and so does a typed note'),
    ].join(' '),
    options: [
      {
        id: 'good',
        label: 'Looks good',
        detail: 'The lead builds on it and applies your open comments.',
        recommended: true,
      },
      { id: 'changes', label: 'Needs changes', detail: 'Sends it back; the lead writes a new revision.' },
    ],
    pictures: [],
    tail: '',
    text: 'optional',
    fallback: null,
    url: about.link,
    readings: { good: 'looks_good', changes: 'changes' },
  }
}

export function gateQuestion(about: {
  issue: Head
  gate: string
  /** the gate's question */
  ref: string
  answers: readonly { answer: string; does: string }[]
  defaultAnswer: string | null
  due: Date | null
  now: Date
  /** the digest of the gate's terms */
  digest: string
  link: string
}): Question {
  const head = issueHead(about.issue)
  const labels = labelsOf(about.answers.map((option) => option.answer))
  const choosable = about.answers.length >= 2 && about.answers.length <= LIMIT.options
  const options = choosable
    ? about.answers.map((option, at): AskOption => ({
        id: `o${at + 1}`,
        label: labels[at] ?? option.answer,
        detail: cut(option.does, LIMIT.detail),
      }))
    : []
  const taken = options.find((_, at) => about.answers[at]?.answer === about.defaultAnswer)
  return {
    key: askKey(gatePageKey(about.gate), about.digest),
    kind: 'gate',
    checkpoint: about.gate,
    form: about.digest,
    issueId: about.issue.id,
    question: fitQuestion(`${head}: ${about.ref}`),
    context: [
      sentence(`${head} is held until you answer`),
      about.defaultAnswer !== null && about.due !== null
        ? sentence(
            `With no answer by ${about.due.toISOString().slice(0, 16).replace('T', ' ')} UTC the default is taken: ${about.defaultAnswer}`,
          )
        : sentence('Nothing else ends the wait'),
    ].join(' '),
    options,
    pictures: [],
    tail: '',
    text: options.length > 0 ? 'none' : 'required',
    fallback:
      taken && about.due !== null && about.due.getTime() > about.now.getTime()
        ? { option: taken.id, at: about.due }
        : null,
    url: about.link,
    readings: Object.fromEntries(options.map((option, at) => [option.id, about.answers[at]?.answer ?? option.label])),
  }
}

/** The exhibit's pictures in the form's option order, each under its option's label; none for any other exhibit. */
function picturesIn(form: DecisionForm, labels: readonly string[]): PictureLink[] {
  if (form.exhibit?.kind !== 'pictures') return []
  const { pictures } = form.exhibit
  return form.options.flatMap((option, at) =>
    pictures
      .filter((picture) => picture.option === option.label)
      .map((picture) => ({ label: labels[at] ?? option.label, link: picture.image })),
  )
}

/**
 * The question once Iris holds its pictures: the text, then each picture under its option's label in option order, a
 * picture that did not reach Iris named in a sentence, and the Issue's head last.
 */
export function withPictures(question: Question, shown: readonly { label: string; ref: string | null }[]): Question {
  const notShown = shown
    .filter((picture) => picture.ref === null)
    .map((picture) => sentence(`The picture of "${picture.label}" is on the Console page`))
  const images = shown.flatMap((picture) =>
    picture.ref === null ? [] : [`${picture.label}\n\n![${picture.label}](${picture.ref})`],
  )
  const lead = [question.context, ...notShown].filter((text) => text !== '').join(' ')
  const context = [lead, ...images, question.tail].filter((text) => text !== '').join('\n\n')
  return { ...question, context }
}

/** What an answer from Iris says, in the factory's words. */
export type Reading =
  | { kind: 'option'; value: string; note: string | null }
  | { kind: 'text'; text: string }
  | { kind: 'unknown' }

export function readAnswer(
  readings: Readonly<Record<string, string>>,
  answer: { option: string | null; text: string | null },
): Reading {
  const text = answer.text?.trim() || null
  if (answer.option !== null) {
    const value = readings[answer.option]
    return value === undefined ? { kind: 'unknown' } : { kind: 'option', value, note: text }
  }
  return text === null ? { kind: 'unknown' } : { kind: 'text', text }
}

/** The one sentence that closes the ask on the phone: what was recorded, or why not. */
export const outcomeLine = {
  recorded: (head: string, answer: string): string => cut(`Recorded: ${answer}. ${head} goes on.`, 400),
  refused: (why: string): string => cut(`Not recorded: ${why}. Answer it in the Console.`, 400),
  /** a verdict that stands is not replaced in the Console either, and what he typed with this one is not passed on */
  stands: (head: string, standing: string): string =>
    cut(`Not recorded: ${standing} stands. To change the build, send a new note on ${head}.`, 400),
}
