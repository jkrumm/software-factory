/**
 * The variables in front of every git a step host itself runs, and of the receiving end of a push to it: the host knows
 * where a project's repository is, so no file in the repository or the worktree is asked. Absolute, since `git -C` moves
 * before it reads them. `repo` and the worktree's words are relative to the remote user's home and safe in a shell line as
 * they stand (quoted, or a quoted variable). `name` is the worktree's record in the repository, its folder's name.
 */
export function stepGitEnv(repo: string, worktree?: { dir: string; name: string }): string {
  const common = `GIT_COMMON_DIR="$HOME"/${repo}`
  return worktree === undefined
    ? `${common} GIT_DIR="$HOME"/${repo}`
    : `${common} GIT_DIR="$HOME"/${repo}/worktrees/${worktree.name} GIT_WORK_TREE="$HOME"/${worktree.dir}`
}
