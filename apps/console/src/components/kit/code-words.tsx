/** A filed or shipped line, its words in backticks set as code. */
export const CodeWords = ({ line }: { line: string }) =>
  // the split keeps what stood between backticks at every odd place
  line.split(/`([^`]+)`/).map((part, index) =>
    index % 2 === 0 ? (
      part
    ) : (
      <code key={index} className="font-mono">
        {part}
      </code>
    ),
  )
