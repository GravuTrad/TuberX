/** Share real probes for the same file generation; never run two probes concurrently. */
export class ProbeQueue<K, V> {
  private tail: Promise<unknown> = Promise.resolve()
  private pending = new Map<K, Promise<V>>()

  run(key: K, task: () => Promise<V>): Promise<V> {
    const existing = this.pending.get(key)
    if (existing) return existing
    const promise = this.tail.then(task).finally(() => this.pending.delete(key))
    this.pending.set(key, promise)
    this.tail = promise.catch(() => {})
    return promise
  }
}
