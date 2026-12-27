import { useNavigate } from '@tanstack/react-router'
import { ChainView, type ChainFace } from 'basalt-ui/cards'
import { LOZENGE_TONES } from '@/components/kit/lozenge'
import { seatCode } from '@/components/kit/seat-badge'
import { blockersOf, issueNumber, lozengeOf, stateWord } from '@/lib/chain'
import { type ChainGroup, type CollapsedView, groupTitle } from '@/lib/chain-collapse'
import { openPeek } from '@/lib/peek'
import { STATE_WORDS, type WorkState } from '@/lib/work'
import { STATE_TONE } from '@/lib/work-table'

type ChainNode = CollapsedView['nodes'][number]
/** Wide enough for a title of five or six words at the drawn size. */
const NODE = { width: 280, height: 64 }
/** A node of the graph: an Issue or a plan row, or the rows of one project folded into one. */
type Item = { id: string; node: ChainNode } | { id: string; group: ChainGroup }

/**
 * The title, an Issue's number, project and seat, and where it stands: an open Issue in the list's state word, a plan
 * row as Planned with no number.
 */
function faceOf(item: Item, states: ReadonlyMap<string, WorkState>): ChainFace {
  if ('group' in item) {
    const done = item.group.bucket === 'done'
    return {
      title: groupTitle(item.group),
      sub: item.group.repo || 'No project',
      status: { tone: 'neutral', label: done ? 'Closed' : 'Planned' },
      done,
    }
  }
  const { node } = item
  const number = issueNumber(node)
  const { state } = lozengeOf(node)
  const listed = states.get(node.id)
  // the number first: the line is cut at the node's width, and a long project name must not hide it
  const parts = [
    number ? `#${number}` : null,
    node.repo ?? 'No project',
    node.seat && !node.seat.planned ? seatCode(node.seat) : null,
  ]
  return {
    title: node.title,
    sub: parts.filter(Boolean).join(' · '),
    status: listed
      ? { tone: STATE_TONE[listed], label: STATE_WORDS[listed] }
      : { tone: LOZENGE_TONES[state], label: node.planned ? 'Planned' : stateWord(node) },
    done: node.state === 'closed',
  }
}

/**
 * The dependency graph: blockers on the left, an arrow into the node that waits (basalt-ui's `ChainView`). An Issue opens
 * in the peek, a plan row its project, a folded group opens in place.
 */
export default function ChainGraph({
  view,
  states,
  onOpen,
}: {
  view: CollapsedView
  /** the state of each open Issue, as the list says it */
  states: ReadonlyMap<string, WorkState>
  onOpen: (id: string) => void
}) {
  const navigate = useNavigate()
  const face = (item: Item) => faceOf(item, states)
  const items: Item[] = [
    ...view.nodes.map((node) => ({ id: node.id, node })),
    ...view.groups.map((group) => ({ id: group.id, group })),
  ]
  const done = new Set(items.filter((item) => face(item).done).map((item) => item.id))
  const blockers = blockersOf(view.edges, done)
  // the narrow list nests a node under the first one it waits on: that is the one that still blocks
  for (const waits of blockers.values()) waits.sort((a, b) => Number(done.has(a)) - Number(done.has(b)))
  const activate = (item: Item) => {
    if ('group' in item) {
      onOpen(item.group.id)
      return
    }
    const number = issueNumber(item.node)
    if (number) {
      openPeek({ kind: 'issue', id: number })
      return
    }
    if (item.node.repo) void navigate({ to: '/projects/$name', params: { name: item.node.repo } })
  }
  // ChainView cuts its names and its "Also waits on" line to one line and takes no prop to wrap them
  return (
    <div
      className="min-w-0"
      data-shot-cut="the chain's rows are one line each; a tap opens the Issue, which says it whole"
    >
      <ChainView
        label="Dependency chain"
        nodes={items}
        getId={(item) => item.id}
        waitsOn={(item) => blockers.get(item.id) ?? []}
        face={face}
        nodeSize={NODE}
        onActivate={activate}
      />
    </div>
  )
}
