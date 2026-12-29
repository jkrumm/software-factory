/**
 * What a command's own words say about where it runs, for the step a shell line was wrapped into whole: the test-slot
 * hook gives `sh -c '<line>'`, and neither a variable set inside that line nor what it does to the repository reaches
 * `factory slot run` any other way.
 */

/** Settings that keep a call on the mini. */
const KEEPS_HOME = new Set(['FACTORY_SLOT_REMOTE=0', 'FACTORY_SLOT_HOST=mini'])

/** The git commands that change the repository. */
const GIT_WRITES = new Set(
  'add am apply checkout cherry-pick clean commit fetch merge mv pull push rebase reset restore revert rm stash submodule switch tag update-index update-ref worktree'.split(
    ' ',
  ),
)

/** git's own options that take the next word as their value. */
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'])

/**
 * The git command that changes the repository among these words, or null. Any word named git counts, not only one in
 * command position: any program may run the next word, and a line that only quotes a commit costs a run on the mini,
 * where a missed one loses work.
 */
function gitWrite(words: readonly string[]): string | null {
  for (const [at, word] of words.entries()) {
    if (word.slice(word.lastIndexOf('/') + 1) !== 'git') continue
    let next = at + 1
    while (words[next]?.startsWith('-')) next += GIT_VALUE_OPTIONS.has(words[next] ?? '') ? 2 : 1
    const verb = words[next]
    if (verb !== undefined && GIT_WRITES.has(verb)) return verb
  }
  return null
}

/**
 * Why the command's words keep it on the mini, or null. A step host has a repository of its own: a commit or a rebase
 * there never comes back, and only the files it changed would be copied over the worktree.
 */
export function keptByWords(command: readonly string[]): string | null {
  // one list for the words of the command and of the shell lines in them: quotes and shell punctuation taken off
  const words = command
    .join(' ')
    .replace(/['"\\]/g, '')
    .split(/[\s;&|(){}<>!`]+/)
  const set = words.find((word) => KEEPS_HOME.has(word))
  if (set !== undefined) return `the command sets ${set}`
  const verb = gitWrite(words)
  return verb === null ? null : `the command runs \`git ${verb}\`, and what git does on a step host does not come back`
}
