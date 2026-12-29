import type { Question } from '@software-factory/contract'
import type { Key } from '../../kernel/keys.ts'

/**
 * What a chat's agent is told of a question an agent under it asks him: once when it is asked, once when it is answered.
 * The ids are the chat, the Decision and which of the two, so each is stored once however often it is read. Pure.
 */

export const QUESTION_IDS = 'question:'

/** What was asked before this is never told: every old answer would else wake its chat at once. */
export const QUESTIONS_SINCE = new Date('2026-12-29T08:00:00Z')

export interface ChatQuestion {
  thread: number
  question: Question
  /** null while it is open */
  answer: string | null
  settledBy: string | null
  answeredAt: Date | null
}

/** A chat that was not told the question hears its answer only this soon after it: it was answered between two looks. */
export const ANSWER_NEWS_MS = 10 * 60_000

export const askedId = (thread: number, decision: string): Key => `${QUESTION_IDS}${thread}:${decision}:asked` as Key
export const answeredId = (thread: number, decision: string): Key =>
  `${QUESTION_IDS}${thread}:${decision}:answered` as Key

/** His own word, or one given for him by his delegate. */
export const byHim = (settledBy: string | null): boolean =>
  settledBy === 'owner' || settledBy === 'owner:hermes' || settledBy === 'orchestrator'

const who = ({ change, issue }: Question): string => `${change} (${issue})`

export function askedText(question: Question): string {
  const { matter, answers, proposed, otherwise } = question
  return [
    `The agent of ${who(question)}, which runs under this chat, asks him:`,
    matter,
    ...answers.map(
      ({ answer, means }, index) => `- ${answer}${means ? `: ${means}` : ''}${index === proposed ? ' (proposed)' : ''}`,
    ),
    `Without an answer: ${otherwise}`,
    'The question stands in this chat for him, and his answer goes straight to that agent. Answer nothing for him.',
  ].join('\n')
}

export function answeredText({ question, answer, settledBy }: ChatQuestion): string {
  const how = byHim(settledBy)
    ? 'He answered'
    : settledBy === 'default'
      ? 'No answer came, so this holds'
      : 'The factory settled it'
  return [
    `The question of ${who(question)} is settled, and its agent has the answer.`,
    `Asked: ${question.matter}`,
    `${how}: ${answer ?? ''}`,
  ].join('\n')
}
