import { ChartBarIcon, ChatsIcon, FileTextIcon, GaugeIcon, GraphIcon, PackageIcon } from '@phosphor-icons/react'
import { Link, linkOptions } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { buttonVariants } from 'basalt-ui/ui/button'
import { ALL_PRODUCTS_LINK } from '@/lib/path'

/** The places the phone's bar has no room for (`docs/design/clear.md`, "Phone and upright tablet"). */
const BAR_LESS_PLACES = [
  { label: 'Work', icon: GraphIcon, link: linkOptions({ to: '/work' }) },
  { label: 'Results', icon: ChartBarIcon, link: linkOptions({ to: '/results' }) },
  { label: 'Limits', icon: GaugeIcon, link: linkOptions({ to: '/limits' }) },
  { label: 'Documents', icon: FileTextIcon, link: linkOptions({ to: '/documents' }) },
  { label: 'Products', icon: PackageIcon, link: ALL_PRODUCTS_LINK },
  { label: 'All chats', icon: ChatsIcon, link: linkOptions({ to: '/chats', hash: 'all' }) },
] as const

/** `here`: the place it stands on, which it does not offer. */
export function PlaceGrid({ here }: { here?: (typeof BAR_LESS_PLACES)[number]['label'] }) {
  return (
    <nav aria-label="Places" className="grid grid-cols-3 gap-2">
      {BAR_LESS_PLACES.filter((place) => place.label !== here).map(({ label, icon: Icon, link }) => (
        <Link
          key={label}
          {...(link as { to: string })}
          className={cn(buttonVariants({ variant: 'secondary' }), 'h-11')}
        >
          <Icon aria-hidden />
          {label}
        </Link>
      ))}
    </nav>
  )
}
