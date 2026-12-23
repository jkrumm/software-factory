/**
 * The merge window's line on the host, written by `factory merge-lock` and `factory land` and read by the server: one
 * directory per project beside the locks, one entry per call that waits for the window or holds it.
 */

/** Where the locks and their lines live under `HOME`, unless `FACTORY_DEPLOY_LOCK_DIR` names another directory. */
export const DEPLOY_LOCK_HOME_DIR = '.local/state/factory/deploy-locks'

/** A project's line is `<project>` plus this. */
export const MERGE_QUEUE_SUFFIX = '.merge.queue'
/** The window's holder: `<project>.merge.lock` in the same directory, a symlink to `<pid>@<start>`. */
export const MERGE_LOCK_SUFFIX = '.merge.lock'

/** An entry's name: its request time (ms, 15 digits), the caller's pid and a random suffix, so names sort in asking order. */
export const QUEUE_ENTRY = /^([0-9]{15})-([0-9]+)-[0-9a-f]+$/
