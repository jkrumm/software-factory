import {
  ArrowCounterClockwiseIcon,
  ArrowLineUpIcon,
  ArrowRightIcon,
  ArrowSquareOutIcon,
  ArrowUpRightIcon,
  ChatCircleIcon,
  CheckIcon,
  EyeIcon,
  FolderIcon,
  GitBranchIcon,
  type Icon,
  LinkSimpleIcon,
  ListIcon,
  NotePencilIcon,
  PauseCircleIcon,
  PencilSimpleIcon,
  PlayIcon,
  PushPinIcon,
  PushPinSlashIcon,
  SidebarSimpleIcon,
  StackIcon,
  StopIcon,
  TerminalWindowIcon,
  UserIcon,
  XIcon,
  CopyIcon,
} from '@phosphor-icons/react'
import type { Action } from 'basalt-ui'
import type { Act, ActId } from '@/lib/acts'

const ICONS: Record<ActId, Icon> = {
  'build-next': ArrowLineUpIcon,
  drop: XIcon,
  write: PencilSimpleIcon,
  stop: StopIcon,
  'go-on': PlayIcon,
  'live-page': ArrowUpRightIcon,
  beside: SidebarSimpleIcon,
  differently: ArrowCounterClockwiseIcon,
  'order-again': ArrowCounterClockwiseIcon,
  pin: PushPinIcon,
  unpin: PushPinSlashIcon,
  rename: PencilSimpleIcon,
  'mark-new': EyeIcon,
  'mark-read': CheckIcon,
  'stop-answering': StopIcon,
  end: CheckIcon,
  move: FolderIcon,
  join: GitBranchIcon,
  notes: NotePencilIcon,
  'its-agent': UserIcon,
  'open-again': ArrowCounterClockwiseIcon,
  'put-away': CheckIcon,
  continue: PencilSimpleIcon,
  'new-chat': PencilSimpleIcon,
  'fresh-chat': PencilSimpleIcon,
  'what-waits': StackIcon,
  'stop-work': PauseCircleIcon,
  'work-again': PlayIcon,
  'its-plans': ListIcon,
  'copy-go-on': CopyIcon,
  'copy-stop': CopyIcon,
  ask: ChatCircleIcon,
  open: ArrowRightIcon,
  'copy-link': LinkSimpleIcon,
  'open-tab': ArrowSquareOutIcon,
  'copy-command': TerminalWindowIcon,
  'later-tomorrow': PauseCircleIcon,
  'later-monday': PauseCircleIcon,
  'later-macbook': PauseCircleIcon,
}

/**
 * The acts as basalt actions, one list for the menu, a panel's foot and Find. `chords`: only the menu prints the keys;
 * the palette would bind them for the whole page.
 */
export const actIcon = (id: ActId): Icon => ICONS[id]

export const asActions = (acts: readonly Act[], run: (act: Act) => void, chords = false): Action[] =>
  acts.map((act) => ({
    id: act.id,
    label: act.label,
    icon: ICONS[act.id],
    ...(chords && act.key !== undefined ? { chord: act.key } : {}),
    ...(act.grey === undefined ? {} : { enabled: () => act.grey as string }),
    toChat: act.does.kind === 'say' || act.does.kind === 'box',
    run: () => run(act),
  }))
