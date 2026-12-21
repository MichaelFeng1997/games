// 疵的动画 LOD：离镜头 half 米以外隔帧摆形（lateUpdate），freeze 米以外不摆（冻住）。
// 精细、适中档 25 / 60 米；清简 20 / 50；掌机 15 / 40。
// enemies 每帧把 activeQuality.animLod 交给 autoEnemyLod（跟着画质档走）；setEnemyLod（调试）明着设过以后就不再跟。
// 拿不到档时才按渲染比例猜清简（harness 里帧率保护关着，渲染比例钉在这一档的倍率上）。
// 跳过的帧把 dt 攒着，下一次摆形时一并给（动画的时间不丢）。只管摆形：决策、移动（update / fixedUpdate）每帧照跑。

export const ENEMY_LOD = {
  half: 25,
  freeze: 60,
}

/** 明着设过档（调试）以后，就不再按渲染比例猜 */
let explicit = false

/** 明着设档（调试）：设过以后不再跟画质档 */
export function setEnemyLod(half: number, freeze: number): void {
  explicit = true
  ENEMY_LOD.half = Math.max(0, half)
  ENEMY_LOD.freeze = Math.max(ENEMY_LOD.half, freeze)
}

/**
 * 没人明着设过档时：有画质档的 animLod 就照它（[half, freeze]）；没有就按渲染比例猜（清简 0.6 → 20 / 50，其余 25 / 60）。
 */
export function autoEnemyLod(tier: readonly [number, number] | null | undefined, renderScale: number): void {
  if (explicit) return
  if (tier) {
    ENEMY_LOD.half = Math.max(0, tier[0])
    ENEMY_LOD.freeze = Math.max(ENEMY_LOD.half, tier[1])
    return
  }
  const low = renderScale < 0.7
  ENEMY_LOD.half = low ? 20 : 25
  ENEMY_LOD.freeze = low ? 50 : 60
}

/** 一只疵的摆形时钟 */
export class LodClock {
  /** 攒下的 dt（秒） */
  acc = 0
  /** 0 每帧、1 隔帧、2 冻住 */
  level = 0
  /** 第一次一定摆一次 */
  posed = false

  /**
   * 这一帧要不要摆形：要就返回该给 lateUpdate 的 dt（含攒下的），不要返回 -1。
   * slot 用来错开隔帧的那一半（不要所有远处的疵挤在同一帧）。
   */
  step(dt: number, distSq: number, frame: number, slot: number): number {
    const h = ENEMY_LOD.half
    const f = ENEMY_LOD.freeze
    this.level = distSq > f * f ? 2 : distSq > h * h ? 1 : 0
    this.acc += dt
    if (this.posed && (this.level === 2 || (this.level === 1 && ((frame + slot) & 1) === 1))) {
      // 冻住太久不攒（醒来不要一下子跳好几秒的动画）
      if (this.acc > 0.5) this.acc = 0.5
      return -1
    }
    const out = this.acc
    this.acc = 0
    this.posed = true
    return out
  }
}
