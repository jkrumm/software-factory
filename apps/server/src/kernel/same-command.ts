/** A command with its whitespace collapsed and no trailing `;` or `&`: what a person would call the same command. */
export const normalizeCommand = (command: string): string =>
  command
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[\s;&]+$/, '')

/** Two different commands are never one Errand: his hands would run only the first. */
export const differentCommands = (a: string | null, b: string | null): boolean =>
  a !== null && b !== null && normalizeCommand(a) !== normalizeCommand(b)
