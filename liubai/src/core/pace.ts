// 顿与慢放（g.pace）。
//
// 一招打实了，主角、疵、战斗一起顿住几十毫秒；接准精英时，时间放慢到 0.3 倍一瞬（白描一瞬）。
// 昼夜、风、水、界面、声音不顿：它们照常拿到真实的 dt，所以 move-routes 不会因为刮风的时刻变了而不稳。
//
// 做法：hold(ms, scale) 记下一段“区间”[起, 止)，起点是下一个物理子步的开头，长度按真实的游戏时间（毫秒）算。
// GameImpl.step 每个子步问这里：这一子步里每一刻的 scale 是多少（几段重叠时取最小的那段——最强的，不叠加、
// 不顺延），积分出这一子步“走了多少 paced 时间”。paced 系统（System.paced = true）拿到的 dt 就是它：
//   · update(dt)：这一帧的估计（按帧初已知的区间积分；这一帧子步里新起的 hold 要到下一帧 update 才看得到）
//   · fixedUpdate(h)：这一子步的准数
//   · lateUpdate(dt)：这一帧各子步加起来的准数
// 没有任何区间碰到这一帧时，三处都原样拿到 dt / h，与没有顿和慢放时逐位相同。
//
// 计时：now 是真实游戏时间、pacedNow 是乘过 pace 的游戏时间（都是毫秒）。在第 i 个子步里它们是“这一子步走完”
// 的时刻（和 game.time 在 update 里已经加过 dt 一样）；update 阶段是帧初，lateUpdate 里是帧末。
// 预警的黑透进度、招式的计时都按 pacedNow 走，和 paced 系统收到的 dt 是同一本账。

import type { PaceApi, PaceReason } from './types'

interface Hold {
  from: number
  to: number
  scale: number
  reason: PaceReason
}

export class Pace implements PaceApi {
  scale = 1
  realDt = 0
  now = 0
  pacedNow = 0
  /** 这一帧 lateUpdate 给 paced 系统的 dt（秒） */
  lateDt = 0

  private holds: Hold[] = []
  /** 断点的草稿（不每帧分配） */
  private pts: number[] = []
  private frameStart = 0
  private frameMs = 0
  private subMs = 0
  private subTouched = false
  private subSum = 0

  hold(ms: number, scale = 0, reason: PaceReason = 'hitstop'): void {
    if (!(ms > 0) || !Number.isFinite(ms)) return
    const s = Number.isFinite(scale) ? Math.min(1, Math.max(0, scale)) : 0
    if (s >= 1) return
    this.holds.push({ from: this.now, to: this.now + ms, scale: s, reason })
  }

  cancel(reason?: PaceReason): void {
    for (const h of this.holds) if (!reason || h.reason === reason) h.to = Math.min(h.to, Math.max(h.from, this.now))
  }

  get holding(): boolean {
    for (const h of this.holds) if (h.to > this.now && h.from <= this.now) return true
    return false
  }

  /** 调试：还没走完的区间 */
  pending(): { from: number; to: number; scale: number; reason: PaceReason }[] {
    return this.holds.filter((h) => h.to > this.now).map((h) => ({ ...h }))
  }

  // —— 下面由 GameImpl.step 调 ——

  /** 一帧开始（update 之前） */
  beginFrame(dt: number): void {
    this.realDt = dt
    this.frameStart = this.now
    this.frameMs = dt * 1000
    // 走完了的区间扔掉
    if (this.holds.length) {
      let w = 0
      for (const h of this.holds) if (h.to > this.now) this.holds[w++] = h
      this.holds.length = w
    }
    const I = this.frameMs > 0 ? this.integral(this.frameStart, this.frameStart + this.frameMs) : -1
    this.scale = I < 0 ? 1 : I / this.frameMs
    this.subTouched = false
    this.subSum = 0
  }

  /** 第 i 个子步开始（共 n 个，每个 h 秒）：返回这一子步给 paced 系统的 dt */
  beginSub(i: number, n: number, h: number): number {
    this.subMs = h * 1000
    const a = this.frameStart + i * this.subMs
    const b = i === n - 1 ? this.frameStart + this.frameMs : a + this.subMs
    const I = b > a ? this.integral(a, b) : -1
    let d = h
    if (I < 0) {
      this.scale = 1
      this.pacedNow += b - a
    } else {
      this.subTouched = true
      this.scale = I / (b - a)
      d = h * this.scale
      this.pacedNow += I
    }
    this.subSum += d
    this.now = b
    return d
  }

  /** 子步都走完了（lateUpdate 之前） */
  endFrame(dt: number): void {
    this.now = this.frameStart + this.frameMs
    if (!this.subTouched) {
      this.lateDt = dt
      this.scale = 1
    } else {
      this.lateDt = this.subSum
      this.scale = dt > 0 ? this.subSum / dt : 1
    }
  }

  /** [a, b) 里 scale 的积分（毫秒）；没有任何区间碰到它时返回 -1 */
  private integral(a: number, b: number): number {
    if (!this.holds.length) return -1
    const pts = this.pts
    pts.length = 0
    pts.push(a, b)
    let any = false
    for (const h of this.holds) {
      if (h.to <= a || h.from >= b) continue
      any = true
      if (h.from > a) pts.push(h.from)
      if (h.to < b) pts.push(h.to)
    }
    if (!any) return -1
    pts.sort((x, y) => x - y)
    let acc = 0
    for (let k = 0; k + 1 < pts.length; k++) {
      const p = pts[k]
      const q = pts[k + 1]
      if (q <= p) continue
      const m = (p + q) / 2
      let s = 1
      for (const h of this.holds) if (h.from <= m && m < h.to && h.scale < s) s = h.scale
      acc += (q - p) * s
    }
    return acc
  }
}
