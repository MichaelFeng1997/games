// 天气与氛围的笔触：雨丝、风线、上升气流、云气、落叶、萤火、飞鸟……
// 每一类在 src/env/fx/ 下一个文件里，这里只把它们串起来。全部是 makeStrokeMaterial 的实例化网格。

import type { Game, System } from '../core/types'
import { Fireflies } from './fx/fireflies'
import { Flutter } from './fx/flutter'
import { Life } from './fx/life'
import { Trail } from './fx/trail'
import { createMist } from './fx/mist'
import { createRain } from './fx/rain'
import { createUpdrafts } from './fx/updraft'
import { WindLines } from './fx/wind'
import { BoatWake } from './fx/wake'
import { School } from './fx/school'

export default function createFx(g: Game): System {
  const parts: { update(dt: number): void }[] = []
  return {
    name: 'fx',
    init() {
      createRain(g)
      createUpdrafts(g)
      createMist(g)
      const ff = new Fireflies(g)
      parts.push(ff)
      ;(g.env as unknown as { fireflies?: Fireflies }).fireflies = ff
      parts.push(new Flutter(g))
      parts.push(new Trail(g))
      parts.push(new WindLines(g))
      const life = new Life(g)
      parts.push(life)
      // 调试：game.env.life 可以看到鹤在哪、雁什么时候来
      ;(g.env as unknown as { life?: Life }).life = life
      // 孤舟的船迹（船在 g.boat；没有船就不画）
      parts.push(new BoatWake(g))
      // 濠梁观鱼：九曲桥中间几折下的那群鱼
      parts.push(new School(g))
    },
    update(dt) {
      for (const p of parts) p.update(dt)
    },
  }
}
