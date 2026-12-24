/**
 * The agent as one file, for a box that has bun and none of this repo. A macro (`with { type: 'macro' }`): the bundle is
 * made when the CLI is compiled, or when its source is loaded, so the compiled CLI carries it.
 */
export function agentBundle(): string {
  const built = Bun.spawnSync([process.execPath, 'build', '--target=bun', `${import.meta.dir}/agent.ts`])
  if (built.exitCode !== 0) throw new Error(`the box agent did not bundle: ${built.stderr.toString()}`)
  return built.stdout.toString()
}
