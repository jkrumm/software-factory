const REDACTED = '[redacted]'

/**
 * Credential-looking strings out of text that goes to a model provider, and out of a command's output before it is stored:
 * private key blocks, `Bearer` tokens, `key=value` pairs whose key names a secret, well-known token prefixes,
 * `user:password@` in a URL and any long unbroken token but a factory id. A heuristic, not a guarantee.
 */
export function scrub(value: string): string {
  return (
    value
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED)
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${REDACTED}`)
      .replace(
        /\b([A-Za-z0-9_.-]*(?:token|secret|passw(?:or)?d|passwd|api[_-]?key|apikey|app(?:lication)?[_-]?key|access[_-]?key|auth|credential|private[_-]?key)[A-Za-z0-9_.-]*)(["']?\s*[:=]\s*["']?)[^\s"',}&]{4,}/gi,
        `$1$2${REDACTED}`,
      )
      .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{10,}/g, REDACTED)
      .replace(/\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-|AKIA|AIza)[A-Za-z0-9_-]{10,}/g, REDACTED)
      // a Backblaze B2 application key, printed bare beside its id by `b2 key create`
      .replace(/\bK00\d[A-Za-z0-9+/]{27}(?![A-Za-z0-9+/])/g, REDACTED)
      .replace(/(:\/\/)[^\s/@:]+:[^\s/@]+@/g, `$1${REDACTED}@`)
      .replace(
        /\b(?![a-z]+_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b)[A-Za-z0-9_-]{41,}\b/g,
        REDACTED,
      )
  )
}
