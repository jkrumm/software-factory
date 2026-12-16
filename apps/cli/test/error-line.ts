/**
 * The text of an error line, whole: exit.ts cuts a long message or hint in its head and keeps the whole text in details.
 */
export const wholeError = (text: string): { kind: string; message: string; hint: string } => {
  const { kind, message, hint, details } = JSON.parse(text).error as {
    kind: string
    message: string
    hint: string
    details?: { message?: string; hint?: string }
  }
  return { kind, message: details?.message ?? message, hint: details?.hint ?? hint }
}
