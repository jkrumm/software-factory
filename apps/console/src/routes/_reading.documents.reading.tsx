import { createFileRoute } from '@tanstack/react-router'

/** Reading with nothing chosen: the layout draws the list and its first item. */
export const Route = createFileRoute('/_reading/documents/reading')({ component: () => null })
