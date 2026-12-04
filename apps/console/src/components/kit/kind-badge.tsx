import { BugIcon, FileTextIcon, type Icon, SirenIcon, SparkleIcon, WrenchIcon } from '@phosphor-icons/react'
import type { IssueKind } from '@software-factory/contract'
import { Badge } from 'basalt-ui/ui/badge'
import { cn } from 'basalt-ui/core/cn'

export const KIND_ICON: Record<IssueKind, Icon> = {
  feature: SparkleIcon,
  bug: BugIcon,
  incident: SirenIcon,
  chore: WrenchIcon,
  docs: FileTextIcon,
}

export interface KindBadgeProps {
  kind: IssueKind
  className?: string
}

const kindName = (kind: IssueKind): string => `${kind.charAt(0).toUpperCase()}${kind.slice(1)}`

/** The Issue's kind as basalt's neutral chip with the kind's icon. */
export function KindBadge({ kind, className }: KindBadgeProps) {
  return (
    <Badge icon={KIND_ICON[kind]} className={className}>
      {kindName(kind)}
    </Badge>
  )
}

/** The Issue's kind as its icon alone: the name is its accessible name and its tooltip. */
export function KindIcon({ kind, className }: KindBadgeProps) {
  const Glyph = KIND_ICON[kind]
  const name = kindName(kind)
  return (
    <span
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a named icon glyph: no HTML element stands for it, and an <img> cannot hold the SVG icon
      role="img"
      aria-label={name}
      title={name}
      className={cn('inline-grid size-5 shrink-0 place-items-center text-foreground/80', className)}
    >
      <Glyph className="size-4" aria-hidden="true" />
    </span>
  )
}
