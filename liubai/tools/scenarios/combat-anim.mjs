// 招式动画的检查：
//   A. 每个招式 id 都有 clip，都能通过检查
//   B. 每招逐帧量所有关节（模型空间）走了多快：判定帧以外没有跳帧，起手、收招没有突变（30 / 60 / 144 Hz）
//   C. 两招接着出（连招、取消、蓄力放手、接退成挡、挡被打翻、出招中挨打）：换招那几帧没有跳
//   D. 锁定时横移、后退：踩地的脚不滑（量踝骨在地上那几帧的水平速度）
//   E. 笔：拿在手里时笔尖跟着手；脱战 10 秒收回腰上，收好后手里那支藏起、腰上那支露出；拔、收的路上不钻进身子
//   F. 帧率无关：同一招在 30 / 60 / 144 Hz 下，同一 actionT 的笔尖位置一样
//   G. posekit（?posekit=1）：读、改、存（不下载）、贴回、从磁盘重读
//   H. 带着位移出招（照招式层的前冲、让的 3.2 米、受击被推开、前摇里转向目标）：踩实的脚钉在地上，换脚时不跳（30 / 60 / 144 Hz）
//   I. 笔尖走判定弧的方向（点、撇、捺、横从哪边扫到哪边，竖往下劈）
//   重笔、坠的约定：重笔从蓄力换过来时 actionT 0 就是判定；蓄到 900 墨够就当场出横；坠落地那一刻判定
//   node tools/play.mjs tools/scenarios/combat-anim.mjs [--only B,D] [--verbose]

import { readFileSync } from 'node:fs'
import { openStage } from './anim-lib.mjs'

const MOVES = ['dian', 'pie', 'na', 'heavy.shu', 'heavy.heng', 'plunge', 'parry', 'guard', 'fan', 'dodge', 'peck', 'dianhua']
const DEG = Math.PI / 180
/**
 * 笔画方向：撇右上→左下、捺左上→右下、点左上→右下。moves.ts 里要还是旧的弧（撇、捺是反的），
 * I 段先按这张表 tune 过来再量；已经是这个方向就照读到的表量，不再 tune
 */
const STROKE_ARCS = {
  dian: { from: 30 * DEG, to: -30 * DEG, radius: 2.2, y0: 1.2, y1: 0.5 },
  pie: { from: -55 * DEG, to: 70 * DEG, radius: 2.2, y0: 1.4, y1: 0.4 },
  na: { from: 70 * DEG, to: -65 * DEG, radius: 2.3, y0: 1.3, y1: 0.3 },
}
const EXTRA = ['heavy.charge', 'hurt.light', 'hurt.heavy', 'guard.break', 'fall']
const GESTURES = ['draw', 'sheathe']
/** 叠加层自己的变体：蓄满（heavy.charge 过了 chargeMaxMs、墨够时换成它） */
const VARIANTS = ['heavy.charge.full', 'dodge.back', 'dodge.left', 'dodge.right']

/** 判定帧以外，关节最快能走多快（米/秒）：和 avatar-transitions 的跳帧线一样，20 cm/帧 @60 Hz = 12 m/s */
const MAX_SPEED = 12
/** 速度一帧里能变多少（米/秒，相邻两帧位移之差 × hz）：突变 = 跳 */
const MAX_JERK = 9
/** 踩地的脚水平滑动（米/秒）：90% 分位、最大 */
/**
 * 锁定走动时承重的那一点滑多快（米/秒）：中位数不过 SLIDE_MED（一次踩地 0.13 秒，滑 1 cm 以内）；
 * 平均、最大不比不锁定往前走（现有步态）差——脚跟落地那一下擦着地面，现有步态自己就有
 */
const SLIDE_MED = 0.08

/** 页面里：逐帧量关节的工具（放在 window.__ca） */
const PAGE_LIB = `
  const av = game.player.object.userData.avatar
  const sk = av.skel
  const s = game.player.state
  const P = new s.position.constructor()
  const ca = (window.__ca ??= {})
  // 骨架的 matrixWorld 就是模型空间（脚底为原点、朝 −Z）：人被招式带着走时量的也是动作本身
  ca.snap = () => sk.joints.map((j) => { P.setFromMatrixPosition(j.matrixWorld); return [P.x, P.y, P.z] })
  /**
   * 照招式层的招带着人走（H 段）：lunge = 前 T 毫秒里速度从 2L/T 线性收到 0（dir 是模型空间的方向，默认往前）；
   * turn = 同 lunge，外加前摇里按 rate 转向 yaw；push = 往后推，速度 v 在 dur×0.6 里收到 0
   */
  ca.move = (mv, dt) => {
    const tm = s.action ? s.actionT : 1e9
    let v = 0, mx = 0, mz = -1
    if (mv.kind === 'lunge' || mv.kind === 'turn') {
      if (tm < mv.T) v = ((2 * mv.L) / (mv.T / 1000)) * (1 - tm / mv.T)
      if (mv.dir) { mx = mv.dir[0]; mz = mv.dir[1] }
      if (mv.kind === 'turn' && tm < mv.T) s.yaw += (mv.yaw - s.yaw) * (1 - Math.exp(-mv.rate * dt))
    } else if (mv.kind === 'push') {
      v = mv.v * Math.max(0, 1 - tm / (mv.dur * 0.6))
      mz = 1
    }
    const c = Math.cos(s.yaw), sn = Math.sin(s.yaw)
    const wx = mx * c + mz * sn, wz = -mx * sn + mz * c
    s.velocity.set(wx * v, 0, wz * v)
    s.speed = v
    s.position.x += wx * v * dt
    s.position.z += wz * v * dt
    s.gait += v > 0.2 ? (v * dt) / (1.0 + 0.23 * v) : 0
  }
  ca.dist = (a, b) => { let m = 0, mj = -1; for (let j = 0; j < a.length; j++) { const d = Math.hypot(a[j][0] - b[j][0], a[j][1] - b[j][1], a[j][2] - b[j][2]); if (d > m) { m = d; mj = j } } return [m, mj] }
  // 每个关节的速度变化（相邻两帧位移向量之差）
  ca.jerk = (a, b, c) => { let m = 0, mj = -1; for (let j = 0; j < a.length; j++) { const d = Math.hypot((c[j][0] - b[j][0]) - (b[j][0] - a[j][0]), (c[j][1] - b[j][1]) - (b[j][1] - a[j][1]), (c[j][2] - b[j][2]) - (b[j][2] - a[j][2])); if (d > m) { m = d; mj = j } } return [m, mj] }
  ca.reset = () => {
    lb.animAct(null)
    s.position.set(0, 400, 6); s.velocity.set(0, 0, 0); s.speed = 0; s.yaw = 0; s.move = 'ground'; s.grounded = true; s.guarding = false
    for (let i = 0; i < 50; i++) game.step(1 / 60)
  }
  /**
   * 演一串：segs = [[id, opts, 到 actionT 多少就换下一个（-1 = 演完）, 判定窗 [a, b], 挡住 { at, ev, hold }?]...]
   * 第五项：这一招演到 at 毫秒时发一次 ev（'combat:parry' / 'combat:guard'），并 g.pace.hold(hold)（顿）
   * 量每帧的关节速度与速度变化；判定窗里的、换招那一帧前后的分开记
   */
  ca.run = (segs, hz, tail = 0.4, mv = null) => {
    const dt = 1 / hz
    const out = { worst: 0, wj: -1, wAt: '', jerk: 0, jj: -1, jAt: '', contact: 0, frames: 0, sw: 0, swAt: '', slip: 0, slipAt: '', locked: 0 }
    let prevFeet = null, prevLock = [false, false]
    let h = [ca.snap(), ca.snap()]
    let seg = 0
    let tail_ = 0
    let id = segs[0][0]
    lb.animAct(id, segs[0][1])
    let justSwitched = 0
    let fired = -1
    for (let f = 0; f < hz * 8; f++) {
      const at = s.actionT
      const cur = segs[seg]
      const hit = cur && cur[4]
      if (hit && fired !== seg && s.action === cur[0] && at >= hit.at) {
        fired = seg
        if (hit.ev === 'combat:parry') game.events.emit('combat:parry', { target: 'probe', pos: s.position.clone(), elite: false })
        else game.events.emit('combat:guard', { pos: s.position.clone(), broken: false })
        if (hit.hold) game.pace.hold(hit.hold)
      }
      // 换下一招
      if (cur && cur[2] >= 0 && s.action === cur[0] && at >= cur[2] && seg + 1 < segs.length) {
        seg++
        id = segs[seg][0]
        lb.animAct(id, segs[seg][1])
        justSwitched = 3
      }
      if (mv) ca.move(mv, dt)
      game.step(dt)
      const now = ca.snap()
      if (mv) {
        // 踩实（锁在世界里）的脚：鞋底的脚跟、前掌在世界里的水平速度，取慢的那一点（踮脚、压脚跟时绕着另一点转，那一点不动就算踩实）。
        // 只量叠加层满权重的帧（淡入淡出时和基本姿势混着）
        const a = lb.anim()
        const so = lb.animProbe().soles
        const feet = [so[0], so[1], so[2], so[3]]
        const full = a.weight >= 0.999 && a.blend >= 0.999
        for (let i = 0; i < 2; i++) {
          if (full && prevFeet && a.locked[i] && prevLock[i]) {
            const sp = (k) => Math.hypot(feet[k][0] - prevFeet[k][0], feet[k][2] - prevFeet[k][2]) * hz
            const v = Math.min(sp(2 * i), sp(2 * i + 1))
            out.locked++
            if (v > out.slip) { out.slip = v; out.slipAt = (s.action ?? '·') + '@' + Math.round(s.actionT) + (i ? ' 右脚' : ' 左脚') }
          }
          prevLock[i] = full && a.locked[i]
        }
        prevFeet = feet
      }
      const [d, dj] = ca.dist(now, h[1])
      const [jk, jkj] = ca.jerk(h[0], h[1], now)
      const sp = d * hz
      const jr = jk * hz
      const win = segs[seg] && segs[seg][3]
      const t = s.action ? s.actionT : -1
      // 判定帧：判定窗，前面留 20 ms（出手前一刻已经在加速），后面留两帧
      const inContact = s.action === segs[seg]?.[0] && win && t >= win[0] - Math.max(20, dt * 1000) && t <= win[1] + dt * 1000 * 2
      const tag = (s.action ?? '·') + '@' + Math.round(t)
      if (inContact) out.contact = Math.max(out.contact, sp)
      else {
        if (sp > out.worst) { out.worst = sp; out.wj = dj; out.wAt = tag }
        if (jr > out.jerk) { out.jerk = jr; out.jj = jkj; out.jAt = tag }
      }
      if (justSwitched > 0) {
        if (!inContact && sp > out.sw) { out.sw = sp; out.swAt = tag }
        justSwitched--
      }
      h = [h[1], now]
      out.frames++
      if (!s.action) {
        tail_ += dt
        if (tail_ > tail) break
      }
    }
    lb.animAct(null)
    return out
  }
`

/** 从蓄力换过来的重笔：actionT 0 就是判定 */
function chargedWindow(moves, id) {
  return [0, moves[id].activeMs]
}

/** 一招的判定窗（毫秒，按 actionT） */
function contactWindow(moves, id) {
  const m = moves[id]
  // 坠的前摇是空中那一下悬停（表里是 90，原来是 0），落地那一刻才是判定——pose-combat 的
  // actionTime 就是这么对的（落地起按 [0, active, recover]）。这里人站在地上起招，等于一出手就落地：判定窗从 0 起。
  // 原来按表里的前摇算成 [90, 140]，落地那一砸（0–50）被当成“判定以外”
  if (m && id === 'plunge') return [0, m.activeMs]
  if (m) return m.activeMs > 0 ? [m.windupMs, m.windupMs + m.activeMs] : null
  if (id === 'hurt.light' || id === 'hurt.heavy') return [0, 110]
  if (id === 'guard.break') return [0, 130]
  return null
}

export default async function (t, args) {
  const only = args.only ? String(args.only).split(',') : null
  const on = (k) => !only || only.includes(k)
  const verbose = !!args.verbose
  await openStage(t)
  await t.eval(PAGE_LIB)
  const moves = JSON.parse(await t.eval(`return JSON.stringify(Object.fromEntries(Object.entries(game.combat.moves).map(([k, m]) => [k, { windupMs: m.windupMs, activeMs: m.activeMs, recoverMs: m.recoverMs }])))`))

  // ── A：clip 都在 ──
  if (on('A')) {
    const ids = JSON.parse(await t.eval(`return JSON.stringify(lb.clips())`))
    const missing = [...MOVES, ...EXTRA, ...GESTURES, ...VARIANTS].filter((id) => !ids.includes(id))
    // 库里只收通过 validateClip 的，缺了就是没写或没通过
    t.expect(missing.length === 0, `每个招式 id 都有 clip，都通过检查（${ids.length} 份；缺 ${missing.join(' ') || '无'}）`)
  }

  // ── B：逐招 ──
  if (on('B')) {
    for (const hz of [60, 30, 144]) {
      let worst = { v: 0, at: '' }
      let jerk = { v: 0, at: '' }
      for (const id of [...MOVES, ...EXTRA]) {
        const win = contactWindow(moves, id)
        const opts = id === 'guard' ? { guard: 600 } : id === 'heavy.charge' ? { ms: 1400 } : id === 'fall' ? { ms: 2600 } : {}
        // 啄：挂在壁上才有
        let setup = id === 'peck' ? `s.move = 'climb'; s.grounded = false; s.climbNormal.set(0, 0, 1); s.climbVel.set(0, 0); for (let i = 0; i < 40; i++) game.step(1 / 60)` : ''
        // 重笔总是从蓄力换过来：竖蓄 500 松手；横要墨够、蓄到前摇（900）当场出
        let segs = [[id, opts, -1, win]]
        if (id === 'heavy.shu') segs = [['heavy.charge', { ms: 3000 }, 500, null], [id, {}, -1, chargedWindow(moves, id)]]
        if (id === 'heavy.heng') {
          segs = [['heavy.charge', { ms: 3000 }, moves[id].windupMs, null], [id, {}, -1, chargedWindow(moves, id)]]
          setup = 's.inkUnlocked = true; s.ink = 100'
        }
        const r = JSON.parse(await t.eval(`window.__ca.reset(); const s = game.player.state; ${setup}; const r = window.__ca.run(${JSON.stringify(segs)}, ${hz}); s.inkUnlocked = false; s.ink = 0; return JSON.stringify(r)`))
        if (verbose || hz === 60)
          console.log(`  ${hz}Hz ${id.padEnd(13)} 最快 ${r.worst.toFixed(2).padStart(5)} m/s（关节 ${r.wj}，${r.wAt}）  速度突变 ${r.jerk.toFixed(2).padStart(5)}（关节 ${r.jj}，${r.jAt}）  判定窗里 ${r.contact.toFixed(1)} m/s`)
        if (r.worst > worst.v) worst = { v: r.worst, at: `${id} ${r.wAt}` }
        if (r.jerk > jerk.v) jerk = { v: r.jerk, at: `${id} ${r.jAt}` }
      }
      t.expect(worst.v < MAX_SPEED, `${hz} Hz：判定帧以外关节都不快过 ${MAX_SPEED} m/s（最快 ${worst.v.toFixed(2)}，${worst.at}）`)
      t.expect(jerk.v < MAX_JERK * (hz < 45 ? 1.6 : 1), `${hz} Hz：判定帧以外没有突变（速度一帧最多变 ${jerk.v.toFixed(2)} m/s，${jerk.at}）`)
    }
  }

  // ── C：两招接着出 ──
  if (on('C')) {
    const w = (id) => contactWindow(moves, id)
    const cw = (id) => chargedWindow(moves, id)
    const end = (id) => moves[id].windupMs + moves[id].activeMs
    const CHAINS = [
      ['点 → 撇 → 捺（打中就接）', [['dian', {}, end('dian'), w('dian')], ['pie', {}, end('pie'), w('pie')], ['na', {}, -1, w('na')]]],
      ['点 → 撇 → 捺（收招里接）', [['dian', {}, end('dian') + 150, w('dian')], ['pie', {}, end('pie') + 150, w('pie')], ['na', {}, -1, w('na')]]],
      // 重笔：蓄够 300 松手出竖；墨够时蓄到横的前摇（900）当场出横；actionT 0 就是判定
      ['蓄 300 就松手 → 竖', [['heavy.charge', { ms: 3000 }, 300, null], ['heavy.shu', {}, -1, cw('heavy.shu')]]],
      ['蓄 700 松手 → 竖', [['heavy.charge', { ms: 3000 }, 700, null], ['heavy.shu', {}, -1, cw('heavy.shu')]]],
      ['接 → 挡', [['parry', {}, 150, w('parry')], ['guard', { guard: 600 }, -1, null]]],
      ['挡 → 伞被打翻', [['guard', { guard: 2000 }, 400, null], ['guard.break', {}, -1, w('guard.break')]]],
      ['点的前摇里挨打', [['dian', {}, 60, w('dian')], ['hurt.light', {}, -1, w('hurt.light')]]],
      ['捺 → 让（取消）', [['na', {}, end('na'), w('na')], ['dodge', {}, -1, w('dodge')]]],
      ['重竖中挨重击', [['heavy.charge', { ms: 3000 }, 400, null], ['heavy.shu', {}, 80, cw('heavy.shu')], ['hurt.heavy', {}, -1, w('hurt.heavy')]]],
      ['让 → 点', [['dodge', {}, 300, w('dodge')], ['dian', {}, -1, w('dian')]]],
      ['扇 → 接', [['fan', {}, 300, w('fan')], ['parry', {}, -1, w('parry')]]],
      ['挨重击 → 落白', [['hurt.heavy', {}, 200, w('hurt.heavy')], ['fall', { ms: 1500 }, -1, null]]],
      // 挡住的那一下：伞立刻撑满、人被顶回去（顿 140 里停在最深处）。挡住那一刻本来就是“出手”的一帧，判定窗从那一刻起算
      ['接住（顿）', [['parry', {}, -1, [0, 150], { at: 20, ev: 'combat:parry', hold: 140 }]]],
      ['挡住一下', [['guard', { guard: 900 }, -1, [300, 300 + 40], { at: 300, ev: 'combat:guard', hold: 0 }]]],
      // 墨够：蓄到 680 起拧成横的架子，900 当场出横（横的起手就是拧好的架子）
      ['蓄满 → 横（墨够，900 当场出）', [['heavy.charge', { ms: 3000 }, moves['heavy.heng'].windupMs, null], ['heavy.heng', {}, -1, cw('heavy.heng')]], 'ink'],
      // 墨够、已经开始拧横的架子，没蓄满就松手：出竖
      ['拧到一半松手 → 竖', [['heavy.charge', { ms: 3000 }, 800, null], ['heavy.shu', {}, -1, cw('heavy.shu')]], 'ink'],
    ]
    for (const hz of [60, 30, 144]) {
      let worst = { v: 0, at: '' }
      let jerk = { v: 0, at: '' }
      for (const [name, segs, need] of CHAINS) {
        const ink = need === 'ink' ? 'game.player.state.inkUnlocked = true; game.player.state.ink = 100;' : ''
        const r = JSON.parse(
          await t.eval(
            `window.__ca.reset(); ${ink} const r = window.__ca.run(${JSON.stringify(segs)}, ${hz}); game.player.state.inkUnlocked = false; game.player.state.ink = 0; return JSON.stringify(r)`,
          ),
        )
        if (hz === 60 || verbose)
          console.log(`  ${hz}Hz ${name.padEnd(14, '　')} 换招那几帧最快 ${r.sw.toFixed(2).padStart(5)} m/s（${r.swAt}）  全程判定外最快 ${r.worst.toFixed(2)}（关节 ${r.wj}，${r.wAt}）  突变 ${r.jerk.toFixed(2)}（关节 ${r.jj}，${r.jAt}）`)
        if (r.worst > worst.v) worst = { v: r.worst, at: `${name} ${r.wAt}` }
        if (r.jerk > jerk.v) jerk = { v: r.jerk, at: `${name} ${r.jAt}` }
      }
      t.expect(worst.v < MAX_SPEED, `${hz} Hz 连着出：判定帧以外关节不快过 ${MAX_SPEED} m/s（最快 ${worst.v.toFixed(2)}，${worst.at}）`)
      t.expect(jerk.v < MAX_JERK * (hz < 45 ? 1.6 : 1), `${hz} Hz 连着出：换招没有突变（${jerk.v.toFixed(2)}，${jerk.at}）`)
    }
  }

  // ── D：锁定横移、后退，脚不滑 ──
  if (on('D')) {
    const CASES = [
      ['不锁定·往前走', false, 0, -1, 1.8],
      ['不锁定·往前跑', false, 0, -1, 4.2],
      ['不锁定·横着挪（改之前的样子）', false, 1, 0, 1.8],
      ['锁定·往右', true, 1, 0, 1.8],
      ['锁定·往左', true, -1, 0, 1.8],
      ['锁定·后退', true, 0, 1, 1.6],
      ['锁定·右后', true, 0.7, 0.7, 1.8],
      ['锁定·左前', true, -0.7, -0.7, 2.2],
      ['锁定·往右跑', true, 1, 0, 3.6],
    ]
    for (const hz of [60, 30, 144]) {
      // 不锁定往前走、往前跑：现有步态自己的样子，当参照（脚跟落地那一下擦着地面，最大值主要是它）
      const ref = {}
      for (const [name, locked, mx, mz, v] of CASES) {
        const r = JSON.parse(
          await t.eval(`
          const ca = window.__ca
          ca.reset()
          const s = game.player.state
          game.combat.lock = ${locked} ? (game.combat.list[0] ?? { id: 'probe' }) : null
          const dt = 1 / ${hz}
          const l = Math.hypot(${mx}, ${mz})
          const ux = ${mx} / l, uz = ${mz} / l
          const ground = s.position.y
          // 每一点每一帧：[贴地, x, z]
          const track = [[], [], [], []]
          for (let i = 0; i < ${hz} * ${hz < 45 ? 8 : 4}; i++) {
            const T = i * dt
            const vv = ${v} * Math.min(1, T / 0.3)
            s.velocity.set(ux * vv, 0, uz * vv)
            s.speed = vv
            s.position.x += s.velocity.x * dt
            s.position.z += s.velocity.z * dt
            s.gait += vv > 0.2 ? (vv * dt) / (1.0 + 0.23 * vv) : 0
            game.step(dt)
            if (T <= 0.8) continue
            const p = lb.animProbe()
            // 承重的那一点：四点里最低的（另一只脚擦着地面迈过去时不算它）
            let lo = 0
            for (let k = 1; k < 4; k++) if (p.soles[k][1] < p.soles[lo][1]) lo = k
            for (let k = 0; k < 4; k++) {
              const f = p.soles[k]
              const low = f[1] - ground < 0.003
              // 同一只脚的另一点也算（脚放平时两点一样低）
              const support = (k >> 1) === (lo >> 1)
              track[k].push([low && support, f[0], f[2]])
            }
          }
          // 鞋底的脚跟、前掌：承重的那只脚贴着地（离地 3 mm 以内）的那一点不该在地上滑。
          // 只量一段贴地里头的帧（前一帧、后一帧也贴地）：刚落下、刚抬起那一帧是迈步擦过地面，不算踩地
          const slides = []
          let n = 0
          for (const tr of track) {
            for (let i = 1; i + 1 < tr.length; i++) {
              if (!(tr[i - 1][0] && tr[i][0] && tr[i + 1][0])) continue
              slides.push(Math.hypot(tr[i][1] - tr[i - 1][1], tr[i][2] - tr[i - 1][2]) * ${hz})
              n++
            }
          }
          game.combat.lock = null
          s.velocity.set(0, 0, 0); s.speed = 0
          slides.sort((a, b) => a - b)
          const q = (p) => slides.length ? slides[Math.min(slides.length - 1, Math.floor(p * slides.length))] : 0
          return JSON.stringify({ n, mean: slides.reduce((a, b) => a + b, 0) / Math.max(1, slides.length), med: q(0.5), p90: q(0.9), max: q(1) })
        `),
        )
        if (hz === 60 || verbose)
          console.log(`  ${hz}Hz ${name.padEnd(16, '　')} ${v} m/s：踩地的脚滑 中位 ${r.med.toFixed(3)}  平均 ${r.mean.toFixed(3)}  90% ${r.p90.toFixed(3)}  最大 ${r.max.toFixed(3)} m/s（${r.n} 帧）`)
        if (!locked && mx === 0) ref[v < 3 ? 'walk' : 'run'] = r
        if (locked) {
          const rf = ref[v < 3 ? 'walk' : 'run']
          const ok = r.n >= 5 && r.med < SLIDE_MED && r.mean <= Math.max(0.15, rf.mean * 1.1) && r.max <= Math.max(0.35, rf.max * 1.25)
          t.expect(
            ok,
            `${hz} Hz ${name}：踩地的脚不滑（${r.n} 帧，中位 ${r.med.toFixed(3)}、平均 ${r.mean.toFixed(3)}、最大 ${r.max.toFixed(2)} m/s；不锁定往前${v < 3 ? '走' : '跑'}：平均 ${rf.mean.toFixed(3)}、最大 ${rf.max.toFixed(2)}）`,
          )
        }
      }
    }
  }

  // ── E：笔 ──
  if (on('E')) {
    // 拿在手里：笔尖离手的距离不变（笔没有在手里滑），手里那支看得见
    const r = JSON.parse(
      await t.eval(`
      const ca = window.__ca
      ca.reset()
      const s = game.player.state
      let dmin = 9, dmax = 0, hidden = 0, n = 0
      for (const id of ['dian', 'pie', 'na', 'heavy.shu', 'heavy.heng', 'dianhua', 'plunge']) {
        lb.animAct(id)
        for (let i = 0; i < 120 && s.action; i++) {
          game.step(1 / 60)
          const p = lb.animProbe()
          if (p.amount < 0.999) continue
          const d = Math.hypot(p.tip[0] - p.hand[0], p.tip[1] - p.hand[1], p.tip[2] - p.hand[2])
          const b = Math.hypot(p.brush[0] - p.hand[0], p.brush[1] - p.hand[1], p.brush[2] - p.hand[2])
          dmin = Math.min(dmin, d); dmax = Math.max(dmax, d)
          if (!p.handVisible || b > 0.12) hidden++
          n++
        }
      }
      return JSON.stringify({ dmin, dmax, hidden, n })
    `),
    )
    console.log(`  出招时笔尖离掌心 ${r.dmin.toFixed(3)}–${r.dmax.toFixed(3)} m（${r.n} 帧）`)
    t.expect(r.n > 200 && r.dmax - r.dmin < 0.005 && r.hidden === 0, `出招时笔一直在手里、笔尖跟着手（差 ${((r.dmax - r.dmin) * 1000).toFixed(1)} mm）`)

    // 进战拔笔、脱战 10 秒收笔
    const e = JSON.parse(
      await t.eval(`
      const ca = window.__ca
      ca.reset()
      const s = game.player.state
      const log = {}
      // 先收好（演武场一开就在交战，先脱战）
      game.combat.setEngaged(null)
      lb.animAct('sheathe')
      for (let i = 0; i < 60; i++) game.step(1 / 60)
      log.start = lb.animProbe()
      // 每一帧：手里、腰上至少有一支看得见；笔离开腰（amount > 0.02）时腰上那支藏着（不出现两支）
      log.none = 0
      log.twice = 0
      const look = (p) => {
        if (!p.handVisible && p.waistVisible === false) log.none++
        if (p.handVisible && p.amount > 0.02 && p.waistVisible === true) log.twice++
      }
      game.combat.setEngaged('anim-test')
      let drawnAt = -1
      for (let i = 0; i < 90; i++) { game.step(1 / 60); const p = lb.animProbe(); look(p); if (drawnAt < 0 && p.amount >= 0.999) drawnAt = i / 60 }
      log.drawnAt = drawnAt
      log.engaged = lb.animProbe()
      game.combat.setEngaged(null)
      let sheathedAt = -1
      // 收笔的路上：笔（笔管中点）离身子的竖轴最近多少
      let minR = 9
      const P = new s.position.constructor()
      for (let i = 0; i < 60 * 12; i++) {
        game.step(1 / 60)
        const p = lb.animProbe()
        look(p)
        if (p.amount > 0.001 && p.amount < 0.999) {
          const x = p.brush[0] - s.position.x, z = p.brush[2] - s.position.z, y = p.brush[1] - s.position.y
          if (y > 0.5 && y < 1.4) minR = Math.min(minR, Math.hypot(x, z))
        }
        if (sheathedAt < 0 && !p.drawn) sheathedAt = i / 60
      }
      log.sheathedAt = sheathedAt
      log.minR = minR
      log.end = lb.animProbe()
      return JSON.stringify(log)
    `),
    )
    console.log(`  进战 ${e.drawnAt.toFixed(2)} s 拔好；脱战后 ${e.sheathedAt.toFixed(2)} s 收好；拔收路上笔离身子竖轴最近 ${e.minR.toFixed(3)} m`)
    t.expect(!e.start.drawn && !e.start.handVisible && e.start.waistVisible !== false, '收着时：手里那支藏起，腰上那支在')
    t.expect(e.drawnAt > 0.3 && e.drawnAt < 0.7 && e.engaged.drawn && e.engaged.handVisible, `进战就拔笔（${e.drawnAt.toFixed(2)} s 拔好）`)
    t.expect(e.sheathedAt > 10 && e.sheathedAt < 11, `脱战 10 秒后收笔（${e.sheathedAt.toFixed(2)} s 收好）`)
    t.expect(!e.end.drawn && !e.end.handVisible && e.end.waistVisible !== false, '收好以后：手里那支藏起，腰上那支在')
    t.expect(e.minR > 0.12, `拔、收的路上笔不钻进身子（离竖轴最近 ${e.minR.toFixed(3)} m）`)
    t.expect(e.none === 0 && e.twice === 0, `拔、收的每一帧都只有一支笔看得见（哪儿都没有 ${e.none} 帧，两支 ${e.twice} 帧）`)
    // 笔还没拿到（开场取笔以前，save.brush === false）：进战也不拔。擂台上笔总在手边，所以到外面（新存档、开场没走）去量；
    // 再给笔，同一处就该拔（这条检查能失败）
    await t.open('t=0.42')
    const own = JSON.parse(
      await t.eval(`
      const s = game.player.state
      lb.god(true)
      const out = { before: game.save.data.brush }
      game.combat.setEngaged('anim-test')
      for (let i = 0; i < 90; i++) game.step(1 / 60)
      out.unowned = lb.animProbe()
      game.combat.setEngaged(null)
      for (let i = 0; i < 30; i++) game.step(1 / 60)
      lb.strokes.giveBrush(true)
      game.save.data.brush = true
      game.combat.setEngaged('anim-test')
      for (let i = 0; i < 90; i++) game.step(1 / 60)
      out.owned = lb.animProbe()
      game.combat.setEngaged(null)
      return JSON.stringify(out)
    `),
    )
    t.expect(own.before === false && !own.unowned.drawn && !own.unowned.handVisible && own.owned.drawn, `笔还没拿到时进战不拔笔（拿到以后就拔：${own.owned.drawn}）`)
    await openStage(t)
    await t.eval(PAGE_LIB)
  }

  // ── F：帧率无关 ──
  // 拿 240 Hz 当“真的”轨迹（帧很密，插值误差小），30 / 60 / 144 Hz 每一帧的笔尖都该在它那时刻的位置上
  if (on('F')) {
    for (const id of ['dian', 'heavy.shu', 'na', 'dodge']) {
      const tracks = {}
      for (const hz of [240, 30, 60, 144]) {
        tracks[hz] = JSON.parse(
          await t.eval(`
          const ca = window.__ca
          ca.reset()
          const s = game.player.state
          const tr = []
          lb.animAct(${JSON.stringify(id)})
          for (let i = 0; i < ${hz} * 2 && s.action; i++) {
            game.step(1 / ${hz})
            if (s.action) tr.push([s.actionT, ...lb.animProbe().tipM])
          }
          lb.animAct(null)
          return JSON.stringify(tr)
        `),
        )
      }
      const ref = tracks[240]
      const sample = (tm) => {
        for (let i = 1; i < ref.length; i++) {
          if (ref[i][0] >= tm) {
            const a = ref[i - 1]
            const b = ref[i]
            const k = (tm - a[0]) / Math.max(1e-6, b[0] - a[0])
            return [1, 2, 3].map((j) => a[j] + (b[j] - a[j]) * k)
          }
        }
        return ref[ref.length - 1].slice(1)
      }
      let worst = 0
      let at = ''
      for (const hz of [30, 60, 144]) {
        for (const f of tracks[hz]) {
          if (f[0] < 1000 / 240 || f[0] > ref[ref.length - 1][0]) continue
          const p = sample(f[0])
          const d = Math.hypot(f[1] - p[0], f[2] - p[1], f[3] - p[2])
          if (d > worst) {
            worst = d
            at = `${hz} Hz @${Math.round(f[0])}`
          }
        }
      }
      t.expect(worst < 0.06, `${id}：30 / 60 / 144 Hz 每一帧的笔尖与 240 Hz 同一时刻差不过 6 cm（最多 ${(worst * 100).toFixed(1)} cm，${at}）`)
    }
  }

  // ── H：带着位移出招（招带着人走）──
  // 招式层（player/action.ts）：轻笔、扇前冲 L 米（前摇 + 判定里，速度从 2L/T 线性收到 0）；让 3.2 米（260 毫秒，同样的速度曲线）；
  // 受击被往后推（轻 2.5、重 6 米/秒，在全长的 0.6 里收到 0）；前摇里转向目标（30/秒）。这里照这几条直接写 state.position / velocity / yaw。
  // 量：脚锁着（踩实）的那几帧踝在世界里滑多快（应当是 0：够不着时才会被身子拽着走）；关节相对身子（模型空间）的速度、突变（判定窗外）
  if (on('H')) {
    const lunge = (L, id) => ({ kind: 'lunge', L, T: moves[id].windupMs + moves[id].activeMs })
    const CASES = [
      ['让（往前 3.2 米）', [['dodge', {}, -1, null]], { kind: 'lunge', L: 3.2, T: 260, dir: [0, -1] }],
      ['让（往右）', [['dodge', {}, -1, null]], { kind: 'lunge', L: 3.2, T: 260, dir: [1, 0] }],
      ['让（往后）', [['dodge', {}, -1, null]], { kind: 'lunge', L: 3.2, T: 260, dir: [0, 1] }],
      ['点（前冲 0.35）', [['dian', {}, -1, contactWindow(moves, 'dian')]], lunge(0.35, 'dian')],
      ['撇（前冲 0.4）', [['pie', {}, -1, contactWindow(moves, 'pie')]], lunge(0.4, 'pie')],
      ['捺（前冲 0.6）', [['na', {}, -1, contactWindow(moves, 'na')]], lunge(0.6, 'na')],
      ['点 → 撇 → 捺（边冲边接）', [['dian', {}, moves.dian.windupMs + moves.dian.activeMs, contactWindow(moves, 'dian')], ['pie', {}, moves.pie.windupMs + moves.pie.activeMs, contactWindow(moves, 'pie')], ['na', {}, -1, contactWindow(moves, 'na')]], { kind: 'lunge', L: 0.45, T: 200 }],
      ['点（前摇里转身 60°）', [['dian', {}, -1, contactWindow(moves, 'dian')]], { kind: 'turn', yaw: 60 * DEG, rate: 30, L: 0.35, T: 150 }],
      ['扇（前冲 0.2）', [['fan', {}, -1, contactWindow(moves, 'fan')]], lunge(0.2, 'fan')],
      ['受击·轻（被推开）', [['hurt.light', {}, -1, contactWindow(moves, 'hurt.light')]], { kind: 'push', v: 2.5, dur: 320 }],
      ['受击·重（被推开）', [['hurt.heavy', {}, -1, contactWindow(moves, 'hurt.heavy')]], { kind: 'push', v: 6, dur: 750 }],
    ]
    for (const hz of [60, 30, 144]) {
      let slip = { v: 0, at: '' }
      let worst = { v: 0, at: '' }
      let jerk = { v: 0, at: '' }
      let locks = 0
      for (const [name, segs, mv] of CASES) {
        const r = JSON.parse(await t.eval(`window.__ca.reset(); return JSON.stringify(window.__ca.run(${JSON.stringify(segs)}, ${hz}, 0.4, ${JSON.stringify(mv)}))`))
        if (hz === 60 || verbose)
          console.log(`  ${hz}Hz ${name.padEnd(14, '　')} 踩实的脚滑 ${r.slip.toFixed(3)} m/s（${r.slipAt}，锁着 ${r.locked} 帧）  相对身子最快 ${r.worst.toFixed(2)}（关节 ${r.wj}，${r.wAt}）  突变 ${r.jerk.toFixed(2)}（关节 ${r.jj}，${r.jAt}）`)
        if (r.slip > slip.v) slip = { v: r.slip, at: `${name} ${r.slipAt}` }
        if (r.worst > worst.v) worst = { v: r.worst, at: `${name} ${r.wAt}` }
        if (r.jerk > jerk.v) jerk = { v: r.jerk, at: `${name} ${r.jAt}` }
        locks += r.locked
      }
      t.expect(locks > 50 && slip.v < 0.3, `${hz} Hz 带着位移：踩实的脚不在地上滑（最快 ${slip.v.toFixed(3)} m/s，${slip.at}）`)
      t.expect(worst.v < MAX_SPEED, `${hz} Hz 带着位移：判定帧以外关节（相对身子）不快过 ${MAX_SPEED} m/s（最快 ${worst.v.toFixed(2)}，${worst.at}）`)
      t.expect(jerk.v < MAX_JERK * (hz < 45 ? 1.6 : 1), `${hz} Hz 带着位移：没有突变（${jerk.v.toFixed(2)}，${jerk.at}）`)
    }
  }

  // ── I：笔尖走判定弧的方向 ──
  if (on('I')) {
    const base = await t.eval(`return game.combat.moves.pie.arc.from > 0`)
    if (base) {
      console.log('  moves.ts 还是旧的弧：按现在的笔画方向 tune 过来再量')
      await t.eval(`const a = ${JSON.stringify(STROKE_ARCS)}; for (const id in a) game.combat.tune(id, { arc: a[id] })`)
    }
    const arcs = JSON.parse(await t.eval(`return JSON.stringify(Object.fromEntries(['dian', 'pie', 'na', 'heavy.shu', 'heavy.heng'].map((id) => [id, game.combat.moves[id].arc])))`))
    for (const id of ['dian', 'pie', 'na', 'heavy.heng', 'heavy.shu']) {
      const heavy = id.startsWith('heavy.')
      const segs = heavy ? [['heavy.charge', { ms: 3000 }, id === 'heavy.heng' ? moves[id].windupMs : 500, null], [id, {}, -1, null]] : [[id, {}, -1, null]]
      const win = heavy ? chargedWindow(moves, id) : contactWindow(moves, id)
      // 判定窗前一点到判定窗后一点：笔尖在模型空间里的方位角（左为正）、高度
      const r = JSON.parse(await t.eval(`
        window.__ca.reset()
        const s = game.player.state
        ${id === 'heavy.heng' ? 's.inkUnlocked = true; s.ink = 100' : ''}
        const segs = ${JSON.stringify(segs)}
        let k = 0
        lb.animAct(segs[0][0], segs[0][1])
        const path = []
        for (let i = 0; i < 400; i++) {
          if (segs[k][2] >= 0 && s.action === segs[k][0] && s.actionT >= segs[k][2] && k + 1 < segs.length) { k++; lb.animAct(segs[k][0], segs[k][1]) }
          game.step(1 / 120)
          if (k === segs.length - 1 && s.action === segs[k][0] && s.actionT >= ${win[0] - 15} && s.actionT <= ${win[1] + 40}) {
            const p = lb.animProbe().tipM
            path.push([Math.atan2(-p[0], -p[2]), p[1]])
          }
          if (!s.action) break
        }
        lb.animAct(null); s.inkUnlocked = false; s.ink = 0
        return JSON.stringify(path)`))
      const a = arcs[id]
      const first = r[0]
      const last = r[r.length - 1]
      // 一步一步累加（横扫得比半圈还多，首尾直接相减会绕到另一边）
      let d = 0
      for (let k = 1; k < r.length; k++) {
        const s = r[k][0] - r[k - 1][0]
        d += Math.atan2(Math.sin(s), Math.cos(s))
      }
      const span = a.to - a.from
      const dy = last[1] - first[1]
      const deg = (x) => Math.round((x * 180) / Math.PI)
      if (id === 'heavy.shu') {
        t.expect(r.length > 5 && dy < -0.6, `竖：笔尖从上往下劈（${first[1].toFixed(2)} → ${last[1].toFixed(2)} 米）`)
        continue
      }
      const okDir = Math.sign(d) === Math.sign(span) && Math.abs(d) >= 0.4 * Math.abs(span)
      const okY = Math.abs(a.y1 - a.y0) < 0.3 || Math.sign(dy) === Math.sign(a.y1 - a.y0)
      t.expect(r.length > 5 && okDir && okY, `${id}：笔尖顺着判定弧走（弧 ${deg(a.from)}° → ${deg(a.to)}°、${a.y0} → ${a.y1} 米；笔尖 ${deg(first[0])}° → ${deg(last[0])}°、${first[1].toFixed(2)} → ${last[1].toFixed(2)} 米）`)
    }
  }

  // ── G：posekit ──
  if (on('G')) {
    await t.open('lab=combat&t=0.42&pig=all&posekit=1')
    const g = JSON.parse(
      await t.eval(`
      const out = {}
      const pk = lb.posekit
      out.has = !!pk
      if (!pk) return JSON.stringify(out)
      out.loadErr = pk.load('pie')
      // 没改过时存出来的文本和磁盘上那份逐字一样（改一帧只差那一行）
      out.textUnchanged = pk.text()
      const orig = pk.get()
      out.keys = orig.keys.length
      // 选一帧，摆到那一刻，量手的位置
      const k = orig.keys.findIndex((x) => x.handR)
      const kt = orig.keys[k].t
      pk.time(kt)
      for (let i = 0; i < 10; i++) game.step(1 / 60)
      const before = lb.animProbe().hand
      const moved = orig.keys[k].handR.map((v, j) => v + [0.12, 0.1, -0.1][j])
      out.set = pk.set(k, 'handR', moved)
      for (let i = 0; i < 10; i++) game.step(1 / 60)
      const after = lb.animProbe().hand
      out.handMoved = Math.hypot(after[0] - before[0], after[1] - before[1], after[2] - before[2])
      // 存（不下载）：返回的文本就是改过的 clip
      const text = await pk.save(false)
      const saved = JSON.parse(text)
      out.savedHas = JSON.stringify(saved.keys[k].handR) === JSON.stringify(moved)
      out.savedSame = saved.keys.length === orig.keys.length && saved.id === 'pie'
      out.draft = (localStorage.getItem('liubai.posekit.pie') ?? '') === text
      // 坏的 JSON 不收
      out.badErr = pk.paste('{"id":"pie","keys":[]}')
      // 贴回原样
      out.pasteErr = pk.paste(JSON.stringify(orig))
      out.restored = JSON.stringify(pk.get().keys[k].handR) === JSON.stringify(orig.keys[k].handR)
      // 从磁盘重读
      pk.set(k, 'handR', moved)
      out.reloadErr = await pk.reload()
      out.reloaded = JSON.stringify(pk.get().keys[k].handR) === JSON.stringify(orig.keys[k].handR)
      localStorage.removeItem('liubai.posekit.pie')
      pk.close()
      return JSON.stringify(out)
    `),
    )
    if (verbose) console.log(g)
    t.expect(g.has && !g.loadErr && g.keys > 3, `posekit 读进 pie（${g.keys} 帧）`)
    t.expect(g.set && g.handMoved > 0.05, `posekit 改一帧，游戏里的手跟着动（${(g.handMoved * 100).toFixed(1)} cm）`)
    t.expect(g.savedHas && g.savedSame && g.draft, 'posekit 存出来的 JSON 就是改过的那份（草稿也存了）')
    const disk = readFileSync(new URL('../../src/player/avatar/clips/pie.json', import.meta.url), 'utf8')
    t.expect(g.textUnchanged === disk, 'posekit 没改过时存出来的文本和 clips/pie.json 逐字一样（存回去不会整份都变）')
    t.expect(typeof g.badErr === 'string' && g.badErr.length > 0, `posekit 不收坏的 clip（${g.badErr}）`)
    t.expect(!g.pasteErr && g.restored, 'posekit 贴回原样')
    t.expect(!g.reloadErr && g.reloaded, 'posekit 从磁盘重读')
  }
}
