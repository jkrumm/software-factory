/**
 * The directories a lead repo may live in: `FACTORY_REPO_ROOTS` (colon-separated), else `$HOME/SourceRoot`. The one copy of the
 * default and the split; the server refuses a relative root (`adapters/leads/settings.ts`), the CLI's plan check skips one.
 */
export function repoRootsOf(env: { FACTORY_REPO_ROOTS?: string | undefined; HOME?: string | undefined }): string[] {
  if (env.FACTORY_REPO_ROOTS !== undefined) return env.FACTORY_REPO_ROOTS.split(':')
  return env.HOME ? [`${env.HOME}/SourceRoot`] : []
}
