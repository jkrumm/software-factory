/**
 * A command line as its simple commands and their words, for the rules that read what a command does. Not a shell: what
 * it cannot read plainly (a substitution, a subshell, a redirection to or from a file) makes the whole line null.
 */
export function readShellLine(line: string): string[][] | null {
  const commands: string[][] = []
  let words: string[] = []
  let word: string | null = null
  const endWord = (): void => {
    if (word !== null) words.push(word)
    word = null
  }
  const endCommand = (): void => {
    endWord()
    if (words.length > 0) commands.push(words)
    words = []
  }
  // `2>&1` and a redirection into /dev/null change nothing that is done
  const text = line.replace(/(?<=^|\s)(?:[12&]?>\s*\/dev\/null|2>&1)(?=$|[\s;&|])/g, ' ')
  for (let at = 0; at < text.length; at++) {
    const char = text.charAt(at)
    if (char === "'" || char === '"') {
      const end = text.indexOf(char, at + 1)
      if (end < 0) return null
      const quoted = text.slice(at + 1, end)
      if (char === '"' && /`|\$\(/.test(quoted)) return null
      word = (word ?? '') + quoted
      at = end
    } else if (char === '\\') {
      word = (word ?? '') + text.charAt(++at)
    } else if (char === ' ' || char === '\t') {
      endWord()
    } else if (char === ';' || char === '|' || char === '&' || char === '\n') {
      endCommand()
    } else if ('<>()`'.includes(char) || (char === '$' && text.charAt(at + 1) === '(')) {
      return null
    } else {
      word = (word ?? '') + char
    }
  }
  endCommand()
  return commands
}
