// 侦察：打印测试地点（平地、各种坡度、崖、深水、岸），不做断言。调试用。
import { open } from './move-lib.mjs'
export default async function (t) {
  await open(t)
  const info = await t.eval(`
    const mv = window.__mv
    return { flat: mv.flat(), s20: mv.slope(18, 24, 10), s35: mv.slope(33, 38, 8), s43: mv.slope(41, 45, 6), s50: mv.slope(48, 56, 8),
      cliff: mv.cliff(20, 52), cliff60: mv.cliff(12, 60), water: mv.water(3, 30), shore: mv.shore(), playR: lb.game.world.layout.playRadius }
  `)
  console.log(JSON.stringify(info, null, 1))
}
