import { useLocation, useNavigate } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { DocumentTabs } from 'basalt-ui/ui/document-tabs'
import { useEffect } from 'react'
import {
  forgetPlaces,
  keptOnly,
  movedTab,
  neighbourOf,
  openDocuments,
  pinnedTab,
  withoutTab,
  withTab,
} from '@/lib/tabs'
import { useArtifact } from '@/queries/detail'

/** Makes the shown document a tab, once its title is read: one the factory cannot load gets none. */
function useTabFor(id: string) {
  const { data } = useArtifact(id, undefined, id !== '')
  const title = data?.artifact.id === id ? data.artifact.title : undefined
  useEffect(() => {
    if (title !== undefined) openDocuments.set(withTab(openDocuments.get(), id, title))
  }, [id, title])
}

/** The open documents above the reader, from two on: with one there is nothing to switch to. `id` is empty on a collection, which has no strip. */
export function OpenDocumentTabs({ id }: { id: string }) {
  const navigate = useNavigate()
  // from the Library a switch takes no history step, so the page's Back still lands on the row
  const fromLibrary = useLocation({ select: (location) => location.state.fromLibrary === true })
  const [tabs] = useControl(openDocuments)
  useTabFor(id)
  if (id === '' || tabs.length < 2) return null
  const show = (next: string, replace = false) =>
    void navigate({ to: '/artifacts/$id', params: { id: next }, replace: replace || fromLibrary, state: true })
  return (
    <DocumentTabs
      className="shrink-0"
      label="Open artifacts"
      tabs={tabs.map((tab) => ({ id: tab.id, label: tab.title, pinned: tab.pinned }))}
      activeId={id}
      onSelect={(next) => {
        if (next !== id) show(next)
      }}
      onClose={(closed) => {
        const next = neighbourOf(tabs, closed)
        openDocuments.set(withoutTab(tabs, closed))
        forgetPlaces(closed)
        if (closed === id && next) show(next, true)
      }}
      onMove={({ from, to }) => openDocuments.set(movedTab(tabs, from, to))}
      onPin={(tab, pinned) => openDocuments.set(pinnedTab(tabs, tab, pinned))}
      onCloseOthers={(kept) => {
        const next = keptOnly(tabs, kept)
        for (const tab of tabs) if (!next.includes(tab)) forgetPlaces(tab.id)
        openDocuments.set(next)
        if (!next.some((tab) => tab.id === id)) show(kept, true)
      }}
    />
  )
}
