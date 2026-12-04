import { Link } from '@tanstack/react-router'
import type { ProjectIndexRow } from '@software-factory/contract'
import { Facts } from 'basalt-ui/page'
import { Card, CardBand, Inset } from 'basalt-ui/ui/card'
import { prefetchProject } from '@/queries/projects'
import { HygieneCell, NowCell, PlanCell, ProductionCell, ShippedCell } from './cells'

/**
 * One project on a phone: the table's row as a card, with the same cells (the state bar, the shipped line and count,
 * the production lamp, the plan meter, the hygiene figure). The whole card opens the project's page.
 */
export function ProjectCard({
  project,
  scale,
  labels,
  now,
  showGroup,
}: {
  project: ProjectIndexRow
  scale: number
  labels: string[]
  now: number
  /** the group beside the name: in the flat list, where no group heading says it */
  showGroup: boolean
}) {
  return (
    <Card
      flush
      render={<article />}
      aria-label={project.name}
      className="relative"
      onPointerEnter={() => prefetchProject(project.name)}
    >
      <Link
        to="/projects/$name"
        params={{ name: project.name }}
        data-keynav=""
        className="focus-ring absolute inset-0 z-1"
        aria-label={project.name}
      />
      <CardBand title={project.name} headingLevel={2} subtitle={showGroup ? project.group : undefined} />
      <Inset>
        <Facts
          rows={[
            { label: 'Production', value: <ProductionCell row={project} now={now} /> },
            { label: 'Now', value: <NowCell row={project} scale={scale} /> },
            { label: 'Shipped 7 d', value: <ShippedCell row={project} labels={labels} /> },
            { label: 'Plan', value: <PlanCell row={project} /> },
            { label: 'Hygiene', value: <HygieneCell row={project} now={now} /> },
          ]}
        />
      </Inset>
    </Card>
  )
}
