const REDACTED = '[redacted]'

const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g
const SHORT_KEY = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{10,}/g
const ISSUED_KEY = /\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-|AKIA|AIza)[A-Za-z0-9_-]{10,}/g

/**
 * The part of `scrub` that leaves code readable: private key blocks and the tokens whose shape says who issued them.
 * For a lead's own diff, where a name like `token` is a variable and not a credential.
 */
export const scrubKeys = (value: string): string =>
  value.replace(PRIVATE_KEY, REDACTED).replace(SHORT_KEY, REDACTED).replace(ISSUED_KEY, REDACTED)

/**
 * Credential-looking strings out of text that goes to a model provider, and out of a command's output before it is stored:
 * private key blocks, `Bearer` tokens, `key=value` pairs and long flags whose name says secret, well-known token prefixes,
 * `user:password@` in a URL and any long unbroken token but a factory id. A heuristic, not a guarantee.
 */
export function scrub(value: string): string {
  return (
    value
      .replace(PRIVATE_KEY, REDACTED)
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${REDACTED}`)
      .replace(
        /\b([A-Za-z0-9_.-]*(?:token|secret|passw(?:or)?d|passwd|api[_-]?key|apikey|app(?:lication)?[_-]?key|access[_-]?key|auth|credential|private[_-]?key)[A-Za-z0-9_.-]*)(["']?\s*[:=]\s*["']?)[^\s"',}&]{4,}/gi,
        `$1$2${REDACTED}`,
      )
      // the same names as a long flag with its value after a space; the value of such a flag is never another flag
      .replace(
        /(--[A-Za-z0-9-]*(?:token|secret|password|api[_-]?key)[A-Za-z0-9_-]*)([ \t]+["']?)(?!-|[a-z]+_[0-9a-f]{8}-)[^\s"',}&]{8,}/gi,
        `$1$2${REDACTED}`,
      )
      .replace(SHORT_KEY, REDACTED)
      .replace(ISSUED_KEY, REDACTED)
      // a Backblaze B2 application key, printed bare beside its id by `b2 key create`
      .replace(/\bK00\d[A-Za-z0-9+/]{27}(?![A-Za-z0-9+/])/g, REDACTED)
      .replace(/(:\/\/)[^\s/@:]+:[^\s/@]+@/g, `$1${REDACTED}@`)
      .replace(
        /\b(?![a-z]+_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b)[A-Za-z0-9_-]{41,}\b/g,
        REDACTED,
      )
  )
}
