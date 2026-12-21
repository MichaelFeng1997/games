// 过场（Scene）与按时间点触发的动作表（Cues）。
//
// 开场、研色、结尾，以及别的系统经 g.interact.play() 演的小过场，都是一个 Scene，
// 由 flow 的过场播放器逐帧推进（按住任意键略过、交还控制与镜头都在那里）。

export interface Scene {
  readonly name: string
  readonly skippable: boolean
  /** 推进；返回 true 表示演完了 */
  update(dt: number): boolean
  /** 立刻演完：把一切放回正常状态。可以重复调用 */
  finish(): void
}

/** 按时间点触发的一串动作，每个只触发一次；finish 时没触发的“必须”动作补上 */
export class Cues {
  private list: { at: number; fn: () => void; must: boolean; done: boolean }[] = []
  t = 0
  at(t: number, fn: () => void, must = false): this {
    this.list.push({ at: t, fn, must, done: false })
    return this
  }
  update(dt: number): void {
    this.t += dt
    for (const c of this.list) {
      if (!c.done && this.t >= c.at) {
        c.done = true
        c.fn()
      }
    }
  }
  flushMust(): void {
    for (const c of this.list) {
      if (!c.done && c.must) {
        c.done = true
        c.fn()
      }
    }
    for (const c of this.list) c.done = true
  }
}

/** 一段过场是怎么收场的：演完 / 被按住略过 / 没演（已经有过场在演，或卷首还没展开） */
export type SceneEnd = 'done' | 'skipped' | 'refused'

/**
 * 过场播放器：flow 在 init 时把自己的交给 g.interact（setRunner），interact.play() 借它来演。
 * 别的模块不直接用它。
 */
export interface SceneRunner {
  /** 现在不能开演：有过场在演，或者还在卷首（标题、开场） */
  readonly busy: boolean
  /** 开演。busy 时什么也不做、返回 false。onEnd 在收场的那一帧调用（在 scene.finish() 之后） */
  run(scene: Scene, onEnd: (how: 'done' | 'skipped') => void): boolean
}
