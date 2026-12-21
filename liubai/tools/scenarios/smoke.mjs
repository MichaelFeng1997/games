// 冒烟测试：能启动、能走、能跳、不会掉出世界。
export default async function (t) {
  await t.open('t=0.4&pig=all')
  let s = await t.advance(1)
  t.expect(s.failed.length === 0, '所有系统都加载成功')
  t.expect(s.grounded, '出生后站在地上')
  const z0 = s.pos[2]
  await t.call('move', 0, 1)
  s = await t.advance(2)
  t.expect(s.pos[2] < z0 - 5, `向前（北）走了一段：${(z0 - s.pos[2]).toFixed(1)} 米`)
  await t.call('hold', 'jump', true)
  s = await t.advance(0.25)
  await t.call('hold', 'jump', false)
  t.expect(!s.grounded && s.vel[1] > 0, '按跳之后离地上升')
  s = await t.advance(2)
  t.expect(s.grounded, '落回地面')
  await t.call('move', 0, 0)
  s = await t.advance(1)
  t.expect(Math.abs(s.pos[1] - (await t.call('heightAt', s.pos[0], s.pos[2]))) < 0.6, '脚底贴着地面')
  await t.shot('smoke')
}
