import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type AgentOptions, startAgent } from '../../src/box/agent.ts'
import { type BoxClient, boxClient, type BoxOutput } from '../../src/box/client.ts'

/** A box without a container: a git worktree in a temp directory, the agent in this process, clients over its socket. */
export interface TestBox {
  root: string
  options: AgentOptions
  connect(): Promise<{ client: BoxClient; cut: () => void }>
  git(...args: string[]): string
  write(path: string, content: string): void
  agent: { close(): Promise<void> }
  end(): Promise<void>
}

const runGit = (root: string, args: readonly string[]): string => {
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, ...env } = process.env
  const done = Bun.spawnSync(['git', '-C', root, ...args], { env })
  if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr.toString()}`)
  return done.stdout.toString().trim()
}

export async function connectTo(path: string): Promise<{ client: BoxClient; cut: () => void }> {
  const socket = await new Promise<Socket>((resolve, reject) => {
    const made = connect(path, () => resolve(made))
    made.once('error', reject)
  })
  const client = boxClient({
    chunks: socket,
    write: (bytes) => void socket.write(bytes),
    close: () => socket.destroy(),
  })
  return { client, cut: () => socket.destroy() }
}

export async function testBox(
  files: Readonly<Record<string, string>>,
  options: Partial<AgentOptions> = {},
): Promise<TestBox> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'box-')))
  const root = join(dir, 'tree')
  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  mkdirSync(root)
  for (const [path, content] of Object.entries(files)) write(path, content)
  runGit(root, ['init', '-q'])
  runGit(root, ['add', '-A'])
  const all = { root, state: join(dir, 'state'), socket: join(dir, 's'), graceMs: 300, ...options }
  const agent = await startAgent(all)
  return {
    root,
    options: all,
    agent,
    write,
    git: (...args) => runGit(root, args),
    connect: () => connectTo(all.socket),
    end: async () => {
      await agent.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** Collects a run's output; `next` is the offset to attach at. */
export function collector() {
  const pieces: BoxOutput[] = []
  return {
    onOutput: (piece: BoxOutput): void => void pieces.push(piece),
    text: (stream?: BoxOutput['stream']): string =>
      Buffer.concat(pieces.filter((p) => stream === undefined || p.stream === stream).map((p) => p.bytes)).toString(),
    next: (): number => pieces.reduce((at, piece) => Math.max(at, piece.offset + piece.bytes.length), 0),
  }
}

export const sh = (script: string): string[] => ['sh', '-c', script]

export async function until(what: () => boolean): Promise<void> {
  while (!what()) await Bun.sleep(10)
}
