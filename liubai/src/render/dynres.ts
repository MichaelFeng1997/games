// 帧率保护（动态分辨率）：实时运行时帧太重，就一档一档降内部分辨率，降到这一档的下限为止；
// 轻了再慢慢升回去（升之前先估一下升上去会不会又超，超了就不升；升了马上又得降，下次就等得更久——不来回抽）。
//
//   · 掌机档一直开着（在 0.5–0.75 之间找能稳住的最高一档）；别的档只当安全网：帧时长期超了才降
//   · 脚本推进（harness）时关掉，分辨率就是这一档的倍率（确定性）
//   · 信号：有 GPU 计时扩展就用每帧的 GPU 时间（pipeline.gpuMs），没有就用帧间隔（g.perf.frameMs）
//   · 只看帧间隔时，帧长不一定是分辨率闹的（显示器 / 浏览器把帧率限在 30，或者卡在 CPU 上）：
//     降了几步帧时一点没见轻，就升回这一档的倍率、先不再降，等帧时变了再说（不然会白白糊到下限、再也升不回来）
//
// 由 combat-fx 系统每帧调 update()（它不受顿的影响）。lb.dynres 看状态、加测试负载、取记录。

import type { Game } from '../core/types'
import { damp } from '../core/math'
import { QUALITY_TIERS, type QualityTier } from '../ui/settings'
import type { PaintPipeline } from './pipeline'

/** 每档一步 */
const STEP = 0.05
/** 超预算持续多久才降一步（秒） */
const LOWER_AFTER = 0.6
/** 降了以后至少等这么久才可能再降（让读数跟上） */
const LOWER_GAP = 0.5
/** 有余量持续多久才升一步（秒）；升了马上又降，下次等两倍，最多 MAX_WAIT */
const RAISE_AFTER = 2.5
const MAX_WAIT = 20
/** 升一步以后估计的负载要低于预算的这么多才升 */
const RAISE_MARGIN = 0.72
/** 只看帧间隔时：降了一步，过这么久（秒）帧时还没轻 5%，这一下就算白降 */
const FUTILE_CHECK = 1.2
/** 连着白降几回就认定分辨率不是瓶颈 */
const FUTILE_MAX = 2
/** 记录的间隔（秒）与长度 */
const LOG_EVERY = 0.25
const LOG_LEN = 480

export interface DynResSample {
  t: number
  scale: number
  load: number
  src: 'gpu' | 'frame'
}

export class DynRes {
  /** 平滑过的负载（毫秒） */
  load = 0
  src: 'gpu' | 'frame' = 'frame'
  private over = 0
  private under = 0
  private sinceLower = 99
  private sinceRaise = 99
  private wait = RAISE_AFTER
  private tier: QualityTier | null = null
  /** 只看帧间隔时：正在看的那一步降下去以后什么时候验（时钟，-1 没有）、降之前的负载、连着白降了几回 */
  private probeAt = -1
  private probeLoad = 0
  private futile = 0
  /** 认定分辨率不是瓶颈时的负载（0 = 没有认定）：负载明显变了（降回预算以内、或者又重了三成）才重新算 */
  private stuckLoad = 0
  private clock = 0
  private logAcc = 0
  readonly log: DynResSample[] = []
  /** 降过几次、升过几次（测试看） */
  lowers = 0
  raises = 0

  constructor(private g: Game) {}

  private get pipe(): PaintPipeline {
    return this.g.pipeline as PaintPipeline
  }

  /** 这一档的预算（毫秒）：GPU 时间要留出余量给 CPU 和合成，按帧时预算的 0.8 算 */
  private budget(t: QualityTier): number {
    return this.src === 'gpu' ? t.budgetMs * 0.8 : t.budgetMs
  }

  update(dt: number): void {
    const p = this.pipe
    const t = p.tier ?? QUALITY_TIERS[QUALITY_TIERS.length - 1]
    if (this.g.flags.harness) {
      p.timing = false
      if (p.tier && p.renderScale !== t.scale) p.renderScale = t.scale
      return
    }
    p.timing = true
    if (t !== this.tier) {
      // 换档：从这一档的倍率重新开始
      this.tier = t
      this.over = this.under = 0
      this.wait = RAISE_AFTER
      this.load = 0
      this.probeAt = -1
      this.futile = 0
      this.stuckLoad = 0
    }
    if (dt <= 0) return
    this.clock += dt
    const gpu = p.gpuMs
    const perf = (this.g as Game & { perf?: { frameMs: number } }).perf
    const raw = gpu >= 0 ? gpu : (perf?.frameMs ?? 1000 / 60)
    this.src = gpu >= 0 ? 'gpu' : 'frame'
    // 帧间隔偶尔一跳（切后台、加载）不算：封顶 3 倍预算
    const B = this.budget(t)
    this.load = this.load === 0 ? raw : damp(this.load, Math.min(raw, B * 3), 5, dt)
    this.sinceLower += dt
    this.sinceRaise += dt

    const max = t.scale
    const min = t.floor
    // 安全网的档：只有明显超了才动（帧率保护不该在平常的起伏上抽）
    const hi = t.dynamic === 'always' ? B : B * 1.1
    if (this.src === 'frame') {
      if (this.probeAt >= 0 && this.clock >= this.probeAt) {
        this.futile = this.load > this.probeLoad * 0.95 ? this.futile + 1 : 0
        this.probeAt = -1
        if (this.futile >= FUTILE_MAX) {
          // 降了也没用：升回这一档的倍率，先不再降
          this.futile = 0
          this.stuckLoad = this.load
          if (p.renderScale < max) {
            p.renderScale = max
            this.raises++
          }
          this.sinceRaise = 0
          this.over = this.under = 0
        }
      }
      if (this.stuckLoad > 0 && (this.load < hi || this.load > this.stuckLoad * 1.3)) this.stuckLoad = 0
    } else {
      this.probeAt = -1
      this.futile = 0
      this.stuckLoad = 0
    }
    const s = p.renderScale
    if (this.load > hi && s > min + 1e-3 && this.stuckLoad === 0) {
      this.over += dt
      this.under = 0
      if (this.over >= LOWER_AFTER && this.sinceLower >= LOWER_GAP) {
        // 刚升上去就又超了：这一步不该升，下次多等
        if (this.sinceRaise < this.wait * 1.5) this.wait = Math.min(MAX_WAIT, this.wait * 2)
        p.renderScale = Math.max(min, round(s - STEP))
        this.sinceLower = 0
        this.over = 0
        this.lowers++
        if (this.src === 'frame' && this.probeAt < 0) {
          this.probeAt = this.clock + FUTILE_CHECK
          this.probeLoad = this.load
        }
      }
    } else {
      this.over = Math.max(0, this.over - dt)
      // 估一下升一步后的负载（按像素数）：明显在预算以内才升
      const next = Math.min(max, round(s + STEP))
      const predicted = this.src === 'gpu' ? this.load * (next / s) ** 2 : this.load
      const room = this.src === 'gpu' ? predicted < B * RAISE_MARGIN : this.load < 1000 / 60 + 1.2
      if (s < max - 1e-3 && room) {
        this.under += dt
        if (this.under >= this.wait && this.sinceLower >= this.wait) {
          p.renderScale = next
          this.sinceRaise = 0
          this.under = 0
          this.raises++
        }
      } else this.under = 0
    }
    this.logAcc += dt
    if (this.logAcc >= LOG_EVERY) {
      this.logAcc = 0
      this.log.push({ t: +this.clock.toFixed(2), scale: p.renderScale, load: +this.load.toFixed(2), src: this.src })
      if (this.log.length > LOG_LEN) this.log.shift()
    }
  }

  state() {
    const p = this.pipe
    return {
      /** 帧率保护自己的时钟（秒，与 log 的 t 同一个） */
      t: +this.clock.toFixed(2),
      tier: p.tier?.name ?? '精细',
      scale: p.renderScale,
      internal: [p.internal.x, p.internal.y],
      load: +this.load.toFixed(2),
      src: this.src,
      gpuMs: p.gpuMs,
      wait: this.wait,
      lowers: this.lowers,
      raises: this.raises,
      burn: p.burn,
    }
  }
}

function round(x: number): number {
  return Math.round(x * 100) / 100
}
