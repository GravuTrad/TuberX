/** Resume persisted metadata one at a time, only after an explicit readiness signal.
 * A user retry or removal consumes its pending entry before this drain reaches it.
 */
export class DeferredMetadata {
  private pending = new Set<string>()
  private started = false
  private closed = false
  constructor(private report: (id: string, error: unknown) => void = () => {}) {}
  add(id: string): void { if (!this.closed) this.pending.add(id) }
  delete(id: string): boolean { return this.pending.delete(id) }
  close(): void { this.closed = true; this.pending.clear() }
  async resume(fetch: (id: string) => Promise<void>): Promise<void> {
    if (this.closed || this.started) return
    this.started = true
    while (!this.closed && this.pending.size) {
      // Yield before every automatic request, including the first one.
      await new Promise<void>(resolve => setImmediate(resolve))
      if (this.closed) return
      const id = this.pending.values().next().value
      if (id === undefined) return
      this.pending.delete(id)
      try { await fetch(id) }
      catch (error) { try { this.report(id, error) } catch { /* continue with the other rows */ } }
    }
  }
}
