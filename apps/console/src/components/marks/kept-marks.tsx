import { Link } from '@tanstack/react-router'
import { LINK } from '@/components/project/parts'
import type { KeptLine } from '@/lib/marks'

/** The kept marks under the Needs-you list: one line and its link, never a card, a count of his or a button. */
export function KeptMarks({ line }: { line: KeptLine | null }) {
  if (!line) return null
  return (
    <p className="text-sm text-muted-foreground" data-testid="kept-marks">
      <Link to="/projects/$name/marks" params={{ name: line.repo }} className={LINK}>
        {line.text}
      </Link>
    </p>
  )
}
