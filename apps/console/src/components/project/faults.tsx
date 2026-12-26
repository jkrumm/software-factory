import { FaultCards } from '@/components/overview/faults'
import { useProjectFaults } from '@/queries/now'

/** The Overview's cards of what hits this project, on its own page. */
export function ProjectFaults({ project }: { project: string }) {
  return <FaultCards reading={useProjectFaults(project)} className="pb-6" />
}
