import { useState } from 'react'
import { readCameFrom } from '@/lib/recent'
import { useIssue } from './detail.ts'

/** The repo of the Issue or project he came to the chats from; null while unknown or when he came from neither. */
export function useCameFromRepo(): string | null {
  // read once: the page he is on must not change the answer under him
  const [from] = useState(readCameFrom)
  const issue = useIssue(from?.type === 'issue' ? from.id : '', from?.type === 'issue').data
  if (from?.type === 'project') return from.name
  if (from?.type !== 'issue') return null
  return issue?.repoName ?? null
}
