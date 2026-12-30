import { createFileRoute, redirect } from '@tanstack/react-router'
import { yoursControls } from '@/lib/filters'

/** The link the owner's pages carried (`<console>/checkpoints/<id>`), still in messages already sent: it lands on the matter. */
export const Route = createFileRoute('/checkpoints/$id')({
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/yours', ...yoursControls.field.item.link(params.id), replace: true })
  },
})
