// 布景的碰撞：石峰顶能站、侧面能爬；亭子能走进去、屋顶能落；九曲桥、溪桥走得过去（两头没有坎）；
// 树干挡人；颜料点跪的地方站得住；小舟能站。每项都检查：没被卡住、没被弹飞。
//
//   node tools/play.mjs tools/scenarios/props-colliders.mjs
//
// 关键点从场景里读（布景把它们挂在网格的 userData 上），不写死坐标。
import { open, r2 } from './move-lib.mjs'

export default async function (t) {
  await open(t, 't=0.45&pig=all')
  const data = await t.eval(`
    const sc = game.scene
    return {
      pillars: sc.getObjectByName('pillars').userData.tops,
      spots: sc.getObjectByName('buildings').userData.spots,
      sites: Object.values(sc.getObjectByName('pigment-sites').userData.spots).map((s) => ({ id: s.id, kneel: s.kneel.toArray() })),
    }
  `)

  // 放到某处（y 给定），朝 (dx,dz)，跑 sec 秒，返回轨迹的摘要
  const drop = (x, y, z, sec = 2) =>
    t.eval(`
      const mv = window.__mv
      lb.move(0, 0); for (const b of ['jump','sprint','drop']) lb.hold(b, false)
      lb.teleport(${x}, ${z}, ${y}, 0)
      const s = game.player.state; s.stamina = s.staminaMax; s.exhausted = false
      const tr = mv.run(${sec}, 60)
      const e = tr[tr.length - 1]
      return { x: e.x, y: e.y, z: e.z, g: e.g, move: e.move, maxUp: Math.max(...tr.map((p) => p.vy)), sp: e.sp, gh: game.world.heightAt(e.x, e.z) }
    `)

  // ── 石峰：顶上落下去站得住，不滑走；侧面走过去能抓住往上爬 ──
  let topsOk = 0
  for (const p of data.pillars) {
    const [x, y, z] = p.top
    const r = await drop(x, y + 1.5, z, 2.5)
    const off = Math.hypot(r.x - x, r.z - z)
    const ok = r.g && Math.abs(r.y - y) < 0.8 && off < Math.max(1, p.topR * 0.6) && r.maxUp < 3
    if (ok) topsOk++
    else t.expect(false, `${p.name} 顶：y ${r2(r.y)}（顶 ${r2(y)}），偏 ${r2(off)} 米，${r.move}`)
  }
  t.expect(topsOk === data.pillars.length, `石峰顶站得住：${topsOk}/${data.pillars.length}`)

  // 侧面：从底部外面朝轴心走，应当抓墙、往上爬
  let climbOk = 0
  for (const p of data.pillars) {
    const [bx, by, bz] = p.base
    const r = await t.eval(`
      const mv = window.__mv, W = game.world
      // 找一个干的、不太陡的落脚处
      let at = null
      for (let k = 0; k < 16 && !at; k++) {
        const a = k / 16 * Math.PI * 2
        const x = ${bx} + Math.cos(a) * (${p.baseR} + 3), z = ${bz} + Math.sin(a) * (${p.baseR} + 3)
        if (W.waterLevelAt(x, z) > W.heightAt(x, z) - 0.2) continue
        if (W.slopeAt(x, z) > 0.4) continue
        at = [x, z]
      }
      if (!at) return { skip: true }
      lb.teleport(at[0], at[1], undefined, 0)
      mv.face(${bx} - at[0], ${bz} - at[1])
      const s = game.player.state; s.stamina = s.staminaMax; s.exhausted = false
      mv.run(0.3, 60)
      lb.move(0, 1)
      const tr = mv.run(5, 60)
      lb.move(0, 0)
      const e = tr[tr.length - 1]
      return { climbed: tr.some((q) => q.move === 'climb'), rise: e.y - tr[0].y, move: e.move }
    `)
    if (r.skip) continue
    if (r.climbed && r.rise > 2) climbOk++
    else t.expect(false, `${p.name} 侧面：攀爬=${r.climbed}，升高 ${r2(r.rise)} 米，最后 ${r.move}`)
  }
  t.expect(climbOk >= data.pillars.length - 1, `石峰侧面能爬：${climbOk}/${data.pillars.length}`)

  // ── 亭子：落到台面上；从开口走出去，下台阶到地面 ──
  for (const id of ['lake-pavilion', 'mid-pavilion', 'view-pavilion']) {
    const s = data.spots[id]
    const [x, y, z] = s.floor
    const r = await drop(x, y + 0.4, z)
    t.expect(r.g && Math.abs(r.y - y) < 0.15, `${id} 台面：站在 ${r2(r.y)}（台面 ${r2(y)}）`)
    const [ex, ey, ez] = s.exits[0]
    const w = await t.eval(`
      const mv = window.__mv
      mv.face(${ex} - ${x}, ${ez} - ${z})
      lb.move(0, 1)
      let best = 1e9, n = 0, minSp = 1e9, up = 0, y = 0
      while (n < 240) {
        const q = mv.run(1 / 60, 60)[0]
        n++
        const d = Math.hypot(q.x - ${ex}, q.z - ${ez})
        if (n > 30) minSp = Math.min(minSp, q.sp)
        up = Math.max(up, q.vy)
        if (d < best) { best = d; y = q.y }
        if (d < 0.5) break
      }
      lb.move(0, 0)
      return { d: best, y, minSp, up, sec: n / 60 }
    `)
    t.expect(w.d < 0.8 && w.minSp > 1 && w.up < 4.5, `${id} 走出开口下台阶：${r2(w.sec)} 秒走到离出口 ${r2(w.d)} 米处，最慢 ${r2(w.minSp)} m/s，y ${r2(w.y)}（地面 ${r2(ey)}）`)
    // 屋顶：落在屋面上（不穿过去）
    const [rx, ry, rz] = s.roof
    const q = await drop(rx, ry + 2, rz, 1.5)
    if (s.slideRoof && s.slideRoof[0]) {
      // 湖心亭的屋面是瓦垄，站不住：落上去顺着沟滑下檐口（见 boat-pavilion.mjs）
      t.expect(q.y < ry - 1.2 && q.maxUp < 3, `${id} 屋顶：落上去滑下来了，停在 ${r2(q.y)}（屋面约 ${r2(ry)}），${q.move}`)
    } else t.expect(q.y > ry - 1.2 && q.maxUp < 3, `${id} 屋顶：落在 ${r2(q.y)}（屋面约 ${r2(ry)}），${q.move}`)
  }

  // ── 茅屋：屋顶落得住；门口站得住 ──
  for (const id of ['home', 'fisher-hut', 'bamboo-hut']) {
    const s = data.spots[id]
    if (!s) continue
    const [rx, ry, rz] = s.roof
    const q = await drop(rx, ry + 2, rz, 1.5)
    // 草顶陡（~50°），站不住就顺坡滑下去，落到地上也算对：只要不卡在半空、不被弹起
    const onRoof = q.y > ry - 1.2 || (q.g && q.y - q.gh > 1.5)
    const onGround = q.g && q.y - q.gh < 0.6
    t.expect((onRoof || onGround) && q.maxUp < 3, `${id} 草顶：${onRoof ? '站在屋面' : '滑到地上'} y ${r2(q.y)}（屋面约 ${r2(ry)}，地面 ${r2(q.gh)}），${q.move}`)
    const [dx, dy, dz] = s.door
    const d = await drop(dx, dy + 1, dz, 1.2)
    t.expect(d.g && d.maxUp < 3, `${id} 门口：站在 ${r2(d.y)}`)
  }

  // ── 桥：沿着桥面中线走过去，一路不掉、不卡 ──
  for (const id of ['zigzag-bridge', 'stream-bridge']) {
    const path = data.spots[id].path
    const r = await t.eval(`
      const mv = window.__mv
      const path = ${JSON.stringify(path)}
      lb.teleport(path[0][0], path[0][2], path[0][1] + 0.6, 0)
      const s = game.player.state; s.stamina = s.staminaMax
      mv.run(0.5, 60)
      let i = 1, steps = 0, minDeck = 1e9, stuck = 0, maxUp = 0, wet = 0
      lb.move(0, 1)
      while (i < path.length && steps < 60 * 40) {
        const p = game.player.state.position
        const tx = path[i][0], tz = path[i][2]
        if (Math.hypot(tx - p.x, tz - p.z) < 0.7) { i++; continue }
        mv.face(tx - p.x, tz - p.z)
        const q = mv.run(1 / 60, 60)[0]
        steps++
        // 当前段上桥面的高度（线性插值）
        const a = path[i - 1], b = path[i]
        const L = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1
        const u = Math.max(0, Math.min(1, ((q.x - a[0]) * (b[0] - a[0]) + (q.z - a[2]) * (b[2] - a[2])) / (L * L)))
        const deckY = a[1] + (b[1] - a[1]) * u
        minDeck = Math.min(minDeck, q.y - deckY)
        if (q.sp < 0.5 && steps > 30) stuck++
        maxUp = Math.max(maxUp, q.vy)
        if (q.wd > 0.05) wet++
      }
      lb.move(0, 0)
      return { reached: i >= path.length, steps, minDeck, stuck, maxUp, wet }
    `)
    t.expect(r.reached && r.minDeck > -0.25 && r.stuck < 20 && r.wet === 0, `${id}：走完=${r.reached}（${r2(r.steps / 60)} 秒），最低离桥面 ${r2(r.minDeck)} 米，卡顿 ${r.stuck} 帧，落水 ${r.wet} 帧，最大上冲 ${r2(r.maxUp)} m/s`)
  }

  // ── 树干：朝卷首那棵松（斜着长）齐腰高的那段干走过去：被挡住（或翻上斜干），不被弹起 ──
  {
    const r = await t.eval(`
      const mv = window.__mv, W = game.world
      const home = W.layout.landmarks.find((l) => l.id === 'home')
      const tx = Number(home.data.pineX), tz = Number(home.data.pineZ)
      const tr0 = game.scene.getObjectByName('pine-heroes').userData.trunks.find((q) => Math.hypot(q[0] - tx, q[2] - tz) < 0.1)
      const mx = tr0[5], mz = tr0[6]
      // 从干的反方向（背着斜的那边）走过去
      let dx = tx - mx, dz = tz - mz
      const L = Math.hypot(dx, dz) || 1
      dx /= L; dz /= L
      lb.teleport(mx + dx * 4, mz + dz * 4, undefined, 0)
      mv.face(-dx, -dz)
      const s = game.player.state; s.stamina = s.staminaMax
      mv.run(0.3, 60)
      lb.move(0, 1)
      const a = mv.run(2, 60)
      lb.move(0, 0)
      const seq = []
      for (const q of a) if (seq[seq.length - 1] !== q.move) seq.push(q.move)
      // 沿行进方向走过干多远（负 = 没过干）
      const pass = Math.max(...a.map((q) => (q.x - mx) * -dx + (q.z - mz) * -dz))
      return { pass, seq: seq.join('>'), up: Math.max(...a.filter((q) => q.move === 'air' || q.move === 'ground').map((q) => q.vy)) }
    `)
    t.expect(r.pass < 0.3 || r.seq.includes('climb') || r.seq.includes('mantle'), `卷首松（斜干）：挡住或翻上去（越过干 ${r2(r.pass)} 米）；${r.seq}`)
    t.expect(r.up < 6, `卷首松：不被弹起（${r2(r.up)} m/s）`)
  }

  // 林子里一棵直的松：走过去抓住、往上爬
  {
    const r = await t.eval(`
      const mv = window.__mv, W = game.world
      const trunks = game.scene.getObjectByName('pine-heroes').userData.trunks
      // 挑一棵：平地上、干的、高过 7 米、离开别的树
      let pick = null
      for (const [x, y, z, r, h] of trunks) {
        if (h < 7 || Math.abs(W.heightAt(x, z) - y) > 0.5 || W.waterLevelAt(x, z) > y - 0.3) continue
        let flat = true
        for (let d = -1; d <= 4; d += 0.5) if (W.slopeAt(x + d, z) > 0.12 || Math.abs(W.heightAt(x + d, z) - y) > 0.8) flat = false
        if (!flat) continue
        if (trunks.some((o) => o[0] !== x && Math.hypot(o[0] - x, o[2] - z) < 5)) continue
        pick = [x, y, z, h]; break
      }
      if (!pick) return { skip: true }
      const [x, y, z] = pick
      lb.teleport(x + 3.5, z, undefined, 0)
      mv.face(-1, 0)
      const s = game.player.state; s.stamina = s.staminaMax
      mv.run(0.3, 60)
      lb.move(0, 1)
      const a = mv.run(4, 60)
      lb.move(0, 0)
      const seq = []
      for (const q of a) if (seq[seq.length - 1] !== q.move) seq.push(q.move)
      const e = a[a.length - 1]
      // 只看抓上去之前：翻过树干顶以后一直往前推，会从另一边下来，那不算“没挡住”
      const k = a.findIndex((q) => q.move === 'climb')
      const before = k < 0 ? a : a.slice(0, k)
      return { pick, minX: Math.min(...before.filter((q) => q.y < y + 0.5).map((q) => q.x)) - x, rise: Math.max(...a.map((q) => q.y)) - a[0].y, seq: seq.join('>'), up: Math.max(...a.filter((q) => q.move === 'air' || q.move === 'ground').map((q) => q.vy)) }
    `)
    if (!r.skip) t.expect(r.minX > 0 && r.seq.includes('climb') && r.up < 6, `林中直松（高 ${r2(r.pick[3])} 米）：地面上挡住（离根 ${r2(r.minX)} 米），抓住往上爬了 ${r2(r.rise)} 米，到枝杈处翻上去；${r.seq}`)
  }

  // ── 颜料点：跪的地方站得住 ──
  for (const sp of data.sites) {
    const [x, y, z] = sp.kneel
    const r = await drop(x, y + 0.8, z, 1.5)
    t.expect(r.g && Math.abs(r.y - y) < 0.3 && Math.hypot(r.x - x, r.z - z) < 0.6, `${sp.id} 跪处：站在 ${r2(r.y)}（${r2(y)}），偏 ${r2(Math.hypot(r.x - x, r.z - z))} 米`)
  }

  // ── 小舟：现在是能撑的船（game/boat.ts），没有静态碰撞体：落下去是落进船边的水里，
  //    游上来按 E 登舟（见 boat-cross.mjs）。这里只看落下去没有被卡住、弹飞 ──
  {
    const [x, y, z] = data.spots.boat.pos
    const r = await drop(x, y + 1.5, z, 1.5)
    t.expect(r.maxUp < 3, `小舟：落下去没被弹飞，停在 ${r2(r.y)}（船面约 ${r2(y)}），${r.move}`)
  }
}
