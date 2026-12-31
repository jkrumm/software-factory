export const REDACTED = '[redacted]'

export const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g
export const SHORT_KEY = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{10,}/g
export const ISSUED_KEY = /\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-|AKIA|AIza)[A-Za-z0-9_-]{10,}/g

/**
 * The part of the server's `scrub` that leaves code readable: private key blocks and the tokens whose shape says who
 * issued them. For a lead's own diff, where a name like `token` is a variable and not a credential.
 */
export const scrubKeys = (value: string): string =>
  value.replace(PRIVATE_KEY, REDACTED).replace(SHORT_KEY, REDACTED).replace(ISSUED_KEY, REDACTED)
