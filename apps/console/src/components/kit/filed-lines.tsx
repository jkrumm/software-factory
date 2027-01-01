import { CodeWords } from './code-words'

/** The lines of Done when, one mark a line, on the change's page and its panel alike. */
export const FiledLines = ({ lines }: { lines: string[] }) => (
  <ul className="flex list-disc flex-col gap-2 pl-4 text-sm">
    {lines.map((line, index) => (
      <li key={index} className="wrap-anywhere">
        <CodeWords line={line} />
      </li>
    ))}
  </ul>
)
