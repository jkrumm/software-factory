/**
 * Commands of the old CLI that have no counterpart: asked for, they answer with the way to get the same thing instead of
 * "unknown command". The key is the first words of the command; the longest key that matches wins.
 */
const SPAWN =
  'a lead starts when the factory admits its Issue (see factory capacity get, factory queue get); put work in with factory signal file or factory issue new'

const RETIRED: Readonly<Record<string, string>> = {
  'spawn list': SPAWN,
  'spawn create': SPAWN,
  'spawn get': SPAWN,
  'spawn cancel': SPAWN,
  'spawn requeue': SPAWN,
  fleet: 'factory read overview',
  status: 'factory read overview',
  'session list': 'factory read sessions',
  'session get': 'factory read sessions --issue <issue>',
  'read session': 'factory read sessions --issue <issue>',
  'read stale-waits':
    'factory read packet queue-manager (owner and members); a lead or a chat agent reads what blocks work with factory read chain',
  'read horizon': 'factory read pulse',
  'lead get': 'factory issue show <issue> --format json',
  'artifact collection-show': 'factory artifact collection-list',
  'schema project': 'factory project schema --format json',
  'session wait': 'a lead stops with factory issue defer|block|ask; background work is seen by the Stop hook',
  'issue phase': "the phase is derived from the Issue's state, see factory issue show <id>",
  'issue wait': 'factory issue defer',
  'issue drop': 'factory issue close --outcome dropped',
  'issue evidence': "evidence is the merged commits and the lead's review, ship with factory issue ship",
  'issue facts': 'factory read kpis',
  'issue stop': 'factory issue cancel',
  'issue resume': 'not rebuilt',
  'notify list': 'factory read needs',
  'notify test': 'not rebuilt',
  'quota get': 'factory capacity get',
  'quota refresh': 'factory capacity refresh',
  'read fix-commits': 'factory read fix-follow',
  'read loop-yield': 'factory read finders',
  'decision worth-asking':
    'nothing marks a Decision: factory read friction counts an answer that took the recommendation with no note',
  'door unrouted': 'factory door routes',
  'door route set': 'factory door route-set',
  'door route rm': 'factory door route-remove',
  'door route list': 'factory door routes',
  'accounts mode-clear': 'the Console clears an account mode override',
  'artifact annotation-delete': 'the Console deletes an annotation',
  'artifact annotation-edit': 'the Console edits an annotation',
  'artifact collection-unpin': 'the Console unpins a collection',
  'artifact restore': 'POST /v1/artifacts/<id>/restore with the owner token lists a retired Report again',
  'checkpoint pass': 'factory loop run checkpoints',
  'page list': 'factory read needs',
  planning: 'factory plan after|unafter|settle|replan|pass: the planning verbs moved under plan',
  'planning after': 'factory plan after',
  'planning unafter': 'factory plan unafter',
  'planning settle': 'factory plan settle',
  'planning replan': 'factory plan replan <project>',
  'planning pass': 'factory plan pass',
  'project plan': 'factory plan show <project>',
  'signal alert': 'the door takes alerts: POST /signals/alerts with the door token',
  'signal feedback': 'the door takes feedback: POST /signals/feedback with the door token',
}

/** What replaces a retired command, or nothing when the words are not one. */
export function retiredHint(words: readonly string[]): string | undefined {
  for (let length = Math.min(words.length, 3); length > 0; length--) {
    const hint = RETIRED[words.slice(0, length).join(' ')]
    if (hint) return hint
  }
  return undefined
}
