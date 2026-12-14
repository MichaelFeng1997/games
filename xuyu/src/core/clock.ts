/** 故事里的钟。单位：纳秒。显示值会平滑地追上目标值。 */
export class ClockStore {
  base = 0
  target = 0
  shown = 0
  private from = 0
  private start = 0
  private dur = 0
  private raf = 0
  private subs = new Set<() => void>()

  subscribe = (f: () => void) => {
    this.subs.add(f)
    return () => {
      this.subs.delete(f)
    }
  }
  get = () => this.shown
  private emit() {
    this.subs.forEach((f) => f())
  }

  reset(base: number) {
    cancelAnimationFrame(this.raf)
    this.base = this.target = this.shown = base
    this.emit()
  }
  /** 花掉 ns 纳秒，用 ms 毫秒的真实时间把读数滚过去 */
  add(ns: number, ms = 500) {
    this.from = this.shown
    this.target += ns
    this.start = performance.now()
    this.dur = ms
    cancelAnimationFrame(this.raf)
    const tick = () => {
      const k = this.dur <= 0 ? 1 : Math.min(1, (performance.now() - this.start) / this.dur)
      this.shown = this.from + (this.target - this.from) * k
      this.emit()
      if (k < 1) this.raf = requestAnimationFrame(tick)
    }
    this.raf = requestAnimationFrame(tick)
  }
  get elapsed() {
    return this.target - this.base
  }
}
