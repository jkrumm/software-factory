/**
 * The documents (artifacts) a text names, by id. An address of a document ends in its id, so one pattern finds both.
 */
export const documentIdsIn = (text: string): string[] =>
  [...new Set(text.match(/\bartifact_[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/g) ?? [])].sort()
