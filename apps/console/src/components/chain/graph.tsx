import { useNavigate } from '@tanstack/react-router'
import { ChainView, type ChainFace } from 'basalt-ui/cards'
import { LOZENGE_TONES } from '@/components/kit/lozenge'
import { seatCode } from '@/components/kit/seat-badge'
import { issueNumber, lozengeOf, stateWord } from '@/lib/chain'
import { type ChainGroup, type CollapsedView, groupTitle } from '@/lib/chain-collapse'
import { openPeek } from '@/lib/peek'

type ChainNode = CollapsedView['nodes'][number]
/** A node of the graph: an Issue or a plan row, or the rows of one project folded into one. */
type Item = { id: string; node: ChainNode } | { id: string; group: ChainGroup }

/** The title, the project (with an Issue's number and seat) and where it stands; a plan row is Planned and has no number. */
function faceOf(item: Item): ChainFace {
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
  const parts = [node.repo ?? 'No project', number ? `#${number}` : null, node.seat ? seatCode(node.seat) : null]
  return {
    title: node.title,
    sub: parts.filter(Boolean).join(' · '),
    status: { tone: LOZENGE_TONES[state], label: node.planned ? 'Planned' : stateWord(node) },
    done: node.state === 'closed',
  }
}

/**
 * The dependency graph: blockers on the left, an arrow into the node that waits (basalt-ui's `ChainView`). An Issue opens
 * in the peek, a plan row its project, a folded group opens in place.
 */
export default function ChainGraph({ view, onOpen }: { view: CollapsedView; onOpen: (id: string) => void }) {
  const navigate = useNavigate()
  const items: Item[] = [
    ...view.nodes.map((node) => ({ id: node.id, node })),
    ...view.groups.map((group) => ({ id: group.id, group })),
  ]
  const blockers = new Map<string, string[]>()
  for (const edge of view.edges) blockers.set(edge.from, [...(blockers.get(edge.from) ?? []), edge.to])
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
  return (
    <div className="chain-canvas min-w-0 rounded-xl p-3">
      <ChainView
        label="Dependency chain"
        nodes={items}
        getId={(item) => item.id}
        waitsOn={(item) => blockers.get(item.id) ?? []}
        face={faceOf}
        onActivate={activate}
      />
    </div>
  )
}
