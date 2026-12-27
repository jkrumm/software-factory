/** The executable of a deployed release, `releases/<sha>/bin/factory` (scripts/deploy.sh); the group is its commit. */
export const RELEASE_BIN = /\/releases\/([0-9a-f]{40})\/bin\/factory$/
