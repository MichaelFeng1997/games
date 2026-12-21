// 战斗镜头：锁定、换目标、自动解锁、贴墙、震屏、过场让路、入画。全在擂台（?lab=combat）里。
//
//   node tools/play.mjs tools/scenarios/combat-camera.mjs [--hz 30,60,144] [--only circle,press,blend,switch,wall,release,shake,override,engage]
//
// 逐帧（按给定帧率推进）记镜头位置、视线方向、人和目标在画面里的位置，量：
//   · pull3：三帧里离胸口的距离最多缩短多少米（camera-jerk 的阈值：< 1 米）；
//   · verify：这一帧的位移（转角）与前后两帧平均的差，相对整段典型值的倍数（camera-jerk 的阈值：< 1.5×，
//     帧率不同典型值也不同，30 Hz 下放宽到 2×）；
//   · 双框：人（脚、头）和目标（锁定点）都在画框里（|NDC| < 0.97）；
//   · 镜头离擂台面 ≥ 0.3 米，镜头到胸口之间没有遮挡（move-camera 的 minAbove、minClear）。
import { LAB, openLab, run, spawn } from './combat-lib.mjs'

const r2 = (x) => Math.round(x * 100) / 100
const r3 = (x) => Math.round(x * 1000) / 1000

const PAGE = `
const cc = (window.__cc = {})
const V = game.camera.position.constructor
const cam = game.camera, S = game.player.state, rig = game.player.rig
const ndc = (p) => { const v = new V().copy(p).project(cam); return v }
const lockQ = rig.lock && rig.lock.q
/** 胸口到镜头之间有没有遮挡（1 = 没有，<1 = 挡在几成处） */
cc.clear = () => {
  if (!lockQ) return 1
  const p = S.position, c = cam.position
  const ox = p.x, oy = p.y + 1.2, oz = p.z
  const dx = c.x - ox, dy = c.y - oy, dz = c.z - oz, l = Math.hypot(dx, dy, dz)
  if (l < 1e-3) return 1
  const h = lockQ.raycast(ox, oy, oz, dx / l, dy / l, dz / l, l, false)
  return h ? Math.min(1, h / l) : 1
}
cc.find = (id) => game.combat.list.find((c) => c.id === id) || null
/** 推进 seconds 秒（每步 1/hz），每帧记一次；each(i) 在每帧之前调 */
cc.rec = (seconds, hz, each) => {
  const n = Math.max(1, Math.round(seconds * hz)), fr = []
  const fwd = new V()
  for (let i = 0; i < n; i++) {
    if (each) each(i)
    game.step(1 / hz)
    game.input.virtual.lookX = 0; game.input.virtual.lookY = 0
    const c = cam.position, p = S.position
    cam.getWorldDirection(fwd)
    const L = game.combat.lock
    const feet = ndc(new V(p.x, p.y + 0.05, p.z)), head = ndc(new V(p.x, p.y + 1.75, p.z)), knee = ndc(new V(p.x, p.y + 0.9, p.z))
    const tl = L ? ndc(L.lockPoint) : null
    fr.push({
      x: c.x, y: c.y, z: c.z, fx: fwd.x, fy: fwd.y, fz: fwd.z,
      d: Math.hypot(c.x - p.x, c.y - p.y - 1.2, c.z - p.z), above: c.y - ${LAB.y},
      lock: L ? L.id : null,
      inP: Math.max(Math.abs(feet.x), Math.abs(feet.y), Math.abs(head.x), Math.abs(head.y)),
      inU: Math.max(Math.abs(knee.x), Math.abs(knee.y), Math.abs(head.x), Math.abs(head.y)),
      inT: tl ? Math.max(Math.abs(tl.x), Math.abs(tl.y)) : 0,
      behind: tl ? tl.z > 1 : false,
      esc: rig.escYaw, yaw: rig.yaw, clear: cc.clear(),
    })
  }
  return fr
}
cc.sum = (fr, hz = 60) => {
  const med = (a) => { const b = a.slice().sort((u, v) => u - v); return b[b.length >> 1] }
  let pull3 = 0
  for (let i = 0; i + 3 < fr.length; i++) pull3 = Math.max(pull3, fr[i].d - fr[i + 3].d)
  const mv = [], turn = []
  for (let i = 1; i < fr.length; i++) {
    const a = fr[i - 1], b = fr[i]
    mv.push(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z))
    turn.push(Math.acos(Math.min(1, a.fx * b.fx + a.fy * b.fy + a.fz * b.fz)))
  }
  const typM = med(mv) + 1e-3, typT = med(turn) + 1e-4
  let verify = 0, what = ''
  for (let i = 1; i + 1 < mv.length; i++) {
    const em = Math.abs(mv[i] - (mv[i - 1] + mv[i + 1]) / 2) / typM, et = Math.abs(turn[i] - (turn[i - 1] + turn[i + 1]) / 2) / typT
    if (Math.max(em, et) > verify) { verify = Math.max(em, et); what = em > et ? '位移' : '转角' }
  }
  // 转速（弧度/秒）和它每帧变了多少（弧度/秒）：换目标时镜头是“推过去”的，不该有一下子的猛转
  let dRate = 0
  for (let i = 1; i < turn.length; i++) dRate = Math.max(dRate, Math.abs(turn[i] - turn[i - 1]) * hz)
  return {
    n: fr.length, pull3, verify, what, maxStep: Math.max(...mv), maxTurn: Math.max(...turn), rate: Math.max(...turn) * hz, dRate,
    esc: Math.max(...fr.map((f) => Math.abs(f.esc))),
    inP: Math.max(...fr.map((f) => f.inP)), inU: Math.max(...fr.map((f) => f.inU)), inT: Math.max(...fr.map((f) => f.inT)), behind: fr.some((f) => f.behind),
    minAbove: Math.min(...fr.map((f) => f.above)), minClear: Math.min(...fr.map((f) => f.clear)),
    dMin: Math.min(...fr.map((f) => f.d)), dMax: Math.max(...fr.map((f) => f.d)),
    locks: [...new Set(fr.map((f) => f.lock))],
  }
}
/** 场子收拾干净：放回出生点、清掉所有疵（擂台的木人留着）、解锁、AI 停 */
cc.reset = () => {
  lb.camFocus(null)
  for (const c of [...game.combat.list]) if (c.faction !== 'player' && c.kind !== 'dummy') lb.despawn?.(c.id)
  lb.ai(false)
  window.__cb.place(${LAB.spawn.x}, ${LAB.spawn.z})
}
return true
`

export default async function (t, args = {}) {
  const hzs = String(args.hz || '30,60,144').split(',').map(Number)
  const only = args.only ? new Set(String(args.only).split(',')) : null
  const want = (k) => !only || only.has(k)
  await openLab(t)
  await t.eval(PAGE)
  await t.eval(`lb.god(true); lb.ai(false); return true`)
  const hasDespawn = await t.eval(`return typeof lb.despawn === 'function'`)
  // 没有 despawn 就把旧的挪到场外很远（> 30 米，锁不上）
  const clear = async () => {
    await t.eval(`
      window.__cc.reset()
      ${hasDespawn ? '' : `for (const c of game.combat.list) if (c.faction !== 'player' && c.kind !== 'dummy') c.pos.set(200, ${LAB.y} - 50, 200)`}
      return true`)
  }
  const fmt = (s) => `pull3 ${r2(s.pull3)} 米，verify ${r2(s.verify)}×（${s.what}），单帧最多 ${r3(s.maxStep)} 米 / ${r3(s.maxTurn)} 弧度，人 ${r2(s.inP)}、目标 ${r2(s.inT)}（NDC），离地 ≥ ${r2(s.minAbove)}，遮挡 ${r3(s.minClear)}`
  const vLimit = (hz) => (hz <= 30 ? 2 : 1.5)

  // ── 1. 锁定一只墨滴，侧着跑一圈 ──
  if (want('circle')) {
    for (const hz of hzs) {
      await clear()
      const a = await spawn(t, 'modi', 7, -5)
      await t.eval(`window.__cb.place(7, 1); lb.ai(false); return true`)
      await run(t, 0.5, hz)
      const info = await t.eval(`return lb.camFocus('${a.id}')`)
      t.expect(info.target === a.id, `${hz} Hz 锁上 ${a.id}`)
      await run(t, 1.0, hz)
      // 侧着跑一整圈（逐帧累计人绕目标转过的角度），跑满一圈为止（最多 10 秒）
      const s = await t.eval(`
        const S = game.player.state, c = window.__cc.find('${a.id}')
        const ang = () => Math.atan2(S.position.x - c.pos.x, S.position.z - c.pos.z)
        let prev = ang(), turned = 0
        lb.move(1, 0)
        const f = window.__cc.rec(10, ${hz}, () => {
          const a = ang(); let d = a - prev; if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI
          turned += d; prev = a
          if (Math.abs(turned) >= 2 * Math.PI) lb.move(0, 0)
        })
        lb.move(0, 0)
        return { ...window.__cc.sum(f), turned }`)
      t.expect(s.locks.length === 1 && s.locks[0] === a.id && Math.abs(s.turned) >= 2 * Math.PI - 0.05, `${hz} Hz 绕着它跑了一整圈（${r2(Math.abs(s.turned))} 弧度），全程锁着（${s.locks.join(',')}）`)
      t.expect(s.pull3 < 1 && s.verify < vLimit(hz), `${hz} Hz 绕圈镜头平滑：${fmt(s)}`)
      t.expect(s.inP < 0.97 && s.inT < 0.97 && !s.behind, `${hz} Hz 绕圈双框：人和目标都在画里`)
      t.expect(s.minAbove > 0.3 && s.minClear > 0.98, `${hz} Hz 绕圈：镜头不贴地、视线无遮挡`)
    }
  }

  // ── 1b. 按锁定键挑目标：挑画面前方的（哪怕身后那只更近）；再按解开；目标没了换到近处的下一只，没有就解开；
  //        范围里没有疵时，锁定键照旧是回正。擂台正中的木人也能锁：都放在擂台一角，离它 14 米（接替的范围）以外，
  //        最后站到角上，离它 22 米（锁定的范围）以外 ──
  if (want('press')) {
    for (const hz of hzs) {
      await clear()
      const a = await spawn(t, 'modi', 14, 6)
      const b = await spawn(t, 'modi', 14, 19.5)
      await t.eval(`window.__cb.place(14, 14); lb.ai(false); return true`)
      await run(t, 0.5, hz)
      const press = `lb.hold('recenter', true); game.step(1 / ${hz}); lb.hold('recenter', false); game.step(1 / ${hz})`
      const r = await t.eval(`
        ${press}
        const first = lb.camLock().target
        ${press}
        const off = lb.camLock()
        ${press}
        const again = lb.camLock().target
        lb.despawn('${a.id}'); window.__cb.run(0.2, ${hz})
        const hand = lb.camLock()
        lb.despawn('${b.id}'); window.__cb.run(0.2, ${hz})
        const gone = lb.camLock()
        window.__cb.place(18.5, 18.5, 1, 0); window.__cb.run(0.5, ${hz})
        ${press}
        const rc = game.player.rig.recenter, none = lb.camLock().target
        // 等回正走完（不然它会带进下一轮，把镜头转走）
        window.__cb.run(0.8, ${hz})
        return { first, off, again, hand, gone, none, rc }`)
      t.expect(r.first === a.id && r.again === a.id, `${hz} Hz 按锁定键：锁前方 8 米那只（${r.first}），不锁身后 5.5 米那只`)
      t.expect(r.off.target === null && r.off.lastRelease === 'press', `${hz} Hz 锁着再按一下：解开（${r.off.lastRelease}）`)
      t.expect(r.hand.target === b.id && r.gone.target === null && r.gone.lastRelease === 'gone', `${hz} Hz 目标没了：换到近处那只（${r.hand.target}）；再没了就解开（${r.gone.lastRelease}）`)
      t.expect(r.none === null && r.rc > 0, `${hz} Hz 范围里没有疵：锁定键是回正（recenter ${r2(r.rc)}）`)
    }
  }

  // ── 1c. 锁上、换成大块头、解开：镜头的推拉是连续的（量从按下那一帧起，包括第一帧） ──
  //   以前锁定距离直接改 want，防穿的硬限制跟着 want 封顶：从墨猪（9 米）解开时一帧跳到 5 米
  if (want('blend')) {
    for (const hz of hzs) {
      await clear()
      const a = await spawn(t, 'modi', 3, -4)
      const m = await spawn(t, 'mozhu', -8, -8)
      await t.eval(`window.__cb.place(0, 6); lb.ai(false); return true`)
      await run(t, 2, hz)
      const r = await t.eval(`
        const cam = game.camera, S = game.player.state
        const d = () => Math.hypot(cam.position.x - S.position.x, cam.position.y - S.position.y - 1.2, cam.position.z - S.position.z)
        const seg = (id, sec) => {
          const ds = [d()]
          lb.camFocus(id)
          for (let i = 0; i < Math.round(sec * ${hz}); i++) { game.step(1 / ${hz}); ds.push(d()) }
          let v = 0, pull3 = 0
          for (let i = 1; i < ds.length; i++) v = Math.max(v, Math.abs(ds[i] - ds[i - 1]) * ${hz})
          for (let i = 0; i + 3 < ds.length; i++) pull3 = Math.max(pull3, ds[i] - ds[i + 3])
          return { from: ds[0], to: ds[ds.length - 1], v, pull3 }
        }
        return { lockIn: seg('${a.id}', 2.5), toBig: seg('${m.id}', 3), out: seg(null, 3) }`)
      for (const [k, name] of [['lockIn', '锁上小怪'], ['toBig', '换成墨猪'], ['out', '从墨猪解开']]) {
        const s = r[k]
        t.expect(s.v < 6.5 && s.pull3 < 1, `${hz} Hz ${name}：${r2(s.from)} → ${r2(s.to)} 米，推拉最快 ${r2(s.v)} 米/秒（< 6.5），三帧最多拉近 ${r2(s.pull3)} 米`)
      }
      t.expect(Math.abs(r.lockIn.to - 5) < 0.3 && r.toBig.to > 8.5 && r.out.to < r.toBig.to - 1, `${hz} Hz 距离到位：小怪 ${r2(r.lockIn.to)}、墨猪 ${r2(r.toBig.to)}、解开后 ${r2(r.out.to)}`)
    }
  }

  // ── 2. 换目标：甩一下镜头 ──
  if (want('switch')) {
    for (const hz of hzs) {
      await clear()
      // 擂台中间的木人也能锁：换目标的几只放在它右边，免得甩过去落到木人身上；c 在 b 的更右边（推着不放不该连换到它）
      const a = await spawn(t, 'modi', 7, -3)
      const b = await spawn(t, 'modi', 16, -3)
      await spawn(t, 'modi', 19, -2)
      await t.eval(`window.__cb.place(11, 5); lb.ai(false); return true`)
      await run(t, 0.5, hz)
      await t.eval(`lb.camFocus('${a.id}'); game.input.device = 'keyboard'; return true`)
      await run(t, 1.5, hz)
      const k = Math.max(1, Math.round(0.05 * hz))
      // 不该换的：鼠标轻轻一挪（0.09 弧度，默认灵敏度约 37 像素；手柄的阈值 0.075 在这里就会换）、慢慢拖（每秒 0.3 弧度，拖 1.5 秒）
      const quiet = await t.eval(`
        window.__cc.rec(0.6, ${hz}, (i) => { if (i < ${k}) game.input.virtual.lookX = ${0.09 / k} })
        const a1 = lb.camLock().target
        window.__cc.rec(1.5, ${hz}, () => { game.input.virtual.lookX = ${0.3 / hz} })
        window.__cc.rec(0.6, ${hz})
        return [a1, lb.camLock().target]`)
      t.expect(quiet[0] === a.id && quiet[1] === a.id, `${hz} Hz 鼠标轻轻一挪、慢慢拖：不换目标（${quiet.join('、')}）`)
      // 鼠标往右甩 0.2 弧度（默认灵敏度约 80 像素），摊在 0.05 秒里（帧率不同、甩的量相同）
      const s = await t.eval(`
        const f = window.__cc.rec(1.6, ${hz}, (i) => { if (i < ${k}) game.input.virtual.lookX = ${0.2 / k} })
        return window.__cc.sum(f, ${hz})`)
      const st = await t.eval(`return lb.camLock()`)
      t.expect(st.target === b.id, `${hz} Hz 鼠标甩一下换到右边那只（${st.target}，换过 ${st.switches} 次）`)
      // 换目标是有意的一转：不看 verify（镜头本来静止，任何转动相对“典型值”都是无穷大），看转速和转速的变化
      t.expect(s.pull3 < 1 && s.rate < 5 && s.dRate < 30 / Math.sqrt(hz), `${hz} Hz 换目标镜头平滑：最快 ${r2(s.rate)} 弧度/秒（< 5），转速每帧最多变 ${r2(s.dRate)} 弧度/秒（< ${r2(30 / Math.sqrt(hz))}）；${fmt(s)}`)
      const tail = await t.eval(`return window.__cc.sum(window.__cc.rec(0.6, ${hz}))`)
      t.expect(tail.inP < 0.97 && tail.inT < 0.97 && !tail.behind, `${hz} Hz 换完以后双框（人 ${r2(tail.inP)}、目标 ${r2(tail.inT)}）`)
      // 手柄：右摇杆往左推满 0.1 秒（每秒 2.6 弧度，和 input.ts 的 stickSpeed 一样）换回左边那只；推着不放不连换
      const pad = await t.eval(`
        game.input.device = 'gamepad'
        const m = Math.max(1, Math.round(0.1 * ${hz}))
        window.__cc.rec(1.2, ${hz}, (i) => { if (i < m) game.input.virtual.lookX = ${-2.6 / hz} })
        const back = lb.camLock().target, sw0 = lb.camLock().switches
        window.__cc.rec(1.5, ${hz}, () => { game.input.virtual.lookX = ${2.6 / hz} })
        const sw = lb.camLock().switches - sw0
        game.input.device = 'keyboard'
        return { back, sw, now: lb.camLock().target }`)
      t.expect(pad.back === a.id && pad.sw === 1 && pad.now === b.id, `${hz} Hz 手柄：右摇杆一推换回左边（${pad.back}）；往右推着不放只换一次（${pad.sw} 次，到 ${pad.now}）`)
    }
  }

  // ── 3. 背靠擂台的墙：锁定时 escape 不换向，只拉近、抬高 ──
  if (want('wall')) {
    const W = LAB.wall
    const face = W.z + W.t / 2
    const run1 = async (hz, locked, gap = 1.1) => {
      await clear()
      const a = await spawn(t, 'modi', W.x, face + 9)
      await t.eval(`window.__cb.place(${W.x + 0.6}, ${face + gap}, 0, 1); lb.ai(false); return true`)
      if (locked) await t.eval(`lb.camFocus('${a.id}'); return true`)
      else await t.eval(`lb.setCam(Math.PI + 0.45); return true`)
      await run(t, 0.3, hz)
      const f = await t.eval(`
        const fr = window.__cc.rec(2.5, ${hz})
        return { s: window.__cc.sum(fr, ${hz}), tail: window.__cc.sum(fr.slice(Math.round(1.5 * ${hz})), ${hz}), minZ: Math.min(...fr.map((x) => x.z)), lift: fr[fr.length - 1].y - game.player.state.position.y, dEnd: fr[fr.length - 1].d }`)
      return f
    }
    for (const hz of hzs) {
      // 背贴着墙（1.1 米）：退无可退，只要求不换向、不进墙、看得见人
      const L = await run1(hz, true)
      t.expect(L.s.locks.length === 1 && L.s.locks[0] !== null, `${hz} Hz 背靠墙（1.1 米）锁着`)
      t.expect(L.s.esc < 1e-3, `${hz} Hz 锁定时 escape 没有换向（它给的偏航最多 ${r3(L.s.esc)} 弧度）`)
      t.expect(L.minZ > face + 0.15 && L.s.minClear > 0.98, `${hz} Hz 镜头没进墙（z ≥ ${r2(L.minZ)}，墙面 ${face}），视线无遮挡（${r3(L.s.minClear)}）`)
      // 离墙 2.4 米：拉近、抬高，人和目标都在画里
      const M = await run1(hz, true, 2.4)
      t.expect(M.s.esc < 1e-3 && M.minZ > face + 0.15 && M.s.minClear > 0.98, `${hz} Hz 离墙 2.4 米：不换向（${r3(M.s.esc)}）、不进墙、视线无遮挡`)
      t.expect(M.dEnd < 4.6 && M.lift > 2.4, `${hz} Hz 离墙 2.4 米：拉近（离胸口 ${r2(M.dEnd)} 米，平时锁定 5 米）、抬高（镜头比脚高 ${r2(M.lift)} 米）`)
      // 贴墙抬高时故意让出脚（看到膝上），只量膝到头
      t.expect(M.tail.inU < 0.97 && M.tail.inT < 0.97, `${hz} Hz 离墙 2.4 米，摆好以后（1.5 秒起）也是双框（人膝到头 ${r2(M.tail.inU)}、目标 ${r2(M.tail.inT)}）`)
    }
    // 对照：不锁定时，同样的地方 escape 会换向（证明上面量得出“换向”）
    const F = await run1(60, false)
    t.expect(F.s.esc > 0.1, `对照：不锁定时 escape 会把镜头转开（最多 ${r3(F.s.esc)} 弧度）`)
  }

  // ── 4. 自动解锁：被挡 1.5 秒、离开 30 米 ──
  if (want('release')) {
    const W = LAB.wall
    for (const hz of hzs) {
      await clear()
      // 擂台只到 z = -20：墙后（z < ${W.z - W.t / 2}）还有两米多
      const a = await spawn(t, 'modi', 12, W.z - 2)
      await t.eval(`window.__cb.place(${W.x}, ${W.z + 8}, 0, -1); lb.ai(false); return true`)
      await run(t, 0.3, hz)
      let st = await t.eval(`return lb.camFocus('${a.id}')`)
      await run(t, 0.5, hz)
      st = await t.eval(`return lb.camLock()`)
      t.expect(st.target === a.id && st.visible, `${hz} Hz 墙边那只看得见、锁上了`)
      // 挪到墙正后面
      await t.eval(`window.__cc.find('${a.id}').pos.set(${W.x}, ${LAB.y}, ${W.z - 2}); return true`)
      await run(t, 1.35, hz)
      st = await t.eval(`return lb.camLock()`)
      t.expect(st.target === a.id && !st.visible, `${hz} Hz 被墙挡住 1.35 秒：还锁着（看不见 ${r2(st.hiddenT)} 秒）`)
      await run(t, 0.3, hz)
      st = await t.eval(`return lb.camLock()`)
      t.expect(st.target === null && st.lastRelease === 'hidden', `${hz} Hz 挡满 1.5 秒自动解开（${st.lastRelease}）`)
      // 30 米
      await t.eval(`const c = window.__cc.find('${a.id}'); c.pos.set(${LAB.spawn.x + 6}, ${LAB.y}, ${LAB.spawn.z}); window.__cb.place(${LAB.spawn.x - 2}, ${LAB.spawn.z}, 1, 0); return true`)
      await run(t, 0.2, hz)
      await t.eval(`lb.camFocus('${a.id}'); return true`)
      await run(t, 0.2, hz)
      // 擂台只有 40 米见方：把人挪到另一头，再把它挪到台外 29 米、31 米处（悬空也行，只量距离）
      await t.eval(`window.__cc.find('${a.id}').pos.set(${LAB.spawn.x - 2 + 29}, ${LAB.y}, ${LAB.spawn.z}); return true`)
      await run(t, 0.2, hz)
      st = await t.eval(`return lb.camLock()`)
      t.expect(st.target === a.id, `${hz} Hz 29 米：还锁着（${st.target}）`)
      await t.eval(`window.__cc.find('${a.id}').pos.set(${LAB.spawn.x - 2 + 31}, ${LAB.y}, ${LAB.spawn.z}); return true`)
      await run(t, 0.1, hz)
      st = await t.eval(`return lb.camLock()`)
      t.expect(st.target === null && st.lastRelease === 'far', `${hz} Hz 离开 30 米自动解开（${st.lastRelease}）`)
    }
  }

  // ── 5. 震屏：只转不移；顿着也照样震（按真实时间） ──
  if (want('shake')) {
    for (const hz of hzs) {
      await clear()
      await run(t, 4, hz)
      const r = await t.eval(`
        const cam = game.camera, rig = game.player.rig
        const n = Math.round(0.6 * ${hz})
        // 先量一段不震的：镜头自己还在不在挪（挪的话下面的比较要扣掉）
        const pa = cam.position.clone()
        let drift = 0
        for (let i = 0; i < n; i++) { game.step(1 / ${hz}); drift = Math.max(drift, cam.position.distanceTo(pa)) }
        const p0 = cam.position.clone(), q0 = cam.quaternion.clone()
        lb.camShake(1)
        let dPos = 0, dRot = 0
        for (let i = 0; i < n; i++) {
          game.step(1 / ${hz})
          dPos = Math.max(dPos, cam.position.distanceTo(p0))
          dRot = Math.max(dRot, cam.quaternion.angleTo(q0))
        }
        const left = lb.camLock().trauma
        // 顿：人、镜头的跟随都停着，震照样走
        lb.camShake(1)
        game.pace.hold(160, 0)
        const p1 = cam.position.clone(), q1 = cam.quaternion.clone()
        let hPos = 0, hRot = 0
        const m = Math.max(1, Math.round(0.12 * ${hz}))
        for (let i = 0; i < m; i++) {
          game.step(1 / ${hz})
          hPos = Math.max(hPos, cam.position.distanceTo(p1))
          hRot = Math.max(hRot, cam.quaternion.angleTo(q1))
        }
        return { dPos, dRot, left, hPos, hRot, drift }`)
      t.expect(r.dPos <= r.drift + 1e-4 && r.dRot > 0.005, `${hz} Hz 震屏只转不移：位置最多动了 ${r.dPos.toExponential(1)} 米（不震时 ${r.drift.toExponential(1)}），转了 ${r3(r.dRot)} 弧度`)
      t.expect(r.left < 0.05, `${hz} Hz 0.6 秒后震完（剩 ${r3(r.left)}）`)
      t.expect(r.hPos < 1e-4 && r.hRot > 0.003, `${hz} Hz 顿着时也震（转了 ${r3(r.hRot)} 弧度），位置不动（${r.hPos.toExponential(1)} 米）`)
    }
  }

  // ── 6. 过场 rig.override：锁定让路，过场结束后回来 ──
  if (want('override')) {
    for (const hz of hzs) {
      await clear()
      const a = await spawn(t, 'modi', 3, -4)
      await t.eval(`window.__cb.place(0, 2); lb.ai(false); lb.camFocus('${a.id}'); return true`)
      await run(t, 1.5, hz)
      const d0 = await t.eval(`const c = game.camera.position, p = game.player.state.position; return Math.hypot(c.x - p.x, c.y - p.y - 1.2, c.z - p.z)`)
      const r = await t.eval(`
        const V = game.camera.position.constructor, rig = game.player.rig, cam = game.camera
        const view = { pos: new V(12, ${LAB.y} + 6, 12), target: new V(0, ${LAB.y} + 1, 0) }
        rig.override(view, 0)
        let off = 0
        // 过场里按锁定键：不该解开（也不该回正）
        lb.hold('recenter', true)
        for (let i = 0; i < Math.round(1.2 * ${hz}); i++) {
          game.step(1 / ${hz}); if (i === 1) lb.hold('recenter', false)
          off = Math.max(off, cam.position.distanceTo(view.pos))
        }
        lb.hold('recenter', false)
        const during = lb.camLock()
        rig.override(null, 0.8)
        const fr = window.__cc.rec(2.0, ${hz})
        const tail = window.__cc.sum(fr.slice(Math.round(1.4 * ${hz})))
        return { off, during, after: lb.camLock(), tail }`)
      t.expect(r.off < 1e-3, `${hz} Hz 过场里镜头就在过场机位上（最多偏 ${r.off.toExponential(1)} 米）`)
      t.expect(r.during.target === a.id, `${hz} Hz 过场里按锁定键不起作用，锁定还在（${r.during.target}）`)
      t.expect(r.after.target === a.id && Math.abs(r.tail.dMax - d0) < 0.4 && r.tail.inT < 0.97, `${hz} Hz 交还以后回到锁定的构图（距离 ${r2(r.tail.dMax)}，原来 ${r2(d0)}；目标 ${r2(r.tail.inT)}）`)
    }
  }

  // ── 7. 入画：交战、没锁定时镜头近一点（擂台本身就是交战中）；锁定比它更近 ──
  if (want('engage')) {
    await clear()
    const r = await t.eval(`
      const p = game.player.state.position, cam = game.camera
      window.__cc.rec(2.0, 60)
      const eng = Math.hypot(cam.position.x - p.x, cam.position.y - p.y - 1.2, cam.position.z - p.z)
      return { eng, engaged: !!game.combat.engaged, dist: game.player.rig.distance }`)
    t.expect(r.engaged && r.eng < r.dist * 0.9 && r.eng > r.dist * 0.7, `入画：交战没锁定时镜头离胸口 ${r2(r.eng)} 米（平时 ${r2(r.dist)} 米）`)
  }
}
