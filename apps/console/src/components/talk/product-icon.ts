import {
  BookOpenIcon,
  BracketsCurlyIcon,
  CardsIcon,
  DeviceMobileIcon,
  FlowArrowIcon,
  PackageIcon,
  SquaresFourIcon,
  TerminalWindowIcon,
  type Icon,
} from '@phosphor-icons/react'
import { createElement } from 'react'

/** The icon of a product, by its slug; one not named here has the box. */
const ICONS: Record<string, Icon> = {
  factory: FlowArrowIcon,
  'agent-stack': TerminalWindowIcon,
  'agent-workflows': BracketsCurlyIcon,
  basalt: SquaresFourIcon,
  brain: BookOpenIcon,
  iris: DeviceMobileIcon,
  'planning-poker': CardsIcon,
}

export const productIcon = (slug: string): Icon => ICONS[slug] ?? PackageIcon

/** The icon of a product by its slug. */
export const ProductIcon = ({ slug, className }: { slug: string; className?: string }) =>
  createElement(productIcon(slug), { 'aria-hidden': true, ...(className && { className }) })
