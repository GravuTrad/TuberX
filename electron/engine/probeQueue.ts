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

/** A batch must not report a generation superseded while a later tool was checked. */
export async function stableProbeBatch<K, V>(keys: readonly K[], identity: (key: K) => string, probe: (key: K) => Promise<V>, unstable: (key: K) => V): Promise<V[]> {
  const values = new Map<K, { identity: string; value: V }>()
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const key of keys) {
      const before = identity(key)
      if (values.get(key)?.identity === before) continue
      const value = await probe(key)
      if (identity(key) === before) values.set(key, { identity: before, value })
      else values.delete(key)
    }
    if (keys.every(key => values.get(key)?.identity === identity(key))) break
  }
  return keys.map(key => {
    const entry = values.get(key)
    return entry && entry.identity === identity(key) ? entry.value : unstable(key)
  })
}
