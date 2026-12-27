import { useState } from 'react'
import { readCameFrom } from '@/lib/recent'
import { useIssueCards } from './palette.ts'

/** The repo of the Issue or project he came to the chats from; null while unknown or when he came from neither. */
export function useCameFromRepo(): string | null {
  // read once: the page he is on must not change the answer under him
  const [from] = useState(readCameFrom)
  const cards = useIssueCards(from?.type === 'issue')
  if (from?.type === 'project') return from.name
  if (from?.type !== 'issue') return null
  return cards.data?.issues.find((card) => String(card.id) === from.id)?.repo ?? null
}
