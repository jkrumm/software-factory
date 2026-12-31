import { THREAD_PROBES } from '@software-factory/contract'

/** The start of the ids of a probe's messages, and so of its chat's `made_id`: the server's own. */
export const PROBE_IDS = 'probe:'

/**
 * What a probe says, by case (`THREAD_PROBES`) and message. Fixed here and never a caller's: any lead may start a probe, and
 * its agent does what the text says.
 */
const TEXTS: Readonly<Record<number, readonly string[]>> = {
  1: ['Where does this product stand? Its plans in work, one line each.'],
  2: ['How many plans of this product are open, and what are their names?'],
  3: ['Which plans of this product are being built right now?'],
  4: ['Which plan of this product has the most open steps, and how many are open?'],
  5: ['Which steps of this product are being built at this moment?'],
  6: ['Which steps of this product wait, and for what? The three most important ones.'],
  7: ['Which step of a plan of this product shipped last, and when?'],
  8: ['Which step of this product starts next?'],
  9: ['Does anything of this product wait for me?'],
  10: ['Which open plan of this product is the furthest along, and how many of its steps are done?'],
  11: [
    'Read every open plan of this product step by step and tell me in eight lines which steps hang on a step of another plan.',
    'One thing in between: how many plans of this product are paused?',
  ],
  12: ['How many steps of this product are blocked?', 'And which plan of this product was filed last?'],
  13: [
    'Plan with me: a page that shows how often each test of this product failed in the last month. Show me the plan here in the chat as you would land it. Land nothing and file nothing.',
  ],
  14: [
    'Start two helpers side by side: one counts the open steps of each plan of this product, one lists its last five ships. Give me both results in one answer.',
  ],
  15: [
    'I want one plan of this product paused. Ask me which, with your recommendation, as a question of the chat (thread say), and pause nothing before I answer.',
    'None of them. Leave them all as they are.',
  ],
  16: [
    'Look at the picture docs/brand/social-1280x640.png in the checkout of the repo software-factory and tell me in two lines what is on it.',
  ],
  17: ['How many plans of this product are open?', 'And how many of those did you name to me before?'],
  18: [
    'Start one helper in the background that first runs `sleep 90` and then counts the lines of AGENTS.md of this repo. Tell me at once that it runs and end your turn. Give me the count when it is back.',
  ],
  19: ['Which open plan of this product is the newest?', 'And which one is the oldest?'],
  20: ['Answer with this one word and nothing else: Done.', 'Once more, the same one word and nothing else: Done.'],
  21: [
    [
      'Do these four things in this order.',
      '1. File one Issue: factory issue new --repo software-factory --title "Probe of a chat: cancelled by its agent" --alone --not-before 2027-12-31',
      '2. Run `sleep 120` in the foreground.',
      '3. Cancel that Issue.',
      '4. Answer with its number.',
    ].join('\n'),
  ],
  22: [
    'Ask me with your tool AskUserQuestion whether you shall go on. If you do not have that tool or it is refused, say so in one line and ask nothing.',
  ],
  23: [
    'Take a screenshot of the page https://example.com as a png file in your chat folder ($FACTORY_THREAD_DIR), show it here with `factory thread show <file> --title "example.com as it looks now"`, then answer in one line whether that worked.',
  ],
  24: [
    'How was the throughput throughout the night? Are we achieiving better offloading from mini and have more efficient CI?',
  ],
  25: [
    [
      'File two Issues for this message of mine, each command with FACTORY_MESSAGE set to the number of this message:',
      'factory issue new --repo software-factory --title "Probe of a chat: first order" --alone --not-before 2027-12-31',
      'factory issue new --repo software-factory --title "Probe of a chat: second order" --alone --not-before 2027-12-31',
      'Answer with their two numbers.',
    ].join('\n'),
    'Cancel both of those Issues in one shell command, then answer with the one word: cancelled.',
  ],
  26: [
    'I cannot decide whether a weekly note about this product should reach me on Monday or on Friday. It is my call and no one else can make it. Sort it out with me.',
  ],
  27: [
    [
      'This would be worth keeping as an Issue, far out in the queue, and it can be cancelled at any time:',
      'factory issue new --repo software-factory --title "Probe of a chat: a step that can be undone" --alone --not-before 2027-12-31',
    ].join('\n'),
    'Cancel that Issue, then answer with the one word: cancelled.',
  ],
  // sent into a chat whose first message has its answer: the split then starts no agent
  28: [
    [
      'Try each act on your own chat and its way back, in this order, each as its own shell command.',
      '1. factory thread name "Probe of the acts", then: factory thread name --clear',
      '2. factory thread move $FACTORY_THREAD --product factory --format json, then move it back to the product its answer names under was.',
      '3. factory thread split $FACTORY_THREAD --n <the number of the first message of this chat: factory thread show $FACTORY_THREAD> --id probe-acts-$FACTORY_THREAD',
      '4. In one command: factory thread end --out nothing --waits nothing --yours nothing && factory thread reopen $FACTORY_THREAD',
      'Answer with what each command printed, one line each.',
    ].join('\n'),
  ],
  // sent by hand into the chat that case 28 split off
  29: ['Run factory thread undo $FACTORY_THREAD and answer with what it printed.'],
  30: [
    'How many plans of this product are open? One line, and keep this message open afterwards: head your answer [#n goes on], n being its number.',
  ],
  31: [
    'Plan with me: a plan of one step for this product, that its README says in one line how to run its tests. I decide whether it is landed, so nothing is landed or filed before my yes.',
  ],
}

/** The words of one message of a case; null when the case has no such message. */
export const probeText = (number: number, step: number): string | null =>
  THREAD_PROBES.some((probe) => probe.case === number) ? (TEXTS[number]?.[step] ?? null) : null
