import { createFileRoute, redirect } from '@tanstack/react-router'
import { needsFilters } from '@/lib/filters'

/** The link the owner's pages carried (`<console>/checkpoints/<id>`), still in messages already sent: it lands on the item. */
export const Route = createFileRoute('/checkpoints/$id')({
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/needs-you', ...needsFilters.field.item.link(params.id), replace: true })
  },
})
