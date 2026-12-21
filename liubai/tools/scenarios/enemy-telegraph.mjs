// 预警的检查：线形与时长、黑透的那一刻 = 判定开始、夜里是白粉、屏幕边沿的一小笔、线宽、划纸声的节奏。
//   node tools/play.mjs tools/scenarios/enemy-telegraph.mjs [--hz 30,60,144] [--only shapes,timing,night,width,edge,occlude,scratch]
//
//   shapes   版：单线、700 毫秒、从脚下朝主角 1.8 米；圭角：之字三折（4 个点）、900 毫秒、只有最后一折落墨
//            （inkFrom = 最后一折的起点、inkAt = 0.65）、线的尽头是主角起线时的脚下；朱框、圈、虚线、双钩都拼得出笔
//   timing   每个帧率：combat:telegraph → 同一只的 combat:swing 正好 windupMs（差不过一个子步）；
//            画的那边的进度、墨的前锋逐步单调不减；出手的那一步，前锋 = 1
//   night    夜里（t=0.02）截图：线比纸亮、近白（白粉），白天比纸暗（墨）
//   width    1280×800：近（8 米）、中（20 米）、远（35 米）三处，线宽都 ≥ 2 像素
//   edge     出手的疵在镜头背后：lb.telegraphs().edges 里有它，边沿 canvas 上那一处有墨；正背后的落在下沿两旁
//            （下沿正中 32%–68% 是气、形、墨的界面，不压上去）；暂歇打开时收起来；镜头前的预警不画边沿；
//            墙头的圭角起线时人在地上看得见它（鸟、线都在画面里，只是线的起笔端贴着画面上沿）：一笔都不画
//   occlude  跟随镜头在主角背后、版在他身前推撞：线从人脚下穿过，压在人身上的那一段照样是墨（不因为人挡着就淡）
//   scratch  'telegraph:scratch' 的次数、时刻与 scratchTicks(ms) 一致（每个帧率），越往后越密

import { LAB, atHz, events, lastSeq, openLab, run, spawn, substepMs } from './combat-lib.mjs'

const Y = LAB.y

/** 页面里的小工具：把假靶子挪走、读像素、投影 */
const PAGE = `
const tp = (window.__tp = {})
tp.parkDummy = () => { const d = game.combat.list.find((c) => c.kind === 'dummy'); if (d) d.pos.set(0, ${Y}, 220) }
tp.V = (x, y, z) => new game.camera.position.constructor(x, y, z)
tp.project = (x, y, z) => {
  const v = tp.V(x, y, z).project(game.camera)
  const c = game.renderer.domElement
  return [((v.x + 1) / 2) * c.clientWidth, ((1 - v.y) / 2) * c.clientHeight, v.z]
}
/** 渲染一帧，读一块像素（CSS 像素坐标，左上角起） */
tp.read = (x, y, w, h) => {
  lb.render()
  const gl = game.renderer.getContext()
  const k = game.renderer.domElement.width / game.renderer.domElement.clientWidth
  const X = Math.round(x * k), Yp = Math.round(y * k), W = Math.max(1, Math.round(w * k)), Hh = Math.max(1, Math.round(h * k))
  const px = new Uint8Array(W * Hh * 4)
  gl.readPixels(X, gl.drawingBufferHeight - Yp - Hh, W, Hh, gl.RGBA, gl.UNSIGNED_BYTE, px)
  return { w: W, h: Hh, k, px: Array.from(px) }
}
const luma = (p, i) => 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]
/** 一列像素里，和 base 比亮度变了 thr 以上的最长连续段（像素数）、段里最亮最暗的颜色 */
tp.run = (a, b, thr = 18) => {
  let best = 0, cur = 0, hi = null, lo = null, sumD = 0
  for (let i = 0; i < a.h; i++) {
    const j = i * a.w * 4
    const d = luma(b.px, j) - luma(a.px, j)
    if (Math.abs(d) > thr) {
      cur++
      sumD += d
      if (!hi || luma(b.px, j) > luma(hi, 0)) hi = b.px.slice(j, j + 3)
      if (!lo || luma(b.px, j) < luma(lo, 0)) lo = b.px.slice(j, j + 3)
      best = Math.max(best, cur)
    } else cur = 0
  }
  return { px: best / a.k, hi, lo, mean: sumD, bg: a.px.slice(0, 3) }
}
/** 'telegraph:scratch' 收起来 */
tp.scr = []
game.events.on('telegraph:scratch', (e) => tp.scr.push({ owner: e.owner, n: e.n, density: e.density, at: game.pace.pacedNow }))
/** 一步一步推进，每步记下某个 owner 的预警进度、前锋，以及 combat:swing */
tp.trace = (owner, seconds, hz) => {
  const out = { steps: [], swings: [] }
  const off = game.events.on('combat:swing', (e) => { if (e.who === owner) out.swings.push(game.pace.pacedNow) })
  const n = Math.round(seconds * hz)
  for (let i = 0; i < n; i++) {
    game.step(1 / hz)
    const recs = lb.telegraphs().recs.filter((r) => r.owner === owner)
    out.steps.push({ at: game.pace.pacedNow, recs: recs.map((r) => [r.id, r.p, r.front, r.erase]), sw: out.swings.length })
  }
  off()
  return out
}
return true
`

const near = (a, b, eps) => Math.abs(a - b) <= eps
const f1 = (x) => (Math.round(x * 10) / 10).toFixed(1)

async function lab(t, opts = {}) {
  await openLab(t, opts)
  await t.eval(PAGE)
  await t.eval(`window.__tp.parkDummy(); lb.god(true)`)
  await run(t, 0.2)
}

export default async function (t, args = {}) {
  const HZ = String(args.hz || '30,60,144').split(',').map(Number)
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)

  // ───────────── 线形 ─────────────
  if (want('shapes')) {
    console.log('— 线形与时长 —')
    await lab(t)
    const moves = await t.eval(`return { ban: game.combat.moves['ban.shove'], gj: game.combat.moves['guijiao.dive'] }`)
    // 版：主角在它正前方 1.3 米
    await t.eval(`window.__cb.place(4, 1.3, 0, -1)`)
    await spawn(t, 'ban', 4, 0, { id: 'b1', yaw: Math.PI })
    let since = await lastSeq(t)
    await run(t, 2.5)
    const spec = await t.eval(`
      const e = game.combat.telegraphs.find((x) => x.spec.owner === 'b1') ?? null
      return e && { kind: e.spec.kind, ms: e.spec.ms, path: e.spec.path.map((p) => [p.x, p.y, p.z]) }`)
    const tele = (await events(t, { since, names: ['combat:telegraph'], where: (e) => e.payload.owner === 'b1' }))[0]
    t.expect(!!tele && tele.payload.kind === 'line' && tele.payload.ms === moves.ban.windupMs, `版：combat:telegraph 单线 ${tele?.payload.kind}、${tele?.payload.ms} 毫秒（表 ${moves.ban.windupMs}）`)
    if (spec) {
      const [a, b] = [spec.path[0], spec.path[spec.path.length - 1]]
      const len = Math.hypot(b[0] - a[0], b[2] - a[2])
      const dirOk = b[2] > a[2] && Math.abs(b[0] - a[0]) < 0.3
      t.expect(spec.path.length === 2 && near(len, moves.ban.arc.radius, 0.02) && dirOk, `版：从脚下朝主角一条 ${len.toFixed(2)} 米的线（招的半径 ${moves.ban.arc.radius}）`)
    } else t.expect(false, '版：起了预警（账上没找到——可能已经出完手）')
    await t.call('despawn', 'b1')

    // 圭角：墙头，主角在地上 11 米外
    await t.eval(`window.__cb.place(2, -6, 0, -1)`)
    await spawn(t, 'guijiao', 1, -17, { id: 'g1', y: Y + 8, yaw: Math.PI })
    since = await lastSeq(t)
    const r = await t.eval(`
      const b = lb.enemy('g1')
      const at = []
      for (let i = 0; i < 60 * 3; i++) {
        game.step(1 / 60)
        const e = game.combat.telegraphs.find((x) => x.spec.owner === 'g1')
        if (e && !at.length) at.push({ spec: { kind: e.spec.kind, ms: e.spec.ms, sharp: e.spec.sharp, inkFrom: e.spec.inkFrom, inkAt: e.spec.inkAt, path: e.spec.path.map((p) => [p.x, p.y, p.z]) }, player: game.player.state.position.toArray() })
      }
      return { at: at[0] ?? null, dbg: b.debug() }`)
    if (r.at) {
      const s = r.at.spec
      const P = s.path
      const L = (i) => Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1], P[i + 1][2] - P[i][2])
      const tot = L(0) + L(1) + L(2)
      const from = (L(0) + L(1)) / tot
      // 三折：相邻两折的夹角都够大（是折，不是一条直线）
      const ang = (i) => {
        const u = [P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1], P[i + 1][2] - P[i][2]]
        const v = [P[i + 2][0] - P[i + 1][0], P[i + 2][1] - P[i + 1][1], P[i + 2][2] - P[i + 1][2]]
        const c = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v))
        return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI
      }
      t.expect(s.kind === 'line' && s.ms === moves.gj.windupMs && s.sharp === true, `圭角：单线、${s.ms} 毫秒（表 ${moves.gj.windupMs}）、折角不圆`)
      t.expect(P.length === 4 && ang(0) > 25 && ang(1) > 25, `圭角：之字三折，两个拐角 ${ang(0).toFixed(0)}°、${ang(1).toFixed(0)}°`)
      t.expect(near(s.inkFrom, from, 1e-3) && s.inkAt === 0.65, `圭角：只有最后一折落墨（inkFrom ${s.inkFrom.toFixed(3)} = 最后一折起点 ${from.toFixed(3)}，inkAt ${s.inkAt}）`)
      const E = P[3]
      const pl = r.at.player
      t.expect(Math.hypot(E[0] - pl[0], E[2] - pl[2]) < 0.05 && near(E[1], pl[1] + 0.05, 0.06), `圭角：线的尽头是主角起线时的脚下（差 ${Math.hypot(E[0] - pl[0], E[2] - pl[2]).toFixed(3)} 米）`)
    } else t.expect(false, `圭角：3 秒内起了之字线（${JSON.stringify(r.dbg).slice(0, 120)}）`)
    // 墨的前锋：最后一折之前一直是 0
    const fronts = await t.eval(`
      const id = lb.telegraph({ owner: 'probe-front', ms: 1000, path: [[0, ${Y + 3}, -8], [2, ${Y + 3}, -8], [2, ${Y + 3}, -10], [4, ${Y + 3}, -10]], sharp: true, inkFrom: 0.6, inkAt: 0.65 })
      const out = []
      for (let i = 0; i < 64; i++) { game.step(1 / 60); const r = lb.telegraphs().recs.find((x) => x.id === id); if (r) out.push([r.p, r.front]) }
      return out`)
    const before = fronts.filter(([p]) => p < 0.65)
    const after = fronts.filter(([p]) => p >= 0.66 && p < 1)
    t.expect(before.length > 10 && before.every(([, f]) => f === 0), `inkAt 之前墨不动（${before.length} 步前锋都是 0）`)
    t.expect(after.length > 5 && after.every(([p, f]) => f >= 0.6 && f < 1 && near(f, 0.6 + (0.4 * (p - 0.65)) / 0.35, 1e-6)), `之后从 inkFrom 匀速吃到 1（${after.length} 步）`)

    // 别的几种：都拼得出笔（朱框只给印用：朱）
    const kinds = await t.eval(`
      const ids = {
        line: lb.telegraph({ owner: 'k-line', ms: 800, path: [[-6, ${Y + 0.05}, 2], [-2, ${Y + 0.05}, 2]] }),
        double: lb.telegraph({ owner: 'k-double', kind: 'double', ms: 800, path: [[-6, ${Y + 0.05}, 4], [-2, ${Y + 0.05}, 4]] }),
        dashed: lb.telegraph({ owner: 'k-dashed', kind: 'dashed', ms: 800, path: [[-6, ${Y + 0.05}, 6], [-2, ${Y + 0.05}, 6]] }),
        seal: lb.telegraph({ owner: 'k-seal', kind: 'seal', ms: 800, rect: { center: [6, ${Y + 0.05}, 4], half: [0.6, 0.6], yaw: 0.3 } }),
        ring: lb.telegraph({ owner: 'k-ring', kind: 'double', ms: 800, ring: { center: [6, ${Y + 0.05}, 0], radius: 2 } }),
      }
      game.step(1 / 60); game.step(1 / 60)
      const s = lb.telegraphs()
      return { strokes: s.strokes, recs: s.recs.filter((r) => r.owner.startsWith('k-')).map((r) => r.owner) }`)
    t.expect(kinds.recs.length === 5 && kinds.strokes >= 5, `单线、双钩、虚线、朱框、圈都在画（${kinds.recs.join(',')}；${kinds.strokes} 笔）`)
  }

  // ───────────── 黑透 = 判定开始（每个帧率） ─────────────
  if (want('timing')) {
    console.log('— 黑透的那一刻正是判定开始 —')
    await lab(t)
    const res = await atHz(HZ, async (hz) => {
      await t.eval(`lb.despawn('b1'); lb.despawn('g1'); window.__cb.place(4, 1.3, 0, -1)`)
      await spawn(t, 'ban', 4, 0, { id: 'b1', yaw: Math.PI })
      const since = await lastSeq(t)
      const tr = await t.eval(`return window.__tp.trace('b1', 4, ${hz})`)
      const ev = await events(t, { since, names: ['combat:telegraph', 'combat:swing'], where: (e) => e.payload.owner === 'b1' || e.payload.who === 'b1' })
      await t.call('despawn', 'b1')
      // 圭角
      await t.eval(`window.__cb.place(2, -6, 0, -1)`)
      await spawn(t, 'guijiao', 1, -17, { id: 'g1', y: Y + 8, yaw: Math.PI })
      const since2 = await lastSeq(t)
      const tr2 = await t.eval(`return window.__tp.trace('g1', 9, ${hz})`)
      const ev2 = await events(t, { since: since2, names: ['combat:telegraph', 'combat:swing'], where: (e) => e.payload.owner === 'g1' || e.payload.who === 'g1' })
      const dbg = await t.eval(`return lb.enemy('g1').debug()`)
      await t.call('despawn', 'g1')
      return { tr, ev, tr2, ev2, dbg }
    })
    const windup = await t.eval(`return { ban: game.combat.moves['ban.shove'].windupMs, gj: game.combat.moves['guijiao.dive'].windupMs }`)
    for (const hz of HZ) {
      const { tr, ev, tr2, ev2, dbg } = res[hz]
      const sub = substepMs(hz)
      // 版：每一对 telegraph → swing
      const pairs = []
      for (let i = 0; i < ev.length; i++) {
        if (ev[i].name !== 'combat:telegraph') continue
        const sw = ev.slice(i + 1).find((e) => e.name === 'combat:swing')
        if (sw) pairs.push(sw.pacedNow - ev[i].pacedNow)
      }
      t.expect(pairs.length >= 1 && pairs.every((d) => d >= windup.ban - 1e-6 && d < windup.ban + sub + 1e-6), `${hz} Hz 版：起线到出手 ${pairs.map(f1).join('、')} 毫秒（${windup.ban}，子步 ${sub.toFixed(2)}）`)
      // 圭角：每次扑的最后一道线（重画的前一道被擦掉了）到出手
      const pairs2 = []
      let lastTele = null
      for (const e of ev2) {
        if (e.name === 'combat:telegraph') lastTele = e
        else if (lastTele) {
          pairs2.push(e.pacedNow - lastTele.pacedNow)
          lastTele = null
        }
      }
      t.expect(pairs2.length >= 1 && pairs2.every((d) => d >= windup.gj - 1e-6 && d < windup.gj + sub + 1e-6), `${hz} Hz 圭角：最后一道线到出手 ${pairs2.map(f1).join('、')} 毫秒（${windup.gj}；扑了 ${dbg.dives} 次、重画 ${dbg.redraws}）`)
      // 单调：同一道线的 p、front 逐步不减；出手那一步 front = 1
      for (const [name, trace] of [['版', tr], ['圭角', tr2]]) {
        const last = new Map()
        let mono = true
        let landed = 0
        let landedOk = 0
        let prevSw = 0
        for (const s of trace.steps) {
          for (const [id, p, f] of s.recs) {
            const o = last.get(id)
            if (o && (p < o[0] - 1e-9 || f < o[1] - 1e-9)) mono = false
            last.set(id, [p, f])
          }
          if (s.sw > prevSw) {
            landed++
            // 这一步出了手：账上应当正好有一道 p = 1、front = 1、没擦的
            if (s.recs.some(([, p, f, er]) => p === 1 && f === 1 && er < 0)) landedOk++
          }
          prevSw = s.sw
        }
        t.expect(mono, `${hz} Hz ${name}：进度和墨的前锋逐步不减（${last.size} 道线）`)
        t.expect(landed >= 1 && landedOk === landed, `${hz} Hz ${name}：出手的那一步，墨正好黑透（${landedOk}/${landed}）`)
      }
    }
  }

  // ───────────── 夜里是白粉 ─────────────
  if (want('night')) {
    console.log('— 夜里白粉、白天墨 —')
    const look = async (q, tag) => {
      await lab(t, { query: q })
      await t.eval(`lb.freeCam([0, ${Y + 4}, 6], [0, ${Y}, -6], 50)`)
      await run(t, 0.1)
      const [x, y] = await t.eval(`return window.__tp.project(0, ${Y + 0.05}, -4)`)
      const base = await t.eval(`return window.__tp.read(${x}, ${y} - 30, 1, 60)`)
      await t.call('telegraph', { owner: 'night', ms: 2000, path: [[-5, Y + 0.05, -4], [5, Y + 0.05, -4]] })
      await run(t, 1.9)
      const after = await t.eval(`return window.__tp.read(${x}, ${y} - 30, 1, 60)`)
      const m = await t.eval(`return window.__tp.run(${JSON.stringify(base)}, ${JSON.stringify(after)})`)
      await t.shot(`enemy-telegraph-${tag}`)
      return m
    }
    const day = await look('t=0.4', 'day')
    const night = await look('t=0.02', 'night')
    const L = (c) => (c ? 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] : 0)
    t.expect(day.lo && L(day.lo) < L(day.bg) - 60, `白天：线是墨（线 ${L(day.lo).toFixed(0)}，纸 ${L(day.bg).toFixed(0)}）`)
    const hi = night.hi
    const sat = hi ? Math.max(...hi) - Math.min(...hi) : 999
    t.expect(hi && L(hi) > L(night.bg) + 80 && L(hi) > 150 && sat < 60, `夜里：线是白粉（线 rgb(${hi?.join(',')})，纸 ${L(night.bg).toFixed(0)}）→ .shots/enemy-telegraph-night.png`)
  }

  // ───────────── 线宽 ─────────────
  if (want('width')) {
    console.log('— 1280×800 下的线宽 —')
    await lab(t)
    // 主角挪到画面外，免得挡住要量的那一列
    await t.eval(`window.__cb.place(-17, 17, 0, -1); lb.freeCam([0, ${Y + 1.7}, 18], [0, ${Y}, -20], 50)`)
    await run(t, 0.1)
    const vp = await t.eval(`return [game.renderer.domElement.clientWidth, game.renderer.domElement.clientHeight]`)
    const out = []
    for (const [dist, kind] of [
      [8, 'line'],
      [20, 'line'],
      [35, 'line'],
      [20, 'double'],
      [20, 'dashed'],
    ]) {
      const z = 18 - dist
      // 横着一条：量竖着穿过它的几列（虚线可能落在空当里），取最宽的
      const cols = []
      for (const cx of [-0.45, -0.2, 0.05, 0.3]) {
        const [x, y] = await t.eval(`return window.__tp.project(${cx}, ${Y + 0.05}, ${z})`)
        cols.push({ x, y, base: await t.eval(`return window.__tp.read(${x}, ${y} - 20, 1, 40)`) })
      }
      const id = await t.call('telegraph', { owner: `w${dist}${kind}`, kind, ms: 1000, path: [[-4, Y + 0.05, z], [4, Y + 0.05, z]] })
      await run(t, 0.9)
      let m = { px: 0 }
      for (const c of cols) {
        const after = await t.eval(`return window.__tp.read(${c.x}, ${c.y} - 20, 1, 40)`)
        const r = await t.eval(`return window.__tp.run(${JSON.stringify(c.base)}, ${JSON.stringify(after)})`)
        if (r.px > m.px) m = r
      }
      await t.eval(`game.combat.telegraphs.find((e) => e.id === ${id})?.cancel()`)
      await run(t, 0.4)
      out.push({ dist, kind, px: m.px })
    }
    t.expect(vp[0] === 1280 && vp[1] === 800, `画面 ${vp.join('×')}`)
    for (const o of out) t.expect(o.px >= 2, `${o.dist} 米的${o.kind === 'line' ? '单线' : o.kind === 'double' ? '双钩（一边）' : '虚线'}：${o.px.toFixed(1)} 像素`)
  }

  // ───────────── 屏幕边沿 ─────────────
  if (want('edge')) {
    console.log('— 镜头背后的招：屏幕边沿一小笔 —')
    await lab(t, { ui: true })
    // 镜头在主角前面朝前（-z）看；主角和他身后 1.3 米的版都在镜头背后
    await t.eval(`window.__cb.place(0, 4, 0, -1); lb.freeCam([0, ${Y + 2.2}, 2.2], [0, ${Y + 0.8}, -8], 60)`)
    await spawn(t, 'ban', 0, 5.3, { id: 'eb', yaw: 0 })
    let mark = null
    for (let i = 0; i < 40 && !mark; i++) {
      await run(t, 0.05)
      const s = await t.call('telegraphs')
      mark = s.edges.find((m) => m.owner === 'eb') ?? null
    }
    t.expect(!!mark, `版在镜头背后起手：边沿有一小笔 ${mark ? `(${mark.x}, ${mark.y}) 朝 (${mark.dx}, ${mark.dy})` : ''}`)
    if (mark) {
      const ink = await t.eval(`
        lb.render()
        const c = document.querySelector('.lb-telegraph-edge')
        if (!c) return -1
        const k = c.width / c.clientWidth
        const x = Math.max(0, Math.round((${mark.x} - 40) * k)), y = Math.max(0, Math.round((${mark.y} - 40) * k))
        const d = c.getContext('2d').getImageData(x, y, Math.round(80 * k), Math.round(80 * k)).data
        let n = 0
        for (let i = 3; i < d.length; i += 4) if (d[i] > 60) n++
        return n`)
      t.expect(ink > 40, `边沿 canvas 上那一处有墨（${ink} 个像素）`)
      await t.shot('enemy-telegraph-edge')
      const onScreen = mark.y > 700 || mark.y < 100 || mark.x < 100 || mark.x > 1180
      t.expect(onScreen, `那一笔贴着屏幕边（${mark.x}, ${mark.y}）`)
      const all = (await t.call('telegraphs')).edges.filter((m) => m.owner === 'eb')
      const clear = all.every((m) => m.y < 700 || m.x < 1280 * 0.32 || m.x > 1280 * 0.68)
      t.expect(all.length === 2 && clear && all.every((m) => m.dy < 0), `正背后：下沿两旁各一笔，避开正中的界面（${all.map((m) => `(${m.x}, ${m.y})`).join(' ')}）`)
      // 打开暂歇：游戏停了，那一笔也收起来（不隔着暂歇的纸透出来）
      await t.page.keyboard.press('Escape')
      await run(t, 0.1)
      const hid = await t.eval(`return { overlay: document.getElementById('ui').classList.contains('lb-overlay'), shown: document.querySelector('.lb-telegraph-edge').style.display }`)
      t.expect(hid.overlay && hid.shown === 'none', `暂歇打开时边沿那一笔收起来（overlay ${hid.overlay}，canvas ${hid.shown}）`)
      await t.page.keyboard.press('Escape')
      await run(t, 0.1)
    }
    await t.call('despawn', 'eb')
    // 镜头前的预警：不画边沿
    await t.call('telegraph', { owner: 'front', ms: 900, path: [[-1, Y + 0.05, -3], [1, Y + 0.05, -3]] })
    await run(t, 0.3)
    const s = await t.call('telegraphs')
    t.expect(!s.edges.some((m) => m.owner === 'front'), '镜头前的预警不在边沿重复画')

    // 墙头的圭角，人在地上（跟随镜头）：线的起笔端贴着画面上沿，但鸟和线都看得见——不画
    await lab(t, { ui: true })
    await t.eval(`window.__cb.place(2.5, -9, 0, -1)`)
    await run(t, 1)
    await spawn(t, 'guijiao', 1, -17, { id: 'eg', y: Y + 8, yaw: Math.PI })
    const vis = await t.eval(`
      const b = lb.enemy('eg')
      let seen = 0, marked = 0, teles = 0, startOff = 0
      for (let i = 0; i < 60 * 5 && b.debug().strikes < 1; i++) {
        game.step(1 / 60)
        const e = game.combat.telegraphs.find((e) => e.spec.owner === 'eg' && !e.cancelled)
        if (!e) continue
        teles++
        const c = b.combatant, v = window.__tp.project(c.pos.x, c.pos.y + Math.min(0.8, c.height * 0.5), c.pos.z)
        const inView = v[2] < 1 && v[0] > 0 && v[0] < 1280 && v[1] > 0 && v[1] < 800
        if (!inView) continue
        seen++
        // 线的起笔端往上 0.8 米（只按线来找疵的画法会指向这里）是不是已出了画面上沿
        const S = e.spec.path[0], a = window.__tp.project(S.x, S.y + 0.8, S.z)
        if (a[1] < 800 * 0.04) startOff++
        if (lb.telegraphs().edges.some((m) => m.owner === 'eg')) marked++
      }
      return { teles, seen, marked, startOff }`)
    t.expect(vis.teles > 20 && vis.seen > 20 && vis.startOff > 10 && vis.marked === 0, `墙头的圭角在画面里起线：${vis.seen} 步看得见它（其中 ${vis.startOff} 步线的起笔端已出了上沿），边沿画了 ${vis.marked} 步`)
  }

  // ───────────── 人挡着的线 ─────────────
  if (want('occlude')) {
    console.log('— 版在人身前推撞：线压在人身上 —')
    await lab(t)
    await t.eval(`window.__cb.place(0.6, 6, 0, -1)`)
    await run(t, 1)
    await spawn(t, 'ban', 0, 3.6, { id: 'ob', yaw: Math.PI, variant: 'stone' })
    let p = -1
    for (let i = 0; i < 240 && p < 0.93; i++) {
      await run(t, 1 / 60)
      p = await t.eval(`const e = game.combat.telegraphs.find((e) => e.spec.owner === 'ob'); return e ? e.progress : -1`)
    }
    // 人身子在画面上的框（脚到肩）
    const box = await t.eval(`
      const q = game.player.state.position, tp = window.__tp
      const pts = [[-0.3, 0.1], [0.3, 0.1], [-0.3, 1.3], [0.3, 1.3]].map(([dx, dy]) => tp.project(q.x + dx, q.y + dy, q.z))
      const xs = pts.map((v) => v[0]), ys = pts.map((v) => v[1])
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]`)
    const r = await t.eval(`
      const tp = window.__tp, m = game.scene.getObjectByName('telegraphs'), sh = m.material.uniforms.uShield.value
      const [x, y, w, h] = ${JSON.stringify(box)}
      m.visible = false
      const bare = tp.read(x, y, w, h)
      m.visible = true
      const drawn = tp.read(x, y, w, h)
      const keep = sh.w; sh.w = 0
      const faded = tp.read(x, y, w, h)
      sh.w = keep
      const L = (p, i) => 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]
      const count = (a, b) => { let n = 0; for (let i = 0; i < a.px.length; i += 4) if (L(a.px, i) - L(b.px, i) > 110) n++; return n }
      return { drawn: count(bare, drawn), faded: count(bare, faded), k: bare.k }`)
    await t.shot('enemy-telegraph-occlude')
    t.expect(p >= 0.93, `版在人身前起了推撞（进度 ${p.toFixed(2)}）`)
    t.expect(r.drawn > 120 && r.drawn > r.faded * 2, `压在人身上的那一段是墨：人身上 ${r.drawn} 个像素变黑（照旧被人挡着就淡的画法只有 ${r.faded} 个）→ .shots/enemy-telegraph-occlude.png`)
  }

  // ───────────── 划纸声的节奏 ─────────────
  if (want('scratch')) {
    console.log('— 划纸声的节奏 —')
    await lab(t)
    const ticks = await t.call('scratchTicks', 900)
    const gaps = ticks.slice(1).map((x, i) => x - ticks[i])
    t.expect(ticks.length >= 8 && gaps.every((g, i) => i === 0 || g <= gaps[i - 1] + 1e-9) && gaps[0] > 120 && gaps[gaps.length - 1] < 70, `scratchTicks(900)：${ticks.length} 下，间隔 ${gaps[0].toFixed(0)} → ${gaps[gaps.length - 1].toFixed(0)} 毫秒，越来越密`)
    const res = await atHz(HZ, async (hz) => {
      await t.eval(`window.__tp.scr.length = 0`)
      const t0 = await t.eval(`lb.telegraph({ owner: 'scr${hz}', ms: 900, path: [[-2, ${Y + 0.05}, -4], [2, ${Y + 0.05}, -4]] }); return game.pace.pacedNow`)
      await run(t, 1.2, hz)
      const got = await t.eval(`return window.__tp.scr.filter((e) => e.owner === 'scr${hz}')`)
      return { t0, got }
    })
    for (const hz of HZ) {
      const { t0, got } = res[hz]
      const sub = substepMs(hz)
      const okN = got.length === ticks.length && got.every((e, i) => e.n === i)
      const okT = got.every((e, i) => e.at - t0 >= ticks[i] - 1e-6 && e.at - t0 < ticks[i] + sub + 1e-6)
      const okD = got.every((e, i) => i === 0 || e.density >= got[i - 1].density - 1e-9)
      t.expect(okN && okT && okD, `${hz} Hz：发了 ${got.length}/${ticks.length} 下，时刻差不过一个子步，density 只增不减`)
    }
  }
}
