/** The most paths one signal is read for: each is looked up in every project's checkout. */
const MAX_PATHS = 20

const WORD_BREAKS = /[\s,;()<>{}"'`=|*]+/
/** `:12`, `:12-19`, `:12:4` after a path, and the punctuation that ends a sentence. */
const TAIL = /(?::\d+(?:[-:]\d+)*)?[.:!?]*$/
/** A file path from a repo's root: a directory at least, and a last segment with an extension. */
const FILE_PATH = /^(?:[\w.@+$[\]-]+\/)+[\w.@+$[\]-]*\.[A-Za-z][A-Za-z0-9]{0,7}$/

/**
 * The repo-relative file paths a signal's words cite. Absolute and home paths, URLs, paths that climb out (`..`) and
 * installed dependencies name no project's own file, so none is read; neither is a bare file name or a directory.
 */
export function citedPaths(text: string): string[] {
  const found = new Set<string>()
  for (const word of text.split(WORD_BREAKS)) {
    const path = word.replace(TAIL, '').replace(/^\.\//, '')
    if (!FILE_PATH.test(path)) continue
    const segments = path.split('/')
    if (segments.includes('..') || segments.includes('node_modules')) continue
    found.add(path)
    if (found.size === MAX_PATHS) break
  }
  return [...found]
}
