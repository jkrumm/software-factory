import { BugIcon, FileTextIcon, type Icon, SirenIcon, SparkleIcon, WrenchIcon } from '@phosphor-icons/react'
import type { IssueKind } from '@software-factory/contract'
import { Badge } from 'basalt-ui/ui/badge'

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
