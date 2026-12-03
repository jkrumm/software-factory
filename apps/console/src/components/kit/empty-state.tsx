import { TrayIcon } from '@phosphor-icons/react'
import { EmptyState as Shipped } from 'basalt-ui/page'
import type { ComponentProps } from 'react'

/** basalt's empty state with the Console's icon: the tray, unless the caller names another. */
export function EmptyState(props: ComponentProps<typeof Shipped>) {
  return <Shipped icon={TrayIcon} {...props} />
}
