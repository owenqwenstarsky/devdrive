// Filesystem watchers for mounted folders. Events are coalesced into a bounded set of dirty
// directories per mount. A burst beyond the limit, or an event without a path, requests a full
// reconciliation instead. Watcher failures (for example inotify limits) fall back to polling.
import { fs, type Watcher } from './fs'
import { RESERVED } from './paths'

export type Flush = (mount: string, dirs: string[] | null) => void
type Active = {
  base: string
  w: Watcher
  dirty: Set<string>
  overflow: boolean
  timer?: ReturnType<typeof setTimeout>
}
export class Watchers {
  private active = new Map<string, Active>()
  /** Mounts whose watcher failed and now depend on periodic reconciliation. */
  readonly failed = new Set<string>()
  constructor(
    private flush: Flush,
    private delay = 1500,
    private limit = 500,
  ) {}
  /** Starts, restarts or stops watchers so exactly the given mounts are watched. */
  sync(targets: { id: string; base: string }[]) {
    const wanted = new Map(targets.map((t) => [t.id, t.base]))
    for (const [id, a] of this.active) if (wanted.get(id) !== a.base) this.stop(id)
    for (const [id, base] of wanted) {
      if (this.active.has(id) || this.failed.has(id)) continue
      try {
        const a: Active = { base, dirty: new Set(), overflow: false, w: { close() {} } }
        a.w = fs().watch(
          base,
          (rel) => this.change(id, rel),
          () => {
            this.stop(id)
            this.failed.add(id)
          },
        )
        this.active.set(id, a)
      } catch {
        this.failed.add(id)
      }
    }
    for (const id of this.failed) if (!wanted.has(id)) this.failed.delete(id)
  }
  /** Lets a failed watcher be retried, for example after an administrator rescan. */
  retry(id: string) {
    this.failed.delete(id)
  }
  watching(id: string) {
    return this.active.has(id)
  }
  private change(id: string, rel: string | null) {
    const a = this.active.get(id)
    if (!a) return
    if (rel === null) a.overflow = true
    else {
      const parts = rel.split(/[\\/]/).filter((p) => p && p !== '.')
      if (parts[0] === RESERVED) return
      a.dirty.add(parts.slice(0, -1).join('/'))
      if (parts.length) a.dirty.add(parts.join('/'))
      if (a.dirty.size > this.limit) a.overflow = true
    }
    a.timer ??= setTimeout(() => {
      a.timer = undefined
      const dirs = a.overflow ? null : [...a.dirty]
      a.dirty.clear()
      a.overflow = false
      this.flush(id, dirs)
    }, this.delay)
  }
  private stop(id: string) {
    const a = this.active.get(id)
    if (!a) return
    clearTimeout(a.timer)
    a.w.close()
    this.active.delete(id)
  }
  close() {
    for (const id of [...this.active.keys()]) this.stop(id)
  }
}
