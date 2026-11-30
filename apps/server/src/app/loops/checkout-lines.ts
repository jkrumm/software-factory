import type { MainCheckoutLine } from '../../domains/leads/checkout.ts'

/**
 * The main-checkout findings of the last steward pass, held in memory for the health lines. `since` is when a repo's
 * finding with this fingerprint was first seen; a changed fingerprint starts over.
 */
export class MainCheckoutLines {
  private lines: MainCheckoutLine[] = []
  private readonly readClean = new Set<string>()

  /** Replaces the whole set. Called through the `findings` port of the steward pass, not on the class. */
  // fallow-ignore-next-line unused-class-member -- called through a port
  report(found: MainCheckoutLine[], clean: readonly string[] = []): void {
    for (const repo of clean) this.readClean.add(repo)
    for (const line of found) this.readClean.delete(line.repo)
    const before = new Map(this.lines.map((line) => [line.repo, line]))
    this.lines = found.map((line) => {
      const earlier = before.get(line.repo)
      return earlier && earlier.fingerprint === line.fingerprint ? { ...line, since: earlier.since } : line
    })
  }

  current(): MainCheckoutLine[] {
    return this.lines
  }

  /**
   * The repos whose newest read found nothing wrong. A pass reads only repos with a live lead, so a repo without a line is
   * otherwise unknown; kept across passes, since a repo's last lead may end right after the checkout was set right.
   */
  clean(): string[] {
    return [...this.readClean]
  }
}
