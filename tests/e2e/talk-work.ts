import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { SQL } from 'bun'

/** What the hooks of a chat's agent would write into its live file, stamped at `at`. */
export async function hearChat(thread: number, at: number, ...events: Record<string, unknown>[]): Promise<void> {
  const dir = join(process.env.E2E_WORLD_BIN ?? '', 'home', '.local', 'share', 'factory', 'live')
  await mkdir(dir, { recursive: true })
  const stamp = { hook_event_name: 'FactoryAt', at: Math.floor(at / 1000) }
  const lines = events.flatMap((event) => [event, stamp])
  await appendFile(join(dir, `thread-${thread}.jsonl`), lines.map((line) => `${JSON.stringify(line)}\n`).join(''))
}

let message = 0
export const says = (text: string) => ({
  hook_event_name: 'MessageDisplay',
  message_id: `talk-${Date.now()}-${++message}`,
  delta: text,
  index: 0,
  final: true,
})

export const reads = (file: string) => {
  const input = { tool_use_id: `talk-call-${++message}`, tool_name: 'Read', tool_input: { file_path: file } }
  return [
    { hook_event_name: 'PreToolUse', ...input },
    { hook_event_name: 'PostToolUse', ...input },
  ]
}

export const helper = (id: string, title: string) => [
  {
    hook_event_name: 'PreToolUse',
    tool_use_id: `launch-${id}`,
    tool_name: 'Agent',
    tool_input: { description: title, subagent_type: 'general-purpose' },
  },
  { hook_event_name: 'SubagentStart', agent_id: id, agent_type: 'general-purpose' },
]

/** The agent has taken message `n` at `at` and is at work. */
export async function atWork(sql: SQL, thread: number, n: number, at: Date): Promise<void> {
  await sql`UPDATE factory.thread_messages SET taken_at = ${at} WHERE n = ${n}`
  await sql`
    INSERT INTO factory.thread_sessions (thread, key, started_at, last_hook, last_hook_at)
    VALUES (${thread}, ${`thread-${thread}`}, ${at}, 'turn_started', now())`
}
