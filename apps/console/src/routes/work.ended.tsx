import { createFileRoute } from '@tanstack/react-router'
import { EndedAgents } from '@/components/work/ended'

export const Route = createFileRoute('/work/ended')({
  component: EndedAgents,
})
