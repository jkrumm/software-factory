import { CodeBlock } from 'basalt-ui/content'

/** The command to copy: basalt's code block, whose own button puts it on the clipboard. */
export function Command({ command }: { command: string }) {
  return <CodeBlock code={command} />
}
