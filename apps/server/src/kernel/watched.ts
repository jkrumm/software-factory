/**
 * Whether an open Issue has shipped and is watched (or its watch was deferred on a dependency): its lead cannot ship again,
 * so changing one of its Decisions files a new Issue.
 */
export const watched = (
  state: string,
  wait: { reason?: string; watching?: boolean | undefined } | null | undefined,
): boolean => state === 'watching' || (wait?.reason === 'dependency' && wait.watching === true)
