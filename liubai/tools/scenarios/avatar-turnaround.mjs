// 旅人的转面图：正 / 侧前 / 侧 / 背 / 俯，近看和游戏距离各一组，分别在 素墨、全色、夜 三种画面状态下。
//   node tools/play.mjs tools/scenarios/avatar-turnaround.mjs [--only ink|color|night]
import { gameCam, grab, orbit, sheet, stage } from './avatar-lib.mjs'

const LOOKS = {
  ink: 't=0.42',
  color: 't=0.42&pig=all',
  night: 't=0.0&pig=all',
}

export default async function (t, args) {
  const only = args.only ? [String(args.only)] : Object.keys(LOOKS)
  for (const look of only) {
    await t.open(LOOKS[look])
    await stage(t)
    await t.advance(1.5)
    const cells = []
    const views = [
      ['背', 0, 0.12],
      ['背侧', 0.7, 0.12],
      ['侧', Math.PI / 2, 0.08],
      ['前侧', Math.PI * 0.78, 0.08],
      ['正', Math.PI, 0.05],
      ['俯', 0.5, 0.9],
    ]
    for (const [label, az, el] of views) {
      await orbit(t, az, el, 4.6, 0.86, 30)
      await t.advance(1 / 60)
      cells.push({ img: await grab(t, 420, 640), label: `${look} ${label}` })
    }
    await sheet(t, `av-turn-${look}`, cells, 6, 300)

    // 游戏距离：跟随相机的视野（52°），整幅画面，看小人在画里的分量
    const far = []
    for (const [dist, label] of [
      [4, '4m'],
      [7, '7m'],
      [11, '11m'],
      [30, '30m'],
    ]) {
      await gameCam(t, 0.5, -0.14, dist)
      far.push({ img: await grab(t, 1280, 800), label: `${look} cam ${label}` })
    }
    await sheet(t, `av-far-${look}`, far, 4, 640)
  }
}
