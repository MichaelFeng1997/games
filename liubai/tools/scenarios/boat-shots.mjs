// 孤舟的几张图（看画面用，不做断言）：
//   boat-first      第一次上船：镜头升起来，一大片湖上一条小船
//   boat-pole-side  撑篙的近景（侧面）：篙在两只手里，不穿船身、不穿篷
//   boat-wake       船后的 V 字细线（白天，从高处看）
//   boat-reeds      船头分开芦苇
//   boat-sail       张伞为帆
//   boat-night      夜里：船迹把月亮在水里那一列光划成一截截金
//   boat-ink / boat-pig   空船泊在野渡口：还没找到颜料 / 五色俱全
//
//   node tools/play.mjs tools/scenarios/boat-shots.mjs [--only first,night]
export default async function (t, args = {}) {
  const only = args.only ? String(args.only).split(',') : null
  const want = (n) => !only || only.includes(n)
  const ev = (body) => t.eval(`const b = game.boat; ${body}`)
  const board = `lb.teleport(b.stern.x, b.stern.z, 0.2); b.board(); for (let i = 0; i < 50; i++) game.step(1 / 60)`
  const pole = (sec) => `lb.move(0, 1); for (let i = 0; i < ${Math.round(sec * 60)}; i++) game.step(1 / 60)`

  if (want('first')) {
    await t.open('t=0.36&pig=all')
    await ev(`lb.teleport(b.pos.x + Math.cos(b.yaw) * 1.6, b.pos.z - Math.sin(b.yaw) * 1.6); for (let i = 0; i < 30; i++) game.step(1 / 60); b.board(); for (let i = 0; i < 60 * 2.6; i++) game.step(1 / 60); return true`)
    await t.shot('boat-first')
  }
  if (want('pole')) {
    await t.open('t=0.4&pig=all')
    await ev(`game.save.data.hints = ['boat1']; b.place(-95, 118, 0.9); ${board}; ${pole(4.1)}; return true`)
    await t.shot('boat-pole')
    // 侧面近景：镜头在右舷外
    for (const [name, at] of [['boat-pole-side', 0.0], ['boat-pole-side2', 0.45]]) {
      await ev(`${pole(at + 0.05)}; lb.move(0, 0)
        const r = [Math.cos(b.yaw), -Math.sin(b.yaw)], f = [-Math.sin(b.yaw), -Math.cos(b.yaw)]
        const c = [b.pos.x + r[0] * 5.5 - f[0] * 1.2, 1.6, b.pos.z + r[1] * 5.5 - f[1] * 1.2]
        lb.freeCam(c, [b.pos.x - f[0] * 1.0, 0.9, b.pos.z - f[1] * 1.0], 45); game.step(1 / 60); return true`)
      await t.shot(name)
      await ev(`lb.freeCam(null); return true`)
    }
  }
  if (want('wake')) {
    await t.open('t=0.4&pig=all')
    await ev(`game.save.data.hints = ['boat1']; b.place(-100, 125, 0.9); ${board}; ${pole(9)}
      lb.setCam(b.yaw, -0.45, 13); for (let i = 0; i < 20; i++) game.step(1 / 60); return true`)
    await t.shot('boat-wake')
  }
  if (want('reeds')) {
    await t.open('t=0.4&pig=all')
    // 野渡口那片浅水里芦苇多：从泊处往西南慢慢撑进去
    await ev(`game.save.data.hints = ['boat1']; ${board}; lb.move(-0.4, 1); for (let i = 0; i < 60 * 3.2; i++) game.step(1 / 60)
      lb.setCam(b.yaw + 0.5, -0.38, 8); for (let i = 0; i < 20; i++) game.step(1 / 60); return true`)
    await t.shot('boat-reeds')
  }
  if (want('sail')) {
    await t.open('t=0.42&pig=all')
    await ev(`game.save.data.hints = ['boat1', 'boat-sail1']; b.place(-90, 40, 2.6); ${board}
      lb.hold('jump', true); game.step(1 / 60); lb.hold('jump', false); lb.move(0.5, 0); for (let i = 0; i < 60 * 5; i++) game.step(1 / 60); lb.move(0, 0)
      lb.setCam(b.yaw - 1.2, -0.12, 9); for (let i = 0; i < 20; i++) game.step(1 / 60); return true`)
    await t.shot('boat-sail')
  }
  if (want('night')) {
    await t.open('t=0.95&pig=all')
    // 船往月亮那边撑：镜头在船后，船迹正好落进月亮那一列光里
    await ev(`game.save.data.hints = ['boat1']
      const m = game.env ? null : null
      const md = (await import('/src/render/uniforms.ts')).U.uMoonDir.value
      const yaw = Math.atan2(-md.x, -md.z)
      b.place(-60, 110, yaw); ${board}; ${pole(8)}
      lb.setCam(yaw, -0.2, 12); for (let i = 0; i < 30; i++) game.step(1 / 60); return [md.x, md.y, md.z]`)
    await t.shot('boat-night')
  }
  if (want('pig')) {
    for (const [name, q] of [['boat-ink', 't=0.4'], ['boat-pig', 't=0.4&pig=all']]) {
      await t.open(q)
      await ev(`lb.freeCam([b.pos.x + 9, 3.2, b.pos.z + 7], [b.pos.x, 0.6, b.pos.z], 40); game.step(1 / 60); return true`)
      await t.shot(name)
    }
  }
}
