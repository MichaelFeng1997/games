// 打斗的画面。看图 + 量像素。
//
//   LB_URL=… node tools/play.mjs tools/scenarios/combat-look.mjs --size 960x600 [--parts sheet,focus,baimiao,shadows,fx]
//
//   sheet    三种疵（墨滴、版、圭角）并排站在 30 米外，墨稿 / 上色 / 雾 / 夜 四张，拼成 .shots/combat-look-sheet.png
//   focus    入画：同一帧画两遍（入画 0 / 1），按每一格看到的地面离主角多远分开量：25 米以内一点不变，70 米以外明显变淡；
//            再走一遍真的路（不写 uniform）：刚开打的第一帧、打着的时候一下子挪出 200 米，入画的心都在主角身边
//   baimiao  白描一瞬：30 / 60 / 144 Hz 下各触发一次，看得见的时长 ≤ 0.2 秒；最白的那一帧不偏黄（不是旧照片）
//   shadows  擂台上 20 只疵：接地影 16 个（主角 1 + 最近的 15 只），每只脚下的影子都画出来了（开 / 关对比）
//   fx       墨花开到一半、地上的墨迹、炭稿替身、残稿上墨坐到场边：几张对照图；
//            另量两样：墨迹晴天 15 秒还在、下雨 15 秒洗掉；四档画质的墨迹道数 16 / 24 / 48 / 64
//
// 只渲染的对比（focus、shadows）用 lb.combatfxForce 直接写 uniform，不推进模拟：两帧之间别的都不动。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SHOT_DIR } from '../lib.mjs'
import { openLab, spawn, LAB } from './combat-lib.mjs'

const f = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : String(x))

/** 页面里：把画布缩到 w×h 读回 RGBA */
const GRAB = `
  window.__grab = (w, h) => {
    lb.render()
    const c = window.__grabC || (window.__grabC = document.createElement('canvas'))
    c.width = w; c.height = h
    const x = c.getContext('2d', { willReadFrequently: true })
    x.drawImage(game.canvas, 0, 0, w, h)
    return Array.from(x.getImageData(0, 0, w, h).data)
  }
  return 1`

/** 联系表的地点 */
const SPOT = [-200, -225]

async function sheet(t, rows) {
  const CONDS = [
    ['墨稿', 't=0.4&weather=clear'],
    ['上色', 't=0.4&weather=clear&pig=all'],
    ['雾', 't=0.4&weather=mist&pig=all'],
    ['夜', 't=0.9&weather=clear&pig=all'],
  ]
  const files = []
  for (const [name, q] of CONDS) {
    // 西北的一片平地（36 米内高差不到 1 米）：主角面朝 -X，三只疵并排站在 30 米外
    await t.open(`${q}&nosave=1&pos=${SPOT[0]},${SPOT[1]}`)
    await t.eval(`const p = game.player.state.position; lb.teleport(p.x, p.z, undefined, Math.PI / 2); lb.setCam(Math.PI / 2, -0.05, 6); return 1`)
    const p = await t.eval(`const p = game.player.state.position; return [p.x, p.z]`)
    const kinds = ['modi', 'ban', 'guijiao']
    // 主角站在画面正中，挡住正前方：三只疵摆在它的一侧
    for (let i = 0; i < 3; i++) await spawn(t, kinds[i], p[0] - 30, p[1] - 3 - i * 3.5)
    await t.eval(`lb.ai(false); return 1`)
    await t.advance(1)
    const file = resolve(SHOT_DIR, `combat-look-${name}.png`)
    await t.shot(file)
    // 三只疵在屏幕上的范围（放大看用）
    const box = await t.eval(`
      const cam = game.camera, v = new cam.position.constructor()
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9
      for (const c of game.combat.list) {
        if (c.kind === 'player' || c.kind === 'dummy') continue
        for (const h of [0, c.height]) {
          v.set(c.pos.x, c.pos.y + h, c.pos.z).project(cam)
          const x = (v.x * 0.5 + 0.5) * innerWidth, y = (0.5 - v.y * 0.5) * innerHeight
          x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
        }
      }
      return [x0, y0, x1, y1, innerWidth, innerHeight]`)
    files.push([name, file, box])
  }
  // 拼成一张（两列）：每格上面是整幅，下面是三只疵那一块放大
  const W = 480
  const H = 300
  const ZH = 160
  const p = await t.browser.newPage({ viewport: { width: W * 2, height: 2 * (H + ZH + 18) } })
  const cells = files
    .map(([n, file, b]) => {
      const src = `data:image/png;base64,${readFileSync(file).toString('base64')}`
      // 放大的那一块：以三只疵为中心，宽高比 W:ZH
      const cx = (b[0] + b[2]) / 2
      const cy = (b[1] + b[3]) / 2
      const bw = Math.max(b[2] - b[0], ((b[3] - b[1]) * W) / ZH) * 1.6
      const k = W / bw
      const bx = -(cx - bw / 2) * k
      const by = -(cy - (bw * ZH) / W / 2) * k
      return `<figure><img src="${src}"><div class="z" style="background-image:url(${src});background-size:${b[4] * k}px ${b[5] * k}px;background-position:${bx}px ${by}px"></div><figcaption>${n}（墨滴 · 版 · 圭角，30 米；下面放大 ${k.toFixed(1)} 倍）</figcaption></figure>`
    })
    .join('')
  await p.setContent(`<style>body{margin:0;background:#222;display:grid;grid-template-columns:repeat(2,${W}px)}figure{margin:0;height:${H + ZH + 18}px}img{width:${W}px;height:${H}px;display:block}.z{width:${W}px;height:${ZH}px;background-repeat:no-repeat;image-rendering:auto}figcaption{font:12px/18px sans-serif;color:#ddd;padding-left:4px}</style>${cells}`)
  const out = resolve(SHOT_DIR, 'combat-look-sheet.png')
  await p.screenshot({ path: out })
  await p.close()
  rows.push(`  联系表：${out}`)
}

async function focus(t, rows) {
  await t.open('t=0.4&weather=clear&pig=all&nosave=1&pos=6,205')
  await t.eval(`const p = game.player.state.position; lb.teleport(p.x, p.z, undefined, 0); lb.setCam(0, -0.12, 6); return 1`)
  await t.advance(1)
  await t.eval(GRAB)
  const W = 160
  const H = 100
  const TX = 16
  const TY = 10
  // 每一格的中心往场景里打一条射线（沿地形高度走），得到这一格看到的地面离主角多远（打不到地面 = 天）
  const dist = await t.eval(`
    const cam = game.camera, P = game.player.state.position
    const out = []
    const v = new cam.position.constructor()
    for (let ty = 0; ty < ${TY}; ty++) for (let tx = 0; tx < ${TX}; tx++) {
      // 一格取五条射线（四角和中心）：近 = 五条都落在近处的地上；远 = 五条都落得很远或打到天上
      let dmin = 1e9, dmax = -1
      for (const [ox, oy] of [[0.5, 0.5], [0.05, 0.05], [0.95, 0.05], [0.05, 0.95], [0.95, 0.95]]) {
        const nx = ((tx + ox) / ${TX}) * 2 - 1, ny = 1 - ((ty + oy) / ${TY}) * 2
        v.set(nx, ny, 0.5).unproject(cam).sub(cam.position).normalize()
        let d = 1e4
        for (let s = 0.5; s < 600; s += Math.max(0.25, s * 0.02)) {
          const x = cam.position.x + v.x * s, y = cam.position.y + v.y * s, z = cam.position.z + v.z * s
          if (y < game.world.heightAt(x, z)) { d = Math.hypot(x - P.x, z - P.z); break }
        }
        dmin = Math.min(dmin, d); dmax = Math.max(dmax, d)
      }
      out.push([dmin, dmax])
    }
    return out`)
  await t.eval(`lb.combatfxForce({ focus: 0 }); return 1`)
  const a = await t.eval(`return window.__grab(${W}, ${H})`)
  await t.eval(`lb.combatfxForce({ focus: 1 }); return 1`)
  const b = await t.eval(`return window.__grab(${W}, ${H})`)
  await t.shot(resolve(SHOT_DIR, 'combat-look-focus-on.png'))
  await t.eval(`lb.combatfxForce({ focus: 0 }); return 1`)
  await t.shot(resolve(SHOT_DIR, 'combat-look-focus-off.png'))
  const tileDiff = []
  for (let ty = 0; ty < TY; ty++)
    for (let tx = 0; tx < TX; tx++) {
      let e = 0
      for (let y = ty * 10; y < ty * 10 + 10; y++)
        for (let x = tx * 10; x < tx * 10 + 10; x++) {
          const i = (y * W + x) * 4
          e += (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3
        }
      tileDiff.push(e / 100)
    }
  const near = []
  const far = []
  dist.forEach(([dmin, dmax], i) => {
    if (dmax < 22) near.push(tileDiff[i])
    else if (dmin > 70 && dmin < 1e4) far.push(tileDiff[i])
  })
  const mean = (l) => l.reduce((x, y) => x + y, 0) / Math.max(1, l.length)
  rows.push(`  入画：25 米以内的 ${near.length} 格平均变化 ${f(mean(near))}（最大 ${f(Math.max(0, ...near))}），70 米以外的 ${far.length} 格 ${f(mean(far))}（0–255）`)
  t.expect(near.length >= 8 && Math.max(...near) < 1.5, `入画：近处（< 22 米）一点不变（${near.length} 格，最大变化 ${f(Math.max(0, ...near))}）`)
  t.expect(far.length >= 8 && mean(far) > 4, `入画：远处（> 70 米）明显变淡（${far.length} 格，平均变化 ${f(mean(far))}）`)

  // 真的路：入画的心跟着主角（心落在老地方，主角身边也会被当成“远处”褪掉）
  await openLab(t, 't=0.4&pig=all&nosave=1')
  await t.eval(`window.__cb.place(${LAB.spawn.x}, ${LAB.spawn.z}, 0, -1); return 1`)
  await t.advance(0.3)
  await t.eval(`game.events.emit('combat:engage', { encounter: 'look-test' }); return 1`)
  await t.advance(1 / 60)
  const first = await t.eval(`return lb.combatfx()`)
  await t.advance(1)
  await t.eval(`window.__cb.place(${LAB.spawn.x + 200}, ${LAB.spawn.z}, 0, -1); return 1`)
  await t.advance(1 / 60)
  const moved = await t.eval(`return lb.combatfx()`)
  await t.eval(`game.events.emit('combat:disengage', { encounter: 'look-test', reason: 'left' }); return 1`)
  rows.push(`  入画的心：开打第一帧离主角 ${f(first.focusGap)} 米（入画 ${f(first.focusAmt, 3)}），挪出 200 米后第一帧 ${f(moved.focusGap)} 米`)
  t.expect(first.focusAmt > 0 && first.focusGap < 3, `入画：开打第一帧心就在主角身边（${f(first.focusGap)} 米）`)
  t.expect(moved.focusGap < 3, `入画：一下子挪远了，心跟过去（${f(moved.focusGap)} 米）`)
}

async function baimiao(t, rows) {
  await openLab(t, 't=0.4&pig=all&nosave=1')
  await t.eval(`window.__cb.place(${LAB.spawn.x}, ${LAB.spawn.z}, 0, -1); return 1`)
  await spawn(t, 'modi', 0, LAB.spawn.z - 4)
  await t.eval(`lb.ai(false); return 1`)
  await t.advance(0.5)
  const TONE = `
    ${GRAB.replace('return 1', '')}
    const d = window.__grab(160, 100)
    let r = 0, g = 0, b = 0, sat = 0
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; sat += Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) }
    const n = d.length / 4
    return { r: r / n, g: g / n, b: b / n, sat: sat / n }`
  const plain = await t.eval(TONE)
  for (const hz of [30, 60, 144]) {
    await t.eval(`game.events.emit('pace:baimiao', { on: true }); return 1`)
    let vis = 0
    let peak = 0
    let shotDone = false
    for (let i = 0; i < Math.ceil(0.6 * hz); i++) {
      await t.advance(1 / hz, hz)
      const v = (await t.eval(`return lb.combatfx().baimiao`)) ?? 0
      if (v > 0.02) vis += 1 / hz
      if (v > peak) peak = v
      if (hz === 60 && !shotDone && v > 0.85) {
        shotDone = true
        await t.shot(resolve(SHOT_DIR, 'combat-look-baimiao.png'))
        const tone = await t.eval(TONE)
        rows.push(`  白描最白的一帧：平均 RGB ${f(tone.r, 0)} / ${f(tone.g, 0)} / ${f(tone.b, 0)}，色度 ${f(tone.sat, 1)}（平常这一帧 ${f(plain.r, 0)} / ${f(plain.g, 0)} / ${f(plain.b, 0)}，色度 ${f(plain.sat, 1)}）`)
        // 不偏黄：暖色不到平常这张纸的六成（最后一遍的纸纹还带着一点暖）；也不更暗（旧照片是又黄又暗）
        t.expect(tone.r - tone.b < 0.6 * (plain.r - plain.b) && tone.sat < 0.6 * plain.sat, `白描不偏黄（R−B ${f(tone.r - tone.b, 1)}，平常 ${f(plain.r - plain.b, 1)}）`)
        t.expect(tone.r + tone.g + tone.b >= plain.r + plain.g + plain.b - 6, `白描不发暗（亮度 ${f((tone.r + tone.g + tone.b) / 3, 0)}，平常 ${f((plain.r + plain.g + plain.b) / 3, 0)}）`)
      }
    }
    rows.push(`  白描 ${hz} Hz：看得见 ${f(vis, 3)} 秒，最深 ${f(peak)}`)
    t.expect(vis > 0.05 && vis <= 0.2 + 1e-6, `白描 ${hz} Hz：看得见 ${f(vis, 3)} 秒（≤ 0.2）`)
    await t.advance(0.5, hz)
  }
}

async function shadows(t, rows) {
  await openLab(t, 't=0.4&pig=all&nosave=1')
  await t.eval(`window.__cb.place(0, 12, 0, -1); lb.setCam(0, -0.75, 9); return 1`)
  const kinds = ['modi', 'ban', 'guijiao']
  // 四排五列（空出擂台正中的假靶子那一排，也不站在它正后面）
  for (let i = 0; i < 20; i++) await spawn(t, kinds[i % 3], -10 + (i % 5) * 4, [8, 4, -4, -8][Math.floor(i / 5)])
  await t.eval(`lb.ai(false); return 1`)
  await t.advance(0.5)
  const fx = await t.eval(`return lb.combatfx()`)
  await t.eval(GRAB)
  const W = 960
  const H = 600
  // 每只被选进来的疵：脚边一圈 8 个点投到屏幕上
  const pts = await t.eval(`
    const cam = game.camera, P = game.player.state.position
    // 与 combat-fx 的挑法相同：除主角以外（擂台的假靶子也算一只），离主角最近的 15 个。
    // combat-fx 按三维距离挑（含高低），这里原来按水平距离——空壳都站在地上时两样一样；
    // 圭角栖在高处时就可能差一只（这一摆法里只有 guijiao-6 高出 2.3 米，挑出来的还是同一组）
    const list = game.combat.list.filter((c) => c.faction !== 'player')
      .map((c) => ({ c, d: c.pos.distanceTo(P) })).sort((a, b) => a.d - b.d).slice(0, 15)
    const v = new cam.position.constructor()
    return list.map(({ c }) => {
      const ring = []
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2
        // 身子外面一点点（从上往下看，身子外面露出的那一圈）
        const r = c.radius + 0.12
        v.set(c.pos.x + Math.cos(a) * r, c.pos.y + 0.02, c.pos.z + Math.sin(a) * r).project(cam)
        ring.push([Math.round((v.x * 0.5 + 0.5) * ${W}), Math.round((0.5 - v.y * 0.5) * ${H})])
      }
      return { id: c.id, ring }
    })`)
  await t.eval(`lb.combatfxForce({ shadows: 16 }); return 1`)
  const on = await t.eval(`return window.__grab(${W}, ${H})`)
  await t.shot(resolve(SHOT_DIR, 'combat-look-shadows.png'))
  await t.eval(`lb.combatfxForce({ shadows: 0 }); return 1`)
  const off = await t.eval(`return window.__grab(${W}, ${H})`)
  await t.shot(resolve(SHOT_DIR, 'combat-look-shadows-off.png'))
  await t.eval(`lb.setCam(0, -0.45, 4.5); return 1`)
  await t.advance(0.1)
  await t.shot(resolve(SHOT_DIR, 'combat-look-shadows-near.png'))
  let drawn = 0
  const weak = []
  // 战斗镜头（入画时 FOV 52°）下，最左一列（x = -10）那只整个在画外，看不了；
  // 画外的不算进分母，但最多容许两只（多了说明镜头摆得不对）
  const offscreen = []
  for (const p of pts) {
    if (!p.ring.some(([x, y]) => x >= 0 && y >= 0 && x < W && y < H)) {
      offscreen.push(p.id)
      continue
    }
    let best = 0
    for (const [x, y] of p.ring) {
      if (x < 0 || y < 0 || x >= W || y >= H) continue
      const i = (y * W + x) * 4
      const d = (on[i] + on[i + 1] + on[i + 2] - off[i] - off[i + 1] - off[i + 2]) / 3
      best = Math.min(best, d)
    }
    if (best < -4) drawn++
    else weak.push(`${p.id} ${f(best, 1)}`)
  }
  const seen = pts.length - offscreen.length
  rows.push(`  接地影：${fx.shadows} 个（主角 + ${fx.shadows - 1} 只疵）；脚边变暗看得出的 ${drawn} / ${seen} 只${weak.length ? '（不明显：' + weak.join('，') + '）' : ''}${offscreen.length ? '；在画外：' + offscreen.join('，') : ''}`)
  t.expect(fx.shadows === 16, `接地影 16 个（${fx.shadows}）`)
  t.expect(drawn === seen && offscreen.length <= 2, `最近的 15 只脚下的影子都画出来了（看得见的 ${drawn} / ${seen}，画外 ${offscreen.length}）`)
}

async function fxShots(t, rows) {
  await openLab(t, 't=0.4&pig=all&nosave=1')
  await t.eval(`window.__cb.place(0, 9, 0, -1); lb.setCam(0, -0.35, 7); return 1`)
  const ids = []
  for (const [x, z, k] of [[-3, 4, 'modi'], [3, 4, 'ban'], [0, 1, 'guijiao']]) ids.push((await spawn(t, k, x, z)).id)
  await t.eval(`lb.ai(false); return 1`)
  await t.advance(0.3)
  // 每只挨两下（一轻一重），墨花开到一半时截一张，开完再截一张
  await t.eval(`
    const ids = ${JSON.stringify(ids)}
    for (const id of ids) {
      const c = game.combat.list.find((c) => c.id === id)
      const p = c.pos.clone(); p.y += 0.9
      game.events.emit('combat:hit', { attacker: 'player', target: id, move: 'pie', amount: 10, pos: p, heavy: false, tucked: false, outcome: 'hit' })
      p.y += 0.3; p.x += 0.4
      game.events.emit('combat:hit', { attacker: 'player', target: id, move: 'heavy.shu', amount: 30, pos: p, heavy: true, tucked: false, outcome: 'hit' })
    }
    return 1`)
  await t.advance(0.12)
  await t.shot(resolve(SHOT_DIR, 'combat-look-splash.png'))
  await t.advance(1.5)
  await t.shot(resolve(SHOT_DIR, 'combat-look-marks.png'))
  // 炭稿替身（让）和残稿
  // 让：替身留在原地，主角已经闪到一边
  await t.eval(`
    const p = game.player.state.position.clone()
    game.events.emit('combat:dodge', { pos: p, perfect: true })
    lb.teleport(p.x + 1.6, p.z + 0.4, p.y + 0.05, game.player.state.yaw)
    return 1`)
  await t.advance(0.12)
  await t.shot(resolve(SHOT_DIR, 'combat-look-dodge.png'))
  await t.eval(`lb.residue(-2, 7, 0.4); lb.residue(2, 6, -0.3); return 1`)
  await t.advance(0.5)
  await t.shot(resolve(SHOT_DIR, 'combat-look-residue.png'))
  await t.eval(`lb.inkResidues(); return 1`)
  await t.advance(4)
  await t.shot(resolve(SHOT_DIR, 'combat-look-residue-inked.png'))
  const fx = await t.eval(`return lb.combatfx()`)
  rows.push(`  墨花 / 墨迹 / 替身 / 残稿：.shots/combat-look-{splash,marks,dodge,residue,residue-inked}.png（墨迹 ${fx.marks}，残稿 ${fx.residues}）`)
  t.expect(fx.marks > 0 && fx.residues === 2, `墨迹留下了（${fx.marks}），残稿 2 个（${fx.residues}）`)

  // 墨迹：晴天慢慢淡，下雨洗掉（看第一只疵脚下那一格的浓度，取三只里最浓的）
  const inkAt = `(() => { let m = 0; for (const id of ${JSON.stringify(ids)}) { const c = game.combat.list.find((c) => c.id === id); const v = c && lb.combatfxMark(c.pos.x, c.pos.z); if (v) m = Math.max(m, v[0]) } return m })()`
  const ink0 = await t.eval(`return ${inkAt}`)
  await t.advance(15)
  const inkDry = await t.eval(`return ${inkAt}`)
  await t.eval(`lb.setWeather('rain'); return 1`)
  await t.advance(15)
  const inkRain = await t.eval(`return ${inkAt}`)
  await t.eval(`lb.setWeather('clear'); return 1`)
  rows.push(`  墨迹浓度：${f(ink0)} → 晴天 15 秒 ${f(inkDry)} → 下雨 15 秒 ${f(inkRain)}`)
  t.expect(ink0 > 0.2 && inkDry > ink0 * 0.75, `墨迹晴天 15 秒还在（${f(ink0)} → ${f(inkDry)}）`)
  t.expect(inkRain < inkDry * 0.3, `墨迹下雨 15 秒洗掉（${f(inkDry)} → ${f(inkRain)}）`)

  // 画质四档的墨迹道数
  const caps = []
  for (let i = 0; i <= 3; i++) {
    await t.eval(`lb.quality(${i}); return 1`)
    await t.advance(1 / 60)
    caps.push(await t.eval(`return lb.combatfx().marksMax`))
  }
  rows.push(`  墨迹道数（掌机 / 清简 / 适中 / 精细）：${caps.join(' / ')}`)
  t.expect(caps.join(',') === '16,24,48,64', `画质四档的墨迹道数 16 / 24 / 48 / 64（${caps.join(' / ')}）`)
}

export default async function (t, args) {
  const parts = String(args.parts || 'sheet,focus,baimiao,shadows,fx').split(',')
  const rows = []
  if (parts.includes('sheet')) await sheet(t, rows)
  if (parts.includes('focus')) await focus(t, rows)
  if (parts.includes('baimiao')) await baimiao(t, rows)
  if (parts.includes('shadows')) await shadows(t, rows)
  if (parts.includes('fx')) await fxShots(t, rows)
  console.log(rows.join('\n'))
}
