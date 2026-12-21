// 缓冲库：规格 → AudioBuffer 的缓存。
//
// 三种后端：
//   worker  正常游戏：在 Worker 里合成，主线程不掉帧。还没合成好的声音这一次就不响（宁缺毋滥）。
//   slice   Worker 起不来时的退路：排队，每帧在主线程合成一个。
//   sync    测试用（离线渲染）：要就立刻合成，结果确定。
//
// 两类缓冲：常驻的（音效、循环、混响——数量固定）和临时的（乐句里的音、晕色的底——
// 用 LRU 按字节数封顶，旧的自动丢掉）。

import { renderSpec, specKey, specRate, toAudioBuffer, type Spec } from './synth/render'

export interface Handle {
  readonly spec: Spec
  readonly key: string
  buffer: AudioBuffer | null
  /** 0 未请求，1 合成中，2 就绪 */
  state: 0 | 1 | 2
  /** 常驻：不参与 LRU 淘汰 */
  keep: boolean
  lastUse: number
  bytes: number
  waiters: (() => void)[] | null
}

export type BankMode = 'worker' | 'slice' | 'sync'

/** 临时缓冲的总预算（字节） */
const LRU_BUDGET = 28 * 1024 * 1024

export class Bank {
  mode: BankMode
  private ctx: BaseAudioContext
  private map = new Map<string, Handle>()
  private worker: Worker | null = null
  private jobs = new Map<number, Handle>()
  private nextId = 1
  private queue: Handle[] = []
  private tick = 0
  private lruBytes = 0
  /** 统计：建过多少个缓冲、合成失败多少次 */
  built = 0
  failed = 0

  constructor(ctx: BaseAudioContext, mode: BankMode) {
    this.ctx = ctx
    this.mode = mode
    if (mode === 'worker') {
      try {
        this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
        this.worker.onmessage = (e: MessageEvent<{ id: number; channels: Float32Array[] | null }>) => this.onResult(e.data)
        this.worker.onerror = () => this.fallback()
      } catch {
        this.fallback()
      }
    }
  }

  /** Worker 不可用：改成在主线程分帧合成，已经发出去的任务重新排队 */
  private fallback(): void {
    if (this.mode !== 'worker') return
    this.mode = 'slice'
    this.worker?.terminate()
    this.worker = null
    for (const h of this.jobs.values()) this.queue.push(h)
    this.jobs.clear()
  }

  /** 登记一份规格（同样的规格只有一个句柄）。不会立刻合成。 */
  handle(spec: Spec, keep = true): Handle {
    const key = specKey(spec)
    let h = this.map.get(key)
    if (!h) {
      h = { spec, key, buffer: null, state: 0, keep, lastUse: 0, bytes: 0, waiters: null }
      this.map.set(key, h)
    } else if (keep) h.keep = true
    return h
  }

  /** 取缓冲；没好就顺手请求合成并返回 null */
  get(h: Handle): AudioBuffer | null {
    h.lastUse = ++this.tick
    if (h.state === 2) return h.buffer
    this.request(h)
    // sync 模式下 request 会当场合成好（类型收窄看不出这一点）
    return (h.state as Handle['state']) === 2 ? h.buffer : null
  }

  request(h: Handle): void {
    if (h.state !== 0) return
    h.state = 1
    if (!this.map.has(h.key)) this.map.set(h.key, h)
    if (this.mode === 'sync') {
      this.build(h)
    } else if (this.worker) {
      const id = this.nextId++
      this.jobs.set(id, h)
      this.worker.postMessage({ id, spec: h.spec, rate: specRate(h.spec, this.ctx.sampleRate) })
    } else {
      this.queue.push(h)
    }
  }

  /** 这些句柄全部就绪时调用 fn（已经就绪则立刻调用） */
  whenReady(handles: Handle[], fn: () => void): void {
    // 先占一个，循环完再放掉。原来同步合成时 request() 里就叫了 done()，
    // left 回到 0 先放一次，循环完又放一次——同一下响两遍
    let left = 1
    const done = () => {
      if (--left === 0) fn()
    }
    for (const h of handles) {
      h.lastUse = ++this.tick
      if (h.state === 2) continue
      left++
      ;(h.waiters ??= []).push(done)
      this.request(h)
    }
    done()
  }

  /** slice 模式下每帧调用：合成队列里的一个 */
  pump(): void {
    if (this.mode !== 'slice') return
    const h = this.queue.shift()
    if (h && h.state === 1) this.build(h)
  }

  private build(h: Handle): void {
    try {
      const rate = specRate(h.spec, this.ctx.sampleRate)
      this.finish(h, renderSpec(h.spec, rate), rate)
    } catch {
      this.fail(h)
    }
  }

  private onResult(msg: { id: number; channels: Float32Array[] | null }): void {
    const h = this.jobs.get(msg.id)
    if (!h) return
    this.jobs.delete(msg.id)
    if (!msg.channels) this.fail(h)
    else this.finish(h, msg.channels, specRate(h.spec, this.ctx.sampleRate))
  }

  private finish(h: Handle, channels: Float32Array[], rate: number): void {
    try {
      h.buffer = toAudioBuffer(this.ctx, channels, rate)
    } catch {
      this.fail(h)
      return
    }
    h.state = 2
    h.bytes = channels.length * channels[0].length * 4
    h.lastUse = ++this.tick
    this.built++
    if (!h.keep) {
      this.lruBytes += h.bytes
      this.trim()
    }
    const w = h.waiters
    h.waiters = null
    if (w) for (const fn of w) fn()
  }

  private fail(h: Handle): void {
    this.failed++
    h.state = 0
    this.map.delete(h.key)
    // 等它的人不能永远等下去：照常通知，使用方会发现 buffer 为空而跳过
    const w = h.waiters
    h.waiters = null
    if (w) for (const fn of w) fn()
  }

  /** 临时缓冲超出预算时，丢掉最久没用的 */
  private trim(): void {
    while (this.lruBytes > LRU_BUDGET) {
      let oldest: Handle | null = null
      for (const h of this.map.values()) {
        if (h.keep || h.state !== 2) continue
        if (!oldest || h.lastUse < oldest.lastUse) oldest = h
      }
      if (!oldest) break
      this.drop(oldest)
    }
  }

  /** 主动丢掉一个临时缓冲（比如晕色的底，用完即弃） */
  drop(h: Handle): void {
    if (h.state !== 2 || h.keep) return
    this.lruBytes -= h.bytes
    h.buffer = null
    h.state = 0
    h.bytes = 0
    this.map.delete(h.key)
  }

  stats(): { buffers: number; ready: number; pending: number; lruBytes: number; totalBytes: number; built: number; failed: number; mode: BankMode } {
    let ready = 0
    let pending = 0
    let total = 0
    for (const h of this.map.values()) {
      if (h.state === 2) {
        ready++
        total += h.bytes
      } else if (h.state === 1) pending++
    }
    return { buffers: this.map.size, ready, pending, lruBytes: this.lruBytes, totalBytes: total, built: this.built, failed: this.failed, mode: this.mode }
  }

  dispose(): void {
    this.worker?.terminate()
    this.worker = null
    this.map.clear()
    this.jobs.clear()
    this.queue.length = 0
  }
}
