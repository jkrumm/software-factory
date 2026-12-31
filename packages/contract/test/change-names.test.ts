import { describe, expect, test } from 'bun:test'
import * as contract from '../src/index.ts'

// A shape that names a change with a title also gives its short name: `title` beside `short`, `fixTitle` beside
// `fixShort`. The server takes both from `namedChange` or `namedChanges` (apps/server/src/read/short-name.ts). A shape
// whose title names something else is listed here by its path.
const NOT_A_CHANGE: Record<string, readonly string[]> = {
  'a document, a collection, its page or a block of a view': [
    'ArtifactDetail.artifact.title',
    'ArtifactDetail.newer.title',
    'ArtifactPlansView.newer.title',
    'ArtifactSearch.results.title',
    'CollectionList.collections.title',
    'LeftDocument.title',
    'LibraryDocument.title',
    'LibraryModel.current.measurements.title',
    'LibraryModel.comments.title',
    'OpenForYouItem.title',
    'PlanDocument.title',
    'ProductBoard.products.documents.title',
    'ReadArtifactLine.title',
    'PageList.pages.title',
    'BarListBlock.title',
    'ChainViewBlock.title',
    'DataTableBlock.title',
    'DataTableBlock.columns.title',
    'HeatmapBlock.title',
    'LinesBlock.title',
    'ResolvedBlock|0.title',
    'ResolvedBlock|1.title',
    'ResolvedBlock|2.title',
    'ResolvedBlock|3.title',
    'ResolvedBlock|4.title',
    'ResolvedBlock|5.title',
    'ResolvedBlock|6.title',
    'ResolvedBlock|7.title',
    'ResolvedView.title',
    'ViewSpec.title',
    'RetroModel.taste.verdicts.title',
    'RetroModel.taste.annotations.title',
  ],
  'a chat': [
    'ArtifactDetail.chat.title',
    'OrderedBy.title',
    'ProductBoard.products.chatList.title',
    'ThreadFindView.results.title',
    'ThreadListItemView.title',
    'ThreadNamedView.title',
    'ThreadOwnerSaidView.title',
    'ThreadView.title',
    'ThreadView.messages.passed.title',
  ],
  'a signal or a finding, not yet a change': [
    'AlertRequest.title',
    'DoorRouteList.unrouted.lastTitle',
    'FeedbackRequest.title',
    'HygieneAnswer.findings.title',
    'HygieneFindingRow.title',
    'ReadIssueDetail.triage.title',
    'RetroLedgerEntry.title',
    'Signal.title',
    'SignalList.signals.title',
    'SignalRequest.title',
    'TelemetryFinding.title',
  ],
  'a packet or an answer of a model call': [
    'ErrandScreenRequest.case.open.title',
    'ErrandScreenRequest.issue.title',
    'PacketModel.sections.title',
    'ScreenRequest.signal.title',
    'ScreenRequest.openIssues.title',
    'StewardStall.title',
    'TelemetryReviewRequest.open.title',
    'ThroughputReviewAnswer.items.title',
    'ThroughputReviewAnswer.dropped.title',
    'ThroughputReviewRequest.improvements.title',
    'TriageAmendRequest.candidates.title',
    'TriageAmendRequest.settled.title',
    'TriageAmendRequest.signal.title',
    'TriageRequest|1.issue.title',
  ],
  'words a caller sends': [
    'EditCollectionBody.title',
    'NewArtifactBody.title',
    'NewCollectionBody.title',
    'NewIssueBody.title',
    'NewIssueBody.specTitle',
    'RefileBody.title',
    'SubmitBody.title',
    'ThreadNameBody.title',
    'ThreadOpenBody.title',
    'ThreadPutBody.title',
  ],
  'a plan, a product, a page head or a helper of a session': [
    'AboutEntry.title',
    'BottleneckModel.idle.title',
    'DecisionPlan.title',
    'PlanRoadmapEntry.title',
    'PlanRoadmapModel.folded.items.title',
    'PlanRoadmapServed|1.entries.title',
    'NowHead.title',
    'PlacesModel.head.title',
    'SessionStory.helpers.title',
  ],
  'the words as filed, beside a title that has its short name': [
    'ReadIssueCard.filedTitle',
    'ReadIssueDetail.filedTitle',
  ],
}

interface Def {
  type: string
  shape?: Record<string, unknown>
  getter?: () => unknown
  [key: string]: unknown
}

const defOf = (schema: unknown): Def | undefined => (schema as { _zod?: { def: Def } } | null)?._zod?.def

/** The paths of the object shapes in the contract that give a title with no short name beside it. */
function titlesWithoutShort(): string[] {
  const seen = new Set<unknown>()
  const found: string[] = []
  const walk = (schema: unknown, path: string): void => {
    const def = defOf(schema)
    if (!def || seen.has(schema)) return
    seen.add(schema)
    const shape = def.type === 'object' ? def.shape : undefined
    if (shape) {
      for (const [key, value] of Object.entries(shape)) {
        const prefix = /^(?:title|(\w+)Title)$/.exec(key)
        const short = prefix && (prefix[1] ? `${prefix[1]}Short` : 'short')
        if (short && !(short in shape)) found.push(`${path}.${key}`)
        walk(value, `${path}.${key}`)
      }
      return
    }
    if (def.getter) walk(def.getter(), path)
    for (const value of Object.values(def)) {
      if (Array.isArray(value)) for (const [i, one] of value.entries()) walk(one, `${path}|${i}`)
      else walk(value, path)
    }
  }
  for (const [name, value] of Object.entries(contract).toSorted(([a], [b]) => a.localeCompare(b, 'en')))
    walk(value, name)
  return found
}

describe('a change named by the contract', () => {
  const found = titlesWithoutShort()
  const listed = Object.values(NOT_A_CHANGE).flat()

  test('has a short name beside its title', () => {
    // a path here: give the shape `short` (from namedChange), or list it above if its title names no change
    expect(found.filter((path) => !listed.includes(path))).toEqual([])
  })

  test('the list names no shape that is gone', () => {
    expect(listed.filter((path) => !found.includes(path))).toEqual([])
  })
})
