/** Background-only startup gate and serialized priority queue; interactive calls never enter it. */
export class StartupTasks {
  private release!: () => void
  readonly ready = new Promise<void>(resolve => { this.release = resolve })
  private opened = false
  private closed = false
  private controller = new AbortController()
  get signal(): AbortSignal { return this.controller.signal }
  private running = false
  private interactive = 0
  private canStart: () => boolean = () => true
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private pending: { priority: number; queuedAt: number; task: () => Promise<unknown> | unknown; key?: string }[] = []
  private keys = new Set<string>()
  private timers = new Set<ReturnType<typeof setTimeout>>()
  constructor(private report: (error: unknown) => void = () => {}, private clock = () => performance.now()) {}
  private idle(): boolean { return this.interactive === 0 && this.canStart() }
  async runInteractive<T>(task: () => Promise<T>): Promise<T> {
    this.signal.throwIfAborted()
    this.interactive++
    try { return await task() }
    finally { this.interactive--; this.pump() }
  }
  /** Cooperatively yield at safe boundaries; never abort a filesystem commit to preempt it. */
  async checkpoint(): Promise<void> {
    while (!this.idle()) {
      this.signal.throwIfAborted()
      await new Promise<void>(resolve => setTimeout(resolve, 250))
    }
    this.signal.throwIfAborted()
  }
  private order(): void {
    const now = this.clock()
    const rank = (x: typeof this.pending[number]) => Math.max(0, x.priority - Math.floor((now - x.queuedAt) / 30000))
    this.pending.sort((a,b) => rank(a) - rank(b) || a.queuedAt - b.queuedAt)
  }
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
    this.pending.push({ priority, queuedAt: this.clock(), task, key })
    this.pump()
  }
  private pump(): void {
    if (!this.opened || this.closed || this.running || !this.pending.length) return
    if (!this.idle()) {
      if (!this.retryTimer) this.retryTimer = setTimeout(() => { this.retryTimer = undefined; this.pump() }, 250)
      return
    }
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = undefined }
    this.order()
    this.running = true
    let next: (typeof this.pending)[number] | undefined
    void Promise.resolve().then(() => {
      if (this.closed || !this.idle()) return
      // A user operation may start, or a higher priority task arrive, before this microtask.
      this.order()
      next = this.pending.shift()
      return next?.task()
    }).catch(e => {
      // A shutdown abort is an expected cancellation, but unrelated failures still deserve a log.
      if (this.closed && (e === this.signal.reason || (e instanceof Error && e.name === 'AbortError'))) return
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
