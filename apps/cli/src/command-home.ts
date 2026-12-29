/**
 * What a command's own words say about where it runs, for the step a shell line was wrapped into whole: the test-slot
 * hook gives `sh -c '<line>'`, and neither a variable set inside that line nor what it does to the repository reaches
 * `factory slot run` any other way.
 */

/** A variable set to the value that keeps a call on the mini, as a word of the command or inside a shell line. */
const KEEPS_HOME = /(?:^|[\s;&|({])(FACTORY_SLOT_REMOTE=(['"]?)0\2|FACTORY_SLOT_HOST=(['"]?)mini\3)(?=$|[\s;&|)}])/

const VALUE = String.raw`(?:'[^']*'|"[^"]*"|[^\s'";&|()])`
/** A git command that changes the repository, in command position of a shell line: variables and git's options may stand before. */
const GIT_WRITES = new RegExp(
  String.raw`(?:^|[;&|(){}\n\`]|\b(?:then|do|else|env|exec|time)\s)\s*(?:[A-Za-z_]\w*=${VALUE}*\s+)*git` +
    String.raw`(?:\s+-[Cc]\s+${VALUE}+|\s+--?[\w-]+(?:=${VALUE}*)?)*` +
    String.raw`\s+(add|am|apply|checkout|cherry-pick|clean|commit|fetch|merge|mv|pull|push|rebase|reset|restore|revert|rm|stash|switch|tag|update-ref|worktree)(?![\w-])`,
)

const SHELL = /(^|\/)(sh|bash|zsh|dash)$/

/** The shell lines a command carries, and the command itself as one where it is a git call. */
function linesOf(command: readonly string[]): string[] {
  const lines = command.flatMap((word, i) =>
    SHELL.test(word) && /^-[a-z]*c$/.test(command[i + 1] ?? '') ? [command[i + 2] ?? ''] : [],
  )
  const program = command.findIndex((word, i) => !(i === 0 && word === 'env') && !/^[A-Za-z_]\w*=/.test(word))
  if (command[program]?.split('/').pop() === 'git') lines.push(['git', ...command.slice(program + 1)].join(' '))
  return lines
}

/**
 * Why the command's words keep it on the mini, or null. A step host has a repository of its own: a commit or a rebase
 * there never comes back, and only the files it changed would be copied over the worktree.
 */
export function keptByWords(command: readonly string[]): string | null {
  for (const word of command) {
    const set = KEEPS_HOME.exec(word)?.[1]
    if (set !== undefined) return `the command sets ${set.replace(/['"]/g, '')}`
  }
  for (const line of linesOf(command)) {
    const verb = GIT_WRITES.exec(line)?.[1]
    if (verb !== undefined)
      return `the command runs \`git ${verb}\`, and what git does on a step host does not come back`
  }
  return null
}
