// 颜料矿：找到之前粉尘一缕缕往上飘；找到（lb.grant，非立即）以后粉尘几秒内散尽、矿暗下去、研石上出现颜色。
//
//   node tools/play.mjs tools/scenarios/props-sites.mjs [--site green]
//
// 截三张：找到前、找到后 1.5 秒、找到后 8 秒；并读出 uWispFade 与 taken 的值。
import { resolve } from 'node:path'

export default async function (t, args) {
  const id = String(args.site || 'green')
  await t.open('t=0.36&pig=all')
  // 只把这一种颜料收回去（别的都有，画面好看）
  const cam = await t.eval(`
    const s = game.world.layout.pigments.find((p) => p.id === '${id}')
    const spot = game.scene.getObjectByName('pigment-sites').userData.spots['${id}']
    lb.teleport(spot.kneel.x, spot.kneel.z, spot.kneel.y, spot.kneelYaw)
    return [s.pos.x + Math.sin(spot.kneelYaw) * 9, s.pos.y + 6, s.pos.z + Math.cos(spot.kneelYaw) * 9, s.pos.x, s.pos.y + 3, s.pos.z]
  `)
  const shots = []
  const fadeOf = `game.scene.getObjectByName('pigment-wisps').material.uniforms.uWispFade.value[${['green', 'ochre', 'blue', 'red', 'gold'].indexOf(id)}]`
  // 重新开一局，不带这种颜料
  const others = ['green', 'ochre', 'blue', 'red', 'gold'].filter((p) => p !== id).join(',')
  await t.open(`t=0.36&pig=${others}`)
  await t.call('freeCam', cam.slice(0, 3), cam.slice(3, 6), 50)
  await t.advance(1.0)
  const f0 = await t.eval(`return ${fadeOf}`)
  shots.push(await t.shot(resolve('.shots', `site-${id}-before.png`)))
  await t.eval(`lb.grant('${id}', false)`)
  await t.advance(1.5)
  const f1 = await t.eval(`return ${fadeOf}`)
  shots.push(await t.shot(resolve('.shots', `site-${id}-found.png`)))
  await t.advance(6.5)
  const f2 = await t.eval(`return ${fadeOf}`)
  shots.push(await t.shot(resolve('.shots', `site-${id}-after.png`)))
  console.log(`粉尘：找到前 ${f0.toFixed(2)}，找到后 1.5 秒 ${f1.toFixed(2)}，8 秒 ${f2.toFixed(2)}`)
  t.expect(f0 > 0.95, `找到前粉尘在飘（${f0.toFixed(2)}）`)
  t.expect(f2 < 0.02, `找到 8 秒后粉尘散尽（${f2.toFixed(2)}）`)
  for (const s of shots) console.log(`shot ${s}`)
}
