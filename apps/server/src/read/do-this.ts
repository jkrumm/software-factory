import type { DoMachine, DoThis, ErrandCard, NeedKind, SetByYou } from '@software-factory/contract'
import type { Host } from '../kernel/hands.ts'

/**
 * What the owner does about an item of Needs you: the steps, the machine and the command to copy. Built here so the Console
 * composes nothing from words (`docs/operations.md`). Pure: every input is a stored fact of the item.
 */

/** A time as the owner's list words it everywhere: UTC to the minute. */
const utc = (at: Date | string): string => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`

/** `text` as one shell word. */
const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`

/** The command that gives one answer to an owner gate: the one place it is composed. */
export const gateCommand = (gate: string, answer: string | null): string =>
  `factory gate answer ${gate} --answer ${answer === null ? '<answer>' : quoted(answer)}`

/** A block before its place is worded. */
type Plan = Omit<DoThis, 'where' | 'machine'> & { machine: DoMachine }

const number = (issue: string): string => issue.replace(/^issue_/, '')

/** What a work-repo item shows the read token: that there is something, never what. */
export const REDACTED_DO_THIS: DoThis = {
  steps: ['The words of work in a private repository are not shown here.'],
  machine: null,
  where: 'Not shown here',
  command: null,
  ends: null,
}

const MACHINE_OF_HOST: Record<Host, DoMachine> = {
  macbook: 'macbook',
  iphone: 'iphone',
  portal: 'portal',
  any: 'anywhere',
}

const WHERE_WORDS: Record<DoMachine, string> = {
  console: 'In the Console',
  mini: 'In a terminal on the mini',
  macbook: 'On the MacBook',
  iphone: 'On the iPhone',
  portal: 'In the web portal it names',
  anywhere: 'In any terminal',
}

export interface DoThisFacts {
  kind: NeedKind
  id: string
  issue: string | null
  repo: string | null
  /** when the factory takes the Decision's default, or from when a comment ask's author may; null for everything else */
  defaultAt: Date | null
  /** a Decision's default answer, an owner gate's default */
  defaultAnswer: string | null
  now: Date
  /** a direction question answered at the ask: the option the work goes on with while he can still turn it */
  goesOn?: string | undefined
  /** an owner gate: its answers; absent when the row stated none */
  answers?: readonly { answer: string }[]
  /** an Errand's request: the command, where the hands are, what it needs */
  command: string | null
  host: Host | null
  need: 'secret' | 'hands' | 'approval' | 'place' | null
  /** an Errand's card: its steps replace the general first sentence */
  card?: ErrandCard | null
  /** a quarantined signal: the repo the screen proposes for an unrouted monitor, and whether it is one */
  unrouted: { proposal: string | null } | null
  /** a long wait: when its time ends and how many Issues wait behind it */
  wait: { until: string; held: number } | null
}

const takenAt = (at: Date, now: Date): string =>
  at.getTime() > now.getTime() ? `on ${utc(at)}` : `at its next pass (due since ${utc(at)})`

function errandPlan(facts: DoThisFacts): Plan {
  if (facts.need === 'approval')
    return {
      steps: [
        'Check the command shown, then press Approve.',
        "It runs on the mini, as the factory's own user: no MacBook, no 1Password.",
      ],
      machine: 'console',
      command: null,
      ends: null,
    }
  const host = facts.host ?? 'any'
  // a request that needs his MacBook or a secret of his is done there, whatever its words name
  const machine: DoMachine =
    host === 'any' && (facts.need === 'place' || facts.need === 'secret') ? 'macbook' : MACHINE_OF_HOST[host]
  const where = WHERE_WORDS[machine]
  const first = facts.command ? `${where}, run the command.` : `${where}, do what the detail says.`
  const written = facts.card?.steps
  return {
    steps: [
      ...(written ?? [first]),
      // the words of the workflow are data: he is told they were written for him
      ...(written && facts.card?.from.steps === 'screen' ? ['The factory wrote the steps above for you.'] : []),
      'Then press Done, or write a note and press Answer or Turn back.',
    ],
    machine,
    command: facts.command,
    ends: null,
  }
}

function gatePlan(facts: DoThisFacts): Plan {
  const answers = facts.answers ?? []
  const steps =
    answers.length === 0
      ? [
          facts.defaultAnswer !== null
            ? `The command gives the default "${facts.defaultAnswer}"; change the answer to give another.`
            : 'Write your answer in place of <answer>.',
          'Run the command in a terminal on the mini: the Console cannot answer a gate.',
        ]
      : [
          facts.defaultAnswer !== null
            ? `Choose an answer below, or keep the default "${facts.defaultAnswer}".`
            : 'Choose an answer below.',
          'Copy its command and run it in a terminal on the mini: the Console cannot answer a gate.',
        ]
  return {
    steps,
    machine: 'mini',
    // each answer carries its own command (`NeedItem.gate.answers`), so the block gives one only where there are none
    command: answers.length === 0 ? gateCommand(facts.id, facts.defaultAnswer) : null,
    ends:
      facts.defaultAnswer !== null && facts.defaultAt
        ? `The default "${facts.defaultAnswer}" is taken ${takenAt(facts.defaultAt, facts.now)}.`
        : null,
  }
}

function planOf(facts: DoThisFacts): Plan {
  switch (facts.kind) {
    case 'decision':
      if (facts.goesOn !== undefined) {
        return {
          steps: ['Nothing waits on you. To change it, run the command with another option in place of the taken one.'],
          machine: 'mini',
          command: `factory decision change ${facts.id} ${quoted(facts.goesOn)}`,
          ends: `It goes on with ${facts.goesOn}. Change it if you want.`,
        }
      }
      return {
        steps: ['Open it and press the option you choose; a note to the lead is optional.'],
        machine: 'console',
        command: null,
        ends:
          facts.defaultAt && facts.defaultAnswer !== null
            ? `The factory takes "${facts.defaultAnswer}" ${takenAt(facts.defaultAt, facts.now)} if you have not answered.`
            : null,
      }
    case 'review':
      return {
        steps: ['Open it and give a verdict: Looks good, With notes or Changes (a note is needed for Changes).'],
        machine: 'console',
        command: null,
        ends: null,
      }
    case 'comment':
      return {
        steps: ['Nothing waits on you: read the page and comment if you disagree.'],
        machine: 'console',
        command: null,
        ends: facts.defaultAt
          ? facts.defaultAt.getTime() > facts.now.getTime()
            ? `Its author may take its defaults from ${utc(facts.defaultAt)}; opening the page clears this line.`
            : `Its author may have taken its defaults since ${utc(facts.defaultAt)}; your comment still counts.`
          : null,
      }
    case 'gate':
      return gatePlan(facts)
    case 'errand':
      return errandPlan(facts)
    case 'held_signal': {
      const repo = facts.repo ?? facts.unrouted?.proposal ?? '<repo>'
      return {
        steps: [
          facts.repo === null
            ? facts.unrouted?.proposal
              ? `Press Promote to route it to ${facts.unrouted.proposal}, or Dismiss it with a reason.`
              : 'Name the repo it belongs to and press Promote, or Dismiss it with a reason.'
            : 'Press Promote to make it work, or Dismiss it with a reason.',
          'From a terminal on the mini, the command promotes it.',
        ],
        machine: 'console',
        command: `factory signal promote ${facts.id} --repo ${repo}`,
        ends: null,
      }
    }
    case 'long_wait':
      return {
        steps: [
          'Nothing for you to do: it wakes by itself.',
          'To see why it still waits, run the command on the mini.',
        ],
        machine: 'mini',
        command: facts.issue ? `factory issue show ${number(facts.issue)} --format plain` : null,
        ends: facts.wait
          ? `The planning pass wakes it once its time (${utc(facts.wait.until)}) has passed; ${facts.wait.held} open Issue${facts.wait.held === 1 ? '' : 's'} wait behind it.`
          : null,
      }
  }
}

/** A plan with the words of its place, the one table the steps use too. */
const finish = (plan: Plan): DoThis => ({ ...plan, where: WHERE_WORDS[plan.machine] })

/** What to do about one item, by its kind. */
export const doThisOf = (facts: DoThisFacts): DoThis => finish(planOf(facts))

/** How to lift what he set himself: a drain is set to run, a pause is woken by his word. `over` is `drainLapsed`'s answer for a switch. */
export function liftOf(
  setting: Pick<SetByYou, 'kind' | 'repo' | 'issue' | 'until'> & { id?: string },
  over: boolean,
): DoThis {
  return finish(liftPlan(setting, over))
}

function liftPlan(setting: Pick<SetByYou, 'kind' | 'repo' | 'issue' | 'until'> & { id?: string }, over: boolean): Plan {
  if (setting.kind === 'permission') {
    return {
      steps: ['Run the command on the mini to take the word back; what was done under it stays.'],
      machine: 'mini',
      command: `factory permission withdraw ${setting.id ?? ''}`.trim(),
      ends: null,
    }
  }
  if (setting.kind === 'switch') {
    return {
      steps: [
        over
          ? 'Its end has passed and it holds nothing; set it to run to clear the line.'
          : 'Run the command on the mini to set it to run.',
      ],
      machine: 'mini',
      command: setting.repo === null ? 'factory queue set run' : `factory queue set run --project ${setting.repo}`,
      ends: setting.until === null ? null : over ? null : `The drain ends by itself on ${utc(setting.until)}.`,
    }
  }
  if (setting.kind === 'setting') {
    return {
      steps: ['To end it sooner, change the line in ~/.config/factory/env on the mini and deploy the factory again.'],
      machine: 'mini',
      command: null,
      ends: setting.until === null ? null : `The setting ends by itself on ${utc(setting.until)}.`,
    }
  }
  return {
    steps: ['Run the command on the mini to wake it; put a word for its lead in place of "go on".'],
    machine: 'mini',
    command: setting.issue ? `factory issue note ${number(setting.issue)} ${quoted('go on')} --wake` : null,
    ends: setting.until === null ? null : `It wakes by itself on ${utc(setting.until)}.`,
  }
}
