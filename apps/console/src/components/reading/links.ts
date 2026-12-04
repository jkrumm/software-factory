import { linkOptions } from '@tanstack/react-router'
import { navTarget } from 'basalt-ui/router'
import type { Subject } from '@/lib/reading-list'

/** The address that shows a subject beside the list; the filters are retained by the Reading layout. */
export const subjectLink = (subject: Pick<Subject, 'kind' | 'id'>) =>
  subject.kind === 'artifact'
    ? navTarget(linkOptions({ to: '/artifacts/$id', params: { id: subject.id } }))
    : navTarget(linkOptions({ to: '/artifacts/collections/$id', params: { id: subject.id } }))
