/**
 * The repo an origin URL names, where the origin says it better than the directory does: a lead on another machine works
 * in a clone named for its attempt (`work/<issue>-<attempt>`) whose origin is the host's `hub/<name>.git`. Null for any
 * other origin: that checkout is named by its directory.
 */
export function repoNameOfHubOrigin(origin: string): string | null {
  return /(?:^|\/)hub\/([^/]+)\.git$/.exec(origin)?.[1] ?? null
}
