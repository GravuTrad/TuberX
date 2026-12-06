/** Background-only startup gate and serialized priority queue; interactive calls never enter it. */
export class StartupTasks {
  private release!: () => void
  readonly ready = new Promise<void>(resolve => { this.release = resolve })
  private opened = false
  private closed = false
  private controller = new AbortController()
  get signal(): AbortSignal { return this.controller.signal }
  private running = false
  private canStart: () => boolean = () => true
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private pending: { priority: number; task: () => Promise<unknown> | unknown; key?: string }[] = []
  private keys = new Set<string>()
  private timers = new Set<ReturnType<typeof setTimeout>>()
  constructor(private report: (error: unknown) => void = () => {}) {}
  setCanStart(canStart: () => boolean): void { this.canStart = canStart; this.pump() }
  setErrorReporter(report: (error: unknown) => void): void { this.report = report }
  get isClosed(): boolean { return this.closed }
  open(): void { if (!this.opened) { this.opened = true; this.release(); this.pump() } }
  schedule(task: () => Promise<unknown> | unknown, priority = 1, delay = 0, key?: string): void {
    if (this.closed || (key && this.keys.has(key))) return
    if (key) this.keys.add(key)
    if (delay > 0) {
      void this.ready.then(() => {
        if (this.closed) return
        const timer = setTimeout(() => {
          this.timers.delete(timer)
          if (key) this.keys.delete(key)
          this.schedule(task, priority, 0, key)
        }, delay)
        this.timers.add(timer)
      })
      return
    }
    this.pending.push({ priority, task, key })
    this.pump()
  }
  private pump(): void {
    if (!this.opened || this.closed || this.running || !this.pending.length) return
    if (!this.canStart()) {
      if (!this.retryTimer) this.retryTimer = setTimeout(() => { this.retryTimer = undefined; this.pump() }, 250)
      return
    }
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = undefined }
    this.pending.sort((a, b) => a.priority - b.priority)
    this.running = true
    let next: (typeof this.pending)[number] | undefined
    void Promise.resolve().then(() => {
      if (this.closed || !this.canStart()) return
      // A user operation may start, or a higher priority task arrive, before this microtask.
      this.pending.sort((a, b) => a.priority - b.priority)
      next = this.pending.shift()
      return next?.task()
    }).catch(e => {
      try { this.report(e) } catch { /* never poison scheduler */ }
    }).finally(() => {
      if (next?.key) this.keys.delete(next.key)
      this.running = false
      this.pump()
    })
  }
  close(): void {
    this.closed = true
    this.controller.abort()
    this.pending = []
    this.keys.clear()
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    this.release()
  }
}
export const startupTasks = new StartupTasks(error => console.error('startup task failed', error))
