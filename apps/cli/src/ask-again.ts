/**
 * Which writes the CLI asks again after a closed connection or a timeout, when the first one may have been applied. Every
 * non-GET operation is in exactly one of the three tables (`apps/cli/test/ask-again.test.ts`): a new one gets its table
 * only after reading what its route does with a repeat.
 */

/** The server records a repeat of this body field once; where the caller gave none, the CLI sets one per invocation. */
export const NAMED_BY: Readonly<Record<string, 'call' | 'key'>> = {
  'issue.amend': 'call',
  'issue.block': 'call',
  'lead.to-mini': 'call',
  'issue.cancel': 'call',
  'issue.close': 'call',
  'issue.defer': 'call',
  'issue.name': 'call',
  'issue.new': 'key',
  'issue.note': 'call',
  'issue.pause': 'call',
  'issue.prio': 'key',
  'issue.refile': 'call',
  'issue.reopen': 'call',
  'issue.seat': 'call',
  'issue.ship': 'call',
  'issue.withdraw': 'call',
  'session.note': 'call',
}

/**
 * The server knows a repeat by what it says, so these are asked again as they are. The CLI sets no name: a `call` or
 * `key` replaces the content as the identity, and the same ask in a later run would be filed a second time.
 */
export const REPLAYED_BY_CONTENT: ReadonlySet<string> = new Set([
  // a repeat finds nothing left to move and its `supersedes` edge stored
  'issue.supersede',
  // the same caller's same answer is answered `replayed` and notes nothing
  'gate.answer',
  // the same time, sign and words keep the stored row and replay the lead's note; a repeated `--now` ends nothing more
  'matter.later',
  // a plan that stands so already records nothing and answers `changed: false`
  'plan.close',
  'plan.pause',
  'plan.rank',
  'plan.resume',
  'artifact.collection-new',
  'artifact.new',
  // a chat shows a thing once: the same card or picture again is the stored message
  'thread.put',
  // a read mark is idempotent: a repeat moves nothing back
  'artifact.collection-read',
  'artifact.read',
  // the visit mark is the same: a repeat inside the visit only moves seen_at
  'read.since-visit',
  'errand.raise',
  'errand.request',
  // a word taken back stays so: a repeat changes nothing and answers the same word
  'permission.withdraw',
  // a word that stands stays so: a repeat answers the same word
  'permission.restore',
  'issue.ask',
  // the same limit for the same Issue is stored once: a repeat answers `stored: false`
  'issue.cures',
  // one handover per attempt: the same attempt asking again is answered yes again and records nothing
  'issue.hand-over',
  // the same words on a mark are a replay; a hold replaces the repo's and a release with none left answers released: false
  'mark.hold',
  'mark.release',
  'mark.reply',
  // the same marks have their Issue: it answers `filed: false`
  'mark.file',
  // the body's own id names the chat or the message: the same id again answers the stored one
  'thread.new',
  'thread.open',
  'thread.tell',
  'thread.unsay',
  'thread.probe',
  // an ended chat stays ended, and the takes are answered again
  'thread.probe-end',
  'thread.send',
  // an ended chat stays ended, the split's own id and a passed message's name the copy, and a chat moved twice is the same
  'thread.end',
  // an open chat stays open
  'thread.reopen',
  'thread.split',
  'thread.pass',
  'thread.move',
  // the act's own key names it, and a judgment asked again stores the same word
  'change.add',
  'change.judge',
  // the same kind and why on the same hour changes nothing
  'limit.correct',
  'insight.not-useful',
  // a repeat hands out the same messages and moves no time
  'thread.take',
  // the same say is the same message: it answers the stored one
  'thread.say',
  // one act a commit of a plan: a repeat answers `stored: false`
  'thread.landed',
  // the read mark only moves forward, and a chat pinned or unpinned twice is the same chat
  'thread.read',
  'thread.pin',
  'thread.retry',
  'thread.stop',
  'thread.probe-stop',
  'thread.seat',
  'thread.probe-seat',
  'thread.unpin',
  // put away twice keeps the chat away, back twice keeps it there
  'thread.put-away',
  'thread.put-back',
  // the same page again is no new version, and the same title changes nothing
  'thread.write-notes',
  'thread.name',
  // setting the same clock again is the same clock, and off twice takes nothing
  'thread.rhythm',
  // an answer to a referral is one event by its referral and receiver: a repeat answers replayed
  'team.decline',
  'team.take',
  // one row a host: the same drain again keeps its start, a return with nothing drained answers `drained: false`
  'host.drain',
  'host.return',
  // one open ask a project: the same call again answers `asked: false`
  'deploy.now',
])

const NO_NAME = 'the body names no call or key, so a repeat is not known as one'

/** Asked again only after a refused connection, whatever the body carries; each with why (`docs/operations.md`). */
export const NEVER_ASKED_AGAIN: Readonly<Record<string, string>> = {
  'thread.join': 'a repeat of a join that happened is refused: the chat has ended',
  'thread.undo': 'a repeat of an undo that happened is refused: the chat was not joined or split off',
  'away.end': NO_NAME,
  'away.set': NO_NAME,
  'accounts.mode': NO_NAME,
  'artifact.annotate': NO_NAME,
  'artifact.annotation-reply': NO_NAME,
  'artifact.collection-edit': NO_NAME,
  'artifact.collection-pin': NO_NAME,
  'artifact.link': NO_NAME,
  'artifact.retire': NO_NAME,
  'artifact.revise': NO_NAME,
  'artifact.submit': NO_NAME,
  'artifact.verdict': NO_NAME,
  'capacity.admit': 'each call admits the next Issue',
  'capacity.refresh': NO_NAME,
  'decision.answer': NO_NAME,
  'decision.change': NO_NAME,
  'decision.take-default': NO_NAME,
  'desk.push': NO_NAME,
  'door.report': NO_NAME,
  'door.route-remove': NO_NAME,
  'door.route-set': NO_NAME,
  'errand.approve': NO_NAME,
  'errand.check': 'it runs a shell command',
  'errand.done': NO_NAME,
  'errand.join': NO_NAME,
  'errand.push': 'it opens a dialog on the MacBook',
  'errand.return': NO_NAME,
  'errand.turn-back': NO_NAME,
  'issue.answer': 'the server ignores its call: a repeat could answer another open Decision with the same words',
  'issue.link': NO_NAME,
  'issue.unlink': NO_NAME,
  'issue.replan': 'a removed edge asked again answers unknown_edge, so an applied removal would read as failed',
  'loop.run': 'it runs the loop again',
  'plan.after': NO_NAME,
  'plan.pass': NO_NAME,
  'plan.replan': NO_NAME,
  'plan.settle': NO_NAME,
  'plan.unafter': NO_NAME,
  'project.sync': NO_NAME,
  'queue.prio': NO_NAME,
  'queue.quiet': NO_NAME,
  'queue.set': NO_NAME,
  'signal.dismiss': NO_NAME,
  'signal.file': NO_NAME,
  'signal.promote': NO_NAME,
  'team.log': NO_NAME,
  'team.note': NO_NAME,
  'team.pause': NO_NAME,
  'team.refer':
    'each call to a member makes a new referral and, unless the receiver is paused, wakes it (a parked one when its park ends)',
  'team.resume': NO_NAME,
}

type Fields = Record<string, unknown>

/**
 * The body as it is sent: with a name of this invocation's own where the operation takes one and the caller gave none.
 * A name the contract requires stays the caller's to give. `session note --id` is the older spelling of its `call`.
 */
export function namedBody(
  op: { operationId: string; bodyFields: readonly { name: string; required: boolean }[] },
  body: unknown,
): unknown {
  const name = NAMED_BY[op.operationId]
  const field = op.bodyFields.find((f) => f.name === name)
  if (!name || !field || field.required || typeof body !== 'object' || body === null) return body
  const fields = body as Fields
  if (fields[name] !== undefined || (op.operationId === 'session.note' && fields.id !== undefined)) return body
  return { ...fields, [name]: crypto.randomUUID() }
}

/** `Call.replayable` of an operation's request; absent, the transport reads it from the body. */
export function replayableOf(operationId: string, body: unknown): boolean | undefined {
  if (operationId in NEVER_ASKED_AGAIN) return false
  if (REPLAYED_BY_CONTENT.has(operationId)) return true
  if (operationId === 'session.note' && typeof (body as Fields | null | undefined)?.id === 'string') return true
  return undefined
}
