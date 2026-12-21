// 坐看的延时：坐下以后画面要一直在动（云影、水光、云气、天色），不能有静止的一段，也不能一下子黑了；实时帧时要稳。
//
//   node tools/play.mjs tools/scenarios/seat-perf.mjs [--seats huxin,guanpu] [--secs 30] [--live 0] [--size 960x600]
//
// 一、确定性推进（30/60/144 Hz 各坐一处，其余 60 Hz）：每处坐下，镜头落定（3.5 秒）后每 0.5 秒取一帧，
//    缩到 160×100、分成 10×10 格，算每格与上一帧的平均差（0..255）；取变得最多的 25 格（大约是团扇里那幅画的面积）的平均，
//    叫“动量”。只有一处瀑布、几只萤火在动时动量很低；要整幅画里都有东西在走才高。
//    每一对相邻帧的动量都要 ≥ MOTION_MIN。门槛的选法：--old 1 把云影、烘云、漂移钟关掉（等于加这些以前的画），
//    那时坐定以后的动量是多少，门槛就定在它上面一截。
//    入夜 / 破晓那一段：每 0.5 秒夜色最多变 0.12，从 0.1 到 0.9 至少走 6 秒（不是一下子黑的）。
// 二、实时（--live 0 跳过）：每处坐下后量 8 秒的帧间隔（requestAnimationFrame），p99 ≤ 20 毫秒。
// 三、折回（--wrap 0 跳过）：坐看时云影走得快（二十四倍，一分钟上下就走完一圈），云影的距离在 8000 米折回
//    （env/index.ts 的 CLOUD_WRAP）。把它挪到折回前一点点，量折回那一帧和平常一帧的画面变化：不能跳。
//
// 每处的时辰挑得让 30 秒里正好经过晨昏或夜里（看得到天色的转、夜里的云和月）。

const SEATS = {
  huxin: 0.4,
  guanpu: 0.69,
  huiwang: 0.15,
  wangyue: 0.88,
  qingtian: 0.55,
  // 稿院的两处。画室挑傍晚入夜（竹里馆那一句是入夜的），砚堂挑黄昏（砚池是黄昏）
  huashi: 0.7,
  yantang: 0.64,
}
const HZ = { huxin: 30, guanpu: 144 }
const MOTION_MIN = 3

const SIG = `
  window.__seatSig = () => {
    const c = window.__seatC || (window.__seatC = Object.assign(document.createElement('canvas'), { width: 160, height: 100 }))
    const x = c.getContext('2d', { willReadFrequently: true })
    x.drawImage(game.canvas, 0, 0, 160, 100)
    return x.getImageData(0, 0, 160, 100).data
  }
  window.__seatPrev = null
  window.__seatDiff = () => {
    lb.render()
    const d = window.__seatSig(), p = window.__seatPrev
    window.__seatPrev = d
    if (!p) return null
    const tiles = new Float64Array(100)
    let all = 0
    for (let y = 0; y < 100; y++) for (let x = 0; x < 160; x++) {
      const i = (y * 160 + x) * 4
      const e = (Math.abs(d[i] - p[i]) + Math.abs(d[i + 1] - p[i + 1]) + Math.abs(d[i + 2] - p[i + 2])) / 3
      tiles[Math.floor(y / 10) * 10 + Math.floor(x / 16)] += e / 160
      all += e
    }
    const s = Array.from(tiles).sort((a, b) => b - a)
    return { motion: s.slice(0, 25).reduce((a, b) => a + b, 0) / 25, mean: all / 16000 }
  }
  return 1`

async function sit(t, id) {
  const list = await t.eval(`return lb.seats.list()`)
  const s = list.find((x) => x.id === id)
  await t.eval(`lb.teleport(${s.stand[0]}, ${s.stand[2]}, ${s.stand[1] + 0.05}, ${s.yaw})`)
  return s
}

export default async function (t, args) {
  const want = String(args.seats || Object.keys(SEATS).join(',')).split(',')
  const secs = Number(args.secs || 30)
  const live = args.live === undefined ? true : String(args.live) !== '0'
  const rows = []

  // 一、确定性推进
  for (const id of want) {
    const hz = HZ[id] || 60
    await t.open(`t=${SEATS[id]}`, { ui: true })
    await t.advance(0.5, hz)
    await sit(t, id)
    await t.advance(0.5, hz)
    await t.eval(SIG)
    // --old 1：关掉延时的漂移（云影、烘云不出现，云气、水纹按真实时间走）——加延时漂移以前的样子，用来对照门槛
    if (String(args.old || '0') === '1') await t.eval(`game.env.updateDrift = function () { this.lapse = 0; this.driftExtra = 0 }; return 1`)
    await t.call('hold', 'interact', true)
    await t.advance(1 / hz, hz)
    await t.call('hold', 'interact', false)
    await t.advance(3.5, hz)
    const seated = await t.eval(`return lb.seats.seated`)
    t.expect(seated === id, `${id}：坐下了`)
    await t.eval(`window.__seatDiff(); return 1`)
    const motion = []
    const nights = []
    let maxStep = 0
    for (let i = 0; i < secs * 2; i++) {
      await t.advance(0.5, hz)
      const r = await t.eval(`const d = window.__seatDiff(); return { d, n: game.env.night, ts: game.env.timeScale }`)
      motion.push(r.d.motion)
      if (nights.length) maxStep = Math.max(maxStep, Math.abs(r.n - nights[nights.length - 1]))
      nights.push(r.n)
    }
    const lo = Math.min(...motion)
    const at = motion.indexOf(lo)
    const sorted = motion.slice().sort((a, b) => a - b)
    t.expect(lo >= MOTION_MIN, `${id}（${hz} Hz）：坐着的 ${secs} 秒里每 0.5 秒画面都在动（动量最少 ${lo.toFixed(2)}，在第 ${(3.5 + (at + 1) * 0.5).toFixed(1)} 秒；中位 ${sorted[sorted.length >> 1].toFixed(2)}）`)
    // 入夜 / 破晓：一点点转
    const i0 = nights.findIndex((n, i) => i > 0 && (nights[i - 1] - 0.1) * (n - 0.1) <= 0 && nights[i - 1] !== n)
    let turn = ''
    if (i0 >= 0) {
      const i1 = nights.findIndex((n, i) => i > i0 && (nights[i - 1] - 0.9) * (n - 0.9) <= 0 && nights[i - 1] !== n)
      if (i1 > 0) {
        const dur = (i1 - i0) * 0.5
        turn = `；夜色 0.1→0.9 走了 ${dur.toFixed(1)} 秒`
        t.expect(dur >= 6, `${id}：天色是一点点转过去的（0.1→0.9 用了 ${dur.toFixed(1)} 秒）`)
      }
    }
    t.expect(maxStep <= 0.12, `${id}：每 0.5 秒夜色最多变 ${maxStep.toFixed(3)}${turn}`)
    rows.push(`${id.padEnd(9)} ${hz} Hz  动量 最少 ${lo.toFixed(2)} 中位 ${sorted[sorted.length >> 1].toFixed(2)} 最多 ${sorted[sorted.length - 1].toFixed(2)}${turn}`)
  }

  // 三、折回：云影、烘云的偏移在折回的地方正好接上
  if (String(args.wrap ?? '1') !== '0') {
    const id = want[0]
    await t.open(`t=${SEATS[id]}`, { ui: true })
    await t.advance(0.5)
    await sit(t, id)
    await t.advance(0.5)
    await t.eval(SIG)
    await t.call('hold', 'interact', true)
    await t.advance(1 / 60)
    await t.call('hold', 'interact', false)
    await t.advance(8)
    await t.eval(`window.__seatDiff(); return 1`)
    await t.advance(1 / 60)
    const normal = (await t.eval(`return window.__seatDiff()`)).mean
    const WRAP = 8000
    for (const [key, comp] of [['cloudX', 'x'], ['cloudZ', 'y']]) {
      // 一帧走多远
      const s0 = await t.eval(`return game.env.${key}`)
      await t.advance(1 / 60)
      const step = Math.abs((await t.eval(`return game.env.${key}`)) - s0)
      // 挪到折回点前一步半：先走一帧（还没折回，画面先跟上新位置），再走一帧就过折回点
      await t.eval(`const e = game.env; e.${key} = Math.sign(e.windDir.${comp} || 1) * (${WRAP} - ${step * 1.5}); return 1`)
      await t.advance(1 / 60)
      const before = await t.eval(`return game.env.${key}`)
      await t.eval(`window.__seatDiff(); return 1`)
      await t.advance(1 / 60)
      const after = await t.eval(`return game.env.${key}`)
      const jump = (await t.eval(`return window.__seatDiff()`)).mean
      const wrapped = step > 0 && Math.abs(after) < Math.abs(before) - 1
      t.expect(wrapped, `折回：${key} 真的折回了（${before.toFixed(2)} → ${after.toFixed(2)}）`)
      t.expect(jump < normal * 2 + 0.3, `折回：${key} 折回那一帧画面不跳（变化 ${jump.toFixed(2)}，平常一帧 ${normal.toFixed(2)}）`)
      rows.push(`折回 ${key}：${before.toFixed(1)} → ${after.toFixed(1)}，那一帧变化 ${jump.toFixed(2)}（平常 ${normal.toFixed(2)}）`)
    }
  }

  // 二、实时帧时
  if (live) {
    await t.open('t=0.4&skipIntro=1&nosave=1', { harness: false, ui: true })
    await t.page.waitForTimeout(1500)
    for (const id of want) {
      await t.eval(`game.env.timeOfDay = ${SEATS[id]}; return 1`)
      await sit(t, id)
      await t.page.waitForTimeout(600)
      await t.call('hold', 'interact', true)
      await t.page.waitForTimeout(100)
      await t.call('hold', 'interact', false)
      await t.page.waitForTimeout(3500)
      const r = await t.eval(`
        const gaps = []
        let last = 0
        await new Promise((res) => {
          const t0 = performance.now()
          const tick = (now) => {
            if (last) gaps.push(now - last)
            last = now
            if (now - t0 < 8000) requestAnimationFrame(tick)
            else res()
          }
          requestAnimationFrame(tick)
        })
        gaps.sort((a, b) => a - b)
        const q = (p) => gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))]
        return { n: gaps.length, p50: q(0.5), p99: q(0.99), max: gaps[gaps.length - 1], seated: lb.seats.seated, scale: game.pipeline.renderScale }`)
      t.expect(r.seated === id, `实时：${id} 坐下了`)
      t.expect(r.p99 <= 20, `实时：${id} 帧间隔 p99 ${r.p99.toFixed(1)} 毫秒（中位 ${r.p50.toFixed(1)}，最长 ${r.max.toFixed(1)}，${r.n} 帧）`)
      rows.push(`实时 ${id.padEnd(9)} p50 ${r.p50.toFixed(1)} p99 ${r.p99.toFixed(1)} max ${r.max.toFixed(1)} ms  画幅 ${r.scale}`)
      // 起身
      await t.call('hold', 'interact', true)
      await t.page.waitForTimeout(100)
      await t.call('hold', 'interact', false)
      await t.page.waitForTimeout(1800)
    }
  }
  console.log(rows.join('\n'))
}
