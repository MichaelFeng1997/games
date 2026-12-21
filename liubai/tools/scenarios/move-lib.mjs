// 移动手感测试的公共部分：往页面里装一组小工具（window.__mv），供 move-*.mjs 使用。
//
//   mv.events            事件流水（player:state / jump / land / climb:* / glide:* / water:* / respawn …）
//   mv.run(秒, hz, each)  逐步推进并记录每一步的状态，返回数组（不渲染）
//   mv.snap()            当前状态的快照
//   mv.flat() / mv.slope(a0,a1,len) / mv.cliff(minH) / mv.water(minDepth)   在地形上找测试地点
//   mv.face(dx,dz)       把镜头转到朝 (dx,dz) 方向（之后 move(0,1) 就是朝那边走）
//
// 地形还会再改，所以测试地点一律现找，不写死坐标。

export const PAGE = `
const W = game.world
const V3 = game.player.state.position.constructor
const tmp = new V3()
const mv = (window.__mv = { events: [], steps: [], edge: [] })
for (const name of ['player:state','player:jump','player:land','player:exhausted','player:respawn','climb:grab','climb:leap','glide:open','glide:close','water:enter','water:exit']) {
  game.events.on(name, (e) => {
    const rec = { t: +game.time.toFixed(3), name }
    if (e && e.from) { rec.from = e.from; rec.to = e.to }
    if (e && e.speed !== undefined) rec.speed = +e.speed.toFixed(2)
    mv.events.push(rec)
  })
}
game.events.on('player:step', (e) => mv.steps.push({ t: game.time, surface: e.surface, sprint: e.sprint }))
game.events.on('edge:near', (e) => mv.edge.push(e.amount))
mv.snap = () => {
  const s = game.player.state
  return { t: game.time, x: s.position.x, y: s.position.y, z: s.position.z, vx: s.velocity.x, vy: s.velocity.y, vz: s.velocity.z,
    move: s.move, st: s.stamina, sp: s.speed, yaw: s.yaw, glide: s.glide, wd: s.waterDepth, land: s.landing, mantle: s.mantle,
    gait: s.gait, ex: s.exhausted, tr: s.turnRate, cvx: s.climbVel.x, cvy: s.climbVel.y, cny: s.climbNormal.y, gny: s.groundNormal.y, g: s.grounded }
}
mv.run = (seconds, hz = 60, each) => {
  const n = Math.round(seconds * hz), out = []
  for (let i = 0; i < n; i++) {
    if (each) each(i, out)
    game.step(1 / hz)
    game.input.virtual.lookX = 0; game.input.virtual.lookY = 0
    out.push(mv.snap())
  }
  return out
}
mv.states = (from = 0) => mv.events.filter((e) => e.name === 'player:state' && e.t >= from).map((e) => e.from + '>' + e.to)
mv.ny = (x, z) => W.normalAt(x, z, tmp).y
mv.deg = (x, z) => Math.acos(mv.ny(x, z)) * 180 / Math.PI
mv.dry = (x, z) => W.waterLevelAt(x, z) === -Infinity
mv.face = (dx, dz) => { lb.setCam(Math.atan2(-dx, -dz)) }
mv.inside = (x, z, margin = 30) => Math.hypot(x, z) < W.layout.playRadius - margin
// 一块平地：半径 r 内坡度都小于 maxDeg，且是干的
mv.flat = (r = 10, maxDeg = 9) => {
  let best = null
  for (let z = -360; z <= 360; z += 8) for (let x = -360; x <= 360; x += 8) {
    if (!mv.inside(x, z, 60)) continue
    let worst = 0, ok = true
    for (let a = 0; a < 8 && ok; a++) for (let k = 0; k <= 2; k++) {
      const px = x + Math.cos(a * Math.PI / 4) * r * k / 2, pz = z + Math.sin(a * Math.PI / 4) * r * k / 2
      if (!mv.dry(px, pz) || W.heightAt(px, pz) < 1.5) { ok = false; break }
      worst = Math.max(worst, mv.deg(px, pz))
    }
    if (!ok || worst > maxDeg) continue
    if (!best || worst < best.worst) best = { x, z, y: W.heightAt(x, z), worst }
  }
  return best
}
// 一段坡：从 (x,z) 沿上坡方向走 len 米（往下 below 米也算），坡度始终在 [a0,a1] 度之间。返回坡脚和上坡方向。
mv.slope = (a0, a1, len = 8, below = 0) => {
  for (let z = -380; z <= 380; z += 4) for (let x = -380; x <= 380; x += 4) {
    if (!mv.inside(x, z, 50) || !mv.dry(x, z)) continue
    const d = mv.deg(x, z)
    if (d < a0 || d > a1) continue
    W.normalAt(x, z, tmp)
    const h = Math.hypot(tmp.x, tmp.z); if (h < 1e-3) continue
    const ux = -tmp.x / h, uz = -tmp.z / h
    let ok = true
    for (let s = -below; s <= len; s += 0.75) {
      const px = x + ux * s, pz = z + uz * s
      const dd = mv.deg(px, pz)
      if (dd < a0 || dd > a1 || !mv.dry(px, pz)) { ok = false; break }
    }
    if (ok) return { x, z, y: W.heightAt(x, z), ux, uz, deg: d }
  }
  return null
}
// 一面崖：从能站的坡脚出发，沿上坡方向至少升高 minH 米都陡于 minDeg。返回坡脚（能站的地方）和上坡方向、崖高。
mv.cliff = (minH = 20, minDeg = 52) => {
  let best = null
  for (let z = -380; z <= 380; z += 5) for (let x = -380; x <= 380; x += 5) {
    if (!mv.inside(x, z, 50) || !mv.dry(x, z)) continue
    if (mv.deg(x, z) > 40) continue
    // 四周找最陡的上坡方向
    for (let a = 0; a < 16; a++) {
      const ux = Math.cos(a * Math.PI / 8), uz = Math.sin(a * Math.PI / 8)
      if (mv.deg(x + ux * 3, z + uz * 3) < minDeg) continue
      let s = 1.5, y0 = W.heightAt(x + ux * s, z + uz * s), top = y0, ok = true
      while (s < 80) {
        const px = x + ux * s, pz = z + uz * s
        if (!mv.inside(px, pz, 30)) { ok = false; break }
        if (mv.deg(px, pz) < minDeg) break
        top = W.heightAt(px, pz); s += 0.75
      }
      const hgt = top - W.heightAt(x, z)
      if (ok && hgt >= minH && (!best || hgt > best.h)) best = { x, z, y: W.heightAt(x, z), ux, uz, h: hgt, run: s }
    }
  }
  return best
}
// 一面“干净”的崖壁：沿最陡的上坡方向至少升高 minH 米都陡于 minDeg，且朝向基本不变（不是沟底、不是棱线），
// 坡脚前有一小块能站的地。返回坡脚和上坡方向。
mv.wall = (minH = 20, minDeg = 55) => {
  let best = null
  const n = new V3()
  for (let z = -380; z <= 380; z += 6) for (let x = -380; x <= 380; x += 6) {
    if (!mv.inside(x, z, 50) || !mv.dry(x, z) || mv.deg(x, z) < minDeg) continue
    W.normalAt(x, z, n)
    const h = Math.hypot(n.x, n.z); if (h < 1e-3) continue
    const ux = -n.x / h, uz = -n.z / h
    // 往下找坡脚
    let s0 = 0
    while (s0 > -40 && mv.deg(x + ux * s0, z + uz * s0) > 38) s0 -= 0.75
    if (s0 <= -40) continue
    const fx = x + ux * s0, fz = z + uz * s0
    if (!mv.dry(fx, fz) || !mv.inside(fx, fz, 50)) continue
    // 坡脚后面 3 米也得是能站的（不是沟底）
    if (mv.deg(fx - ux * 3, fz - uz * 3) > 30) continue
    let s = s0 + 0.75, ok = true, top = W.heightAt(fx, fz)
    while (s < 80) {
      const px = x + ux * s, pz = z + uz * s
      if (!mv.inside(px, pz, 30)) { ok = false; break }
      if (s > s0 + 2.5) {
        if (mv.deg(px, pz) < minDeg) break
        W.normalAt(px, pz, n)
        const hh = Math.hypot(n.x, n.z)
        if (-(n.x * ux + n.z * uz) / hh < 0.9) break
        // 左右两侧也是同一面坡
        for (const side of [-3, 3]) { W.normalAt(px - uz * side, pz + ux * side, n); if (-(n.x * ux + n.z * uz) / Math.hypot(n.x, n.z) < 0.8) ok = false }
        if (!ok) break
      }
      top = W.heightAt(px, pz); s += 0.75
    }
    const hgt = top - W.heightAt(fx, fz)
    if (ok && hgt >= minH && (!best || hgt > best.h)) best = { x: fx, z: fz, y: W.heightAt(fx, fz), ux, uz, h: hgt }
  }
  return best
}
// 一片深水：水深至少 minDepth，周围 r 米内都是水
mv.water = (minDepth = 3, r = 30) => {
  for (const w of W.layout.waters) {
    for (let rr = 0; rr < w.radius; rr += 10) for (let a = 0; a < 12; a++) {
      const x = w.center.x + Math.cos(a * Math.PI / 6) * rr, z = w.center.y + Math.sin(a * Math.PI / 6) * rr
      let ok = true
      for (let b = 0; b < 8 && ok; b++) {
        const px = x + Math.cos(b * Math.PI / 4) * r, pz = z + Math.sin(b * Math.PI / 4) * r
        if (W.waterLevelAt(px, pz) - W.heightAt(px, pz) < minDepth) ok = false
      }
      if (ok && W.waterLevelAt(x, z) - W.heightAt(x, z) >= minDepth) return { x, z, level: w.level }
    }
  }
  return null
}
// 从岸上走进水里的一条线：返回岸上的起点和朝水里的方向
mv.shore = () => {
  for (const w of W.layout.waters) {
    for (let a = 0; a < 48; a++) {
      const dx = Math.cos(a * Math.PI / 24), dz = Math.sin(a * Math.PI / 24)
      for (let rr = w.radius; rr > 20; rr -= 2) {
        const x = w.center.x + dx * rr, z = w.center.y + dz * rr
        const h = W.heightAt(x, z)
        if (h > w.level + 0.3 && h < w.level + 2 && mv.deg(x, z) < 15) {
          // 往里 25 米应当是深水，且一路坡度平缓
          const ix = x - dx * 25, iz = z - dz * 25
          let ok = w.level - W.heightAt(ix, iz) > 2
          for (let s = 0; s < 25 && ok; s += 1.5) if (mv.deg(x - dx * s, z - dz * s) > 30) ok = false
          if (ok) return { x, z, y: h, dx: -dx, dz: -dz, level: w.level }
          break
        }
      }
    }
  }
  return null
}
// 联系表：把当前画面缩小后排进一张大图（cols 列），最后 mv.sheetData() 取 PNG 的 dataURL
mv.grab = (label, cols = 3, w = 480) => {
  const c = game.canvas
  const h = Math.round((w * c.height) / c.width)
  if (!mv.sheet) mv.sheet = { list: [] }
  lb.render()
  const tile = document.createElement('canvas')
  tile.width = w; tile.height = h
  const g2 = tile.getContext('2d')
  g2.drawImage(c, 0, 0, w, h)
  g2.font = '15px sans-serif'; g2.fillStyle = 'rgba(0,0,0,0.65)'; g2.fillRect(0, 0, w, 22)
  g2.fillStyle = '#fff'; g2.fillText(label, 6, 16)
  mv.sheet.list.push(tile); mv.sheet.cols = cols; mv.sheet.w = w; mv.sheet.h = h
}
mv.sheetData = () => {
  const sh = mv.sheet; if (!sh) return null
  const rows = Math.ceil(sh.list.length / sh.cols)
  const out = document.createElement('canvas')
  out.width = sh.w * Math.min(sh.cols, sh.list.length); out.height = sh.h * rows
  const g2 = out.getContext('2d')
  sh.list.forEach((tile, i) => g2.drawImage(tile, (i % sh.cols) * sh.w, Math.floor(i / sh.cols) * sh.h))
  mv.sheet = null
  return out.toDataURL('image/png')
}
// 相机有没有钻进东西：镜头在地形之上、轴心到镜头之间没有遮挡
// above = 镜头离地形多高；clear = 从胸口到镜头这条线段上第一处遮挡的位置（1 = 没有遮挡）；
// near = 镜头离最近的表面多远（近裁面 0.25 米，小于它就会看到山体内部）
mv.camCheck = () => {
  const cam = game.camera, s = game.player.state
  const ground = W.heightAt(cam.position.x, cam.position.z)
  const o = new V3(s.position.x, s.position.y + 1.2, s.position.z)
  const d = new V3().subVectors(cam.position, o)
  const len = d.length()
  const e1 = new V3(), e2 = new V3(), pv = new V3(), tv = new V3(), qv = new V3()
  let tMin = 1
  W.collider.shapecast({
    intersectsBounds: (box) => {
      // 线段的包围盒和节点包围盒相交
      const mnx = Math.min(o.x, cam.position.x), mxx = Math.max(o.x, cam.position.x)
      const mny = Math.min(o.y, cam.position.y), mxy = Math.max(o.y, cam.position.y)
      const mnz = Math.min(o.z, cam.position.z), mxz = Math.max(o.z, cam.position.z)
      return !(box.max.x < mnx || box.min.x > mxx || box.max.y < mny || box.min.y > mxy || box.max.z < mnz || box.min.z > mxz)
    },
    intersectsTriangle: (tri) => {
      e1.subVectors(tri.b, tri.a); e2.subVectors(tri.c, tri.a)
      pv.crossVectors(d, e2)
      const det = e1.dot(pv)
      if (Math.abs(det) < 1e-12) return false
      tv.subVectors(o, tri.a)
      const u = tv.dot(pv) / det
      if (u < 0 || u > 1) return false
      qv.crossVectors(tv, e1)
      const v = d.dot(qv) / det
      if (v < 0 || u + v > 1) return false
      const t = e2.dot(qv) / det
      if (t > 0 && t < tMin) tMin = t
      return false
    },
  })
  const cp = {}
  W.collider.closestPointToPoint(cam.position, cp)
  return { above: cam.position.y - ground, clear: tMin, near: cp.distance ?? 99, dist: len }
}
return true
`

/** 打开游戏并装好工具。 */
export async function open(t, query = 't=0.4&pig=all') {
  await t.open(query)
  await t.eval(PAGE)
  return t
}

export const r2 = (x) => Math.round(x * 100) / 100
export const r3 = (x) => Math.round(x * 1000) / 1000

/** 断言一个量落在设计值的 ±tol 之内。 */
export function near(t, value, target, tol, label) {
  const lo = target * (1 - tol)
  const hi = target * (1 + tol)
  return t.expect(value >= lo && value <= hi, `${label}：${r2(value)}（设计值 ${target} ±${Math.round(tol * 100)}%）`)
}

// ───────────── 试验台 ─────────────
// 悬在高空的一块大平台，上面摆着墙、台阶、细柱、矮台、斜板、内外转角、悬挑。
// 用它量“纯净”的数值（地形怎么改都不影响），也用它测地形上未必碰得到的几何情况。

export const LAB_Y = 400
/** 斜板：从 z0 朝北（-Z）升起，角度 deg，长 len（沿斜面）。返回盒子定义。 */
function ramp(x, z0, deg, len = 14, width = 6) {
  const a = (deg * Math.PI) / 180
  const th = 0.5
  // 斜面的上表面从 (z0, LAB_Y) 出发
  const cy = LAB_Y + (len / 2) * Math.sin(a) - (th / 2) * Math.cos(a)
  const cz = z0 - (len / 2) * Math.cos(a) - (th / 2) * Math.sin(a)
  return { pos: [x, cy, cz], size: [width, th, len], rot: [a, 0, 0] }
}

export const LAB = {
  y: LAB_Y,
  /** 高墙：南面在 z = -29，顶面 y = +30 */
  wall: { x: 0, z: -29, top: LAB_Y + 30 },
  /** 楼梯：6 级，每级高 0.3 深 0.5，从 z = -10 朝北上；顶上是平台 */
  stairs: { x: 20, z0: -10, rise: 0.3, run: 0.5, n: 6 },
  /** 单级台阶：高 0.2 / 0.38 / 0.55，南沿都在 z = -10 */
  steps: [
    { x: 30, h: 0.2 },
    { x: 35, h: 0.38 },
    { x: 40, h: 0.55 },
  ],
  /** 细柱：截面 0.24 见方，高 6 */
  post: { x: -20, z: -10, h: 6 },
  /** 矮台：高 1.0 / 1.6 / 2.4，南沿都在 z = -8 */
  ledges: [
    { x: -30, h: 1.0 },
    { x: -36, h: 1.6 },
    { x: -42, h: 2.4 },
  ],
  /** 方柱（外转角）：中心 (15,15)，边长 3，高 10 */
  pillar: { x: 15, z: 15, half: 1.5, h: 10 },
  /** 内转角：两面墙相交于 (-19, 20)，一面朝南（z = 20），一面朝东（x = -19） */
  corner: { x: -19, z: 20 },
  /** 悬挑：墙南面在 z = 20，离地 6 米处有一块向南伸出 1.5 米的板 */
  overhang: { x: 30, z: 20, under: LAB_Y + 6 },
  /** 斜板：都从 z = 10 朝北升起 */
  ramps: [
    { x: -40, deg: 30 },
    { x: -33, deg: 44 },
    { x: 0, deg: 50 },
    { x: 7, deg: 60 },
    { x: -47, deg: 75 },
  ],
}

export async function buildLab(t, visible = true) {
  const boxes = [{ pos: [0, LAB_Y - 1, 0], size: [110, 2, 90] }]
  boxes.push({ pos: [0, LAB_Y + 15, -30], size: [10, 30, 2] })
  const st = LAB.stairs
  for (let i = 0; i < st.n; i++) {
    const h = st.rise * (i + 1)
    boxes.push({ pos: [st.x, LAB_Y + h / 2, st.z0 - st.run * i - st.run / 2], size: [4, h, st.run] })
  }
  boxes.push({ pos: [st.x, LAB_Y + (st.rise * st.n) / 2, st.z0 - st.run * st.n - 2], size: [4, st.rise * st.n, 4] })
  for (const s of LAB.steps) boxes.push({ pos: [s.x, LAB_Y + s.h / 2, -12], size: [3, s.h, 4] })
  boxes.push({ pos: [LAB.post.x, LAB_Y + LAB.post.h / 2, LAB.post.z], size: [0.24, LAB.post.h, 0.24] })
  for (const l of LAB.ledges) boxes.push({ pos: [l.x, LAB_Y + l.h / 2, -10], size: [4, l.h, 4] })
  const p = LAB.pillar
  boxes.push({ pos: [p.x, LAB_Y + p.h / 2, p.z], size: [p.half * 2, p.h, p.half * 2] })
  boxes.push({ pos: [-15, LAB_Y + 5, 20.5], size: [8, 10, 1] })
  boxes.push({ pos: [-19.5, LAB_Y + 5, 16], size: [1, 10, 8] })
  const o = LAB.overhang
  boxes.push({ pos: [o.x, LAB_Y + 5, o.z + 0.5], size: [6, 10, 1] })
  boxes.push({ pos: [o.x, LAB_Y + 6.25, o.z - 0.25], size: [6, 0.5, 2.5] })
  for (const r of LAB.ramps) boxes.push(ramp(r.x, 10, r.deg))
  await t.call('addTestBoxes', boxes, visible)
}

/** 把主角放到试验台上的 (x,z)，面朝 (dx,dz)，镜头也转过去；等一小会儿站稳。 */
export async function place(t, x, z, dx = 0, dz = -1, y = LAB_Y + 0.05) {
  await t.eval(`
    const yaw = Math.atan2(${-dx}, ${-dz})
    lb.move(0, 0); for (const b of ['jump','sprint','drop']) lb.hold(b, false)
    lb.teleport(${x}, ${z}, ${y}, yaw); lb.setCam(yaw)
    const s = game.player.state; s.stamina = s.staminaMax; s.exhausted = false
    window.__mv.run(0.3)
  `)
}

// ───────────────────────── 走路线的“机器人” ─────────────────────────
// 用真实的输入（摇杆、跳、冲刺、C）沿一串目标点走：地上按镜头当前的朝向换算摇杆（镜头照常自动跟随，
// 不去掰它），攀爬时往上推、按岩面的“右”朝目标横移，滑翔时朝目标转、太高了就收伞往下掉再开。
// 需要先装 world-lib 的 ANALYSE_JS（mv.path 用它的格网找走得通的路）。
//
//   mv.path(x0,z0,x1,z1,{maxDepth,maxDeg,block}) → [[x,z],…]  走得通的路（A*，1 米格网，躲开陡坡和深水）
//   mv.drive(legs, {hz, camEvery}) → 记录          legs: [{to:[x,z,y?], tol, sprint, rest, glide, jump, maxT, name, stuckT}]
export const BOT = `
const mv = window.__mv, W = game.world, A = window.__wa, S = game.player.state
mv.path = (x0, z0, x1, z1, opts = {}) => {
  const { n, H, D, slope, idx, X, Z } = A
  const maxDepth = opts.maxDepth ?? 0.25, maxSl = Math.tan((opts.maxDeg ?? 40) * Math.PI / 180)
  const block = opts.block
  const okc = new Uint8Array(n * n)
  for (let i = 0; i < n * n; i++) okc[i] = slope[i] <= maxSl && D[i] <= maxDepth ? 1 : 0
  if (block) for (let i = 0; i < n * n; i++) if (okc[i] && block(X(i), Z(i))) okc[i] = 0
  const s0 = idx(x0, z0), g = idx(x1, z1)
  okc[s0] = 1; okc[g] = 1
  const gx = X(g), gz = Z(g)
  const cost = new Float32Array(n * n).fill(Infinity), par = new Int32Array(n * n).fill(-1)
  const heap = [], hk = []
  const push = (i, k) => { heap.push(i); hk.push(k); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (hk[p] <= hk[c]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; [hk[p], hk[c]] = [hk[c], hk[p]]; c = p } }
  const pop = () => { const top = heap[0]; const li = heap.pop(), lk = hk.pop(); if (heap.length) { heap[0] = li; hk[0] = lk; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && hk[l] < hk[m]) m = l; if (r < heap.length && hk[r] < hk[m]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; [hk[m], hk[c]] = [hk[c], hk[m]]; c = m } } return top }
  const NB = [1, -1, n, -n, n + 1, n - 1, -n + 1, -n - 1], RUN = [1, 1, 1, 1, 1.4142, 1.4142, 1.4142, 1.4142]
  cost[s0] = 0; push(s0, 0)
  const done = new Uint8Array(n * n)
  while (heap.length) {
    const i = pop()
    if (done[i]) continue
    done[i] = 1
    if (i === g) break
    for (let k = 0; k < 8; k++) {
      const j = i + NB[k]
      if (j < 0 || j >= n * n || !okc[j] || done[j]) continue
      // 离陡坡、深水近的格子多算一点：路线走在开阔处，不贴着崖脚、岸边
      let pen = 0
      for (const o of [3, -3, 3 * n, -3 * n]) { const jj = j + o; if (jj >= 0 && jj < n * n && !okc[jj]) pen += 0.6 }
      const c = cost[i] + RUN[k] * (1 + slope[j] * 0.8 + D[j] * 3 + pen)
      if (c < cost[j]) { cost[j] = c; par[j] = i; push(j, c + Math.hypot(X(j) - gx, Z(j) - gz)) }
    }
  }
  if (par[g] < 0 && g !== s0) return null
  const cells = []
  for (let c = g; c >= 0; c = par[c]) cells.push(c)
  cells.reverse()
  const out = []
  for (let k = 6; k < cells.length - 1; k += 6) out.push([X(cells[k]), Z(cells[k])])
  out.push([x1, z1])
  return out
}
mv.toInput = (dx, dz, mag = 1) => {
  const cy = game.player.rig.yaw, c = Math.cos(cy), sn = Math.sin(cy)
  const l = Math.hypot(dx, dz) || 1
  dx /= l; dz /= l
  lb.move((c * dx - sn * dz) * mag, (-sn * dx - c * dz) * mag)
}
mv.drive = (legs, opts = {}) => {
  const hz = opts.hz ?? 60, camEvery = opts.camEvery ?? 6
  const out = { legs: [], stuck: null, cam: { minNear: 99, minClear: 1, minAbove: 99, bad: [] }, t0: game.time, minSt: S.stamina, trace: [], trans: [] }
  // 按一下（一步）；跳要按住一会儿，否则是“轻点 = 小跳”
  let jumpHold = 0
  const press = (b) => { lb.hold(b, true); game.step(1 / hz); if (b === 'jump') jumpHold = Math.round(hz * 0.35); else lb.hold(b, false) }
  let step = 0
  for (const leg of legs) {
    const L = { name: leg.name ?? '', t0: game.time, from: [S.position.x, S.position.y, S.position.z], st0: S.stamina }
    const to = leg.to, tol = leg.tol ?? 1.5, maxT = leg.maxT ?? 90
    if (leg.rest) {
      lb.move(0, 0)
      let k = 0
      while (S.stamina < S.staminaMax - 0.5 && k++ < hz * 10) { game.step(1 / hz) }
      L.rested = S.stamina
    }
    if (leg.jump) press('jump')
    let best = Infinity, bestT = game.time, opened = false, closedAt = -1
    for (;;) {
      const p = S.position
      const dx = to[0] - p.x, dz = to[1] - p.z, dh = Math.hypot(dx, dz)
      const dy = to[2] !== undefined ? to[2] - p.y : 0
      const m = S.move
      const settled = m === 'ground' || m === 'still' || m === 'swim'
      if (leg.until === 'alt' ? p.y >= to[2] : dh < tol && settled && (to[2] === undefined || Math.abs(dy) < 2.5)) { L.ok = true; break }
      if (game.time - L.t0 > maxT) { L.ok = false; L.why = 'timeout'; break }
      // 有没有进展：水平距离 + 高差
      const metric = dh + Math.abs(dy) * 0.7
      if (metric < best - 0.25) { best = metric; bestT = game.time }
      if (game.time - bestT > (leg.stuckT ?? 5)) { L.ok = false; L.why = 'stuck'; break }
      lb.hold('sprint', false)
      if (m === 'climb') {
        const n = S.climbNormal, h = Math.hypot(n.x, n.z) || 1
        const rx = n.z / h, rz = -n.x / h
        const cy = game.player.rig.yaw
        const flip = rx * Math.cos(cy) - rz * Math.sin(cy) >= 0 ? 1 : -1
        const lat = dx * rx + dz * rz
        // 真人推着“前”就是往上爬；只有明确要往下爬的段才往下推
        const up = leg.down ? -1 : 1
        const ix = Math.abs(lat) > 0.8 ? Math.max(-0.7, Math.min(0.7, lat / 3)) * flip : 0
        lb.move(ix, up)
      } else if (m === 'glide') {
        // 已经在落点头顶、还高得很：收伞往下掉，离地近了再开；偏高：俯冲（按住冲刺）
        const tooHigh = to[2] !== undefined && dy < -30 && dh < 25
        if (tooHigh && game.time - closedAt > 1) { press('drop'); closedAt = game.time }
        // 悬停（待在上升气流里）：到了跟前就不推，伞下慢慢停住
        else if (leg.hover && dh < 4) lb.move(0, 0)
        else { mv.toInput(dx, dz, dh > 3 ? 1 : 0.3); if (to[2] !== undefined && !leg.hover && dh > 25 && dh < -dy * 4) lb.hold('sprint', true) }
      } else if (m === 'air') {
        mv.toInput(dx, dz, 1)
        const above = p.y - Math.max(W.heightAt(p.x, p.z), W.waterLevelAt(p.x, p.z))
        if (leg.glide && S.airTime > 0.2 && S.velocity.y < 0.5 && above > (leg.openAt ?? 2.5) && (!opened || (closedAt > 0 && above < (leg.reopen ?? 20)))) { press('jump'); opened = true; closedAt = -1 }
      } else {
        mv.toInput(dx, dz, dh > 2 ? 1 : 0.5)
        // 跑到水边就起跳（跳进上升气流、跳过水沟）；要滑翔的段跑到崖沿就起跳
        if (m === 'ground' && jumpHold <= 0) {
          const fx = -Math.sin(S.yaw), fz = -Math.cos(S.yaw)
          if (leg.jumpAtWater && W.waterLevelAt(p.x + fx * 0.9, p.z + fz * 0.9) > W.heightAt(p.x + fx * 0.9, p.z + fz * 0.9) + 0.3) press('jump')
          else if (leg.glide && W.heightAt(p.x + fx * 2, p.z + fz * 2) < p.y - 2.5 && W.heightAt(p.x + fx * 4, p.z + fz * 4) < p.y - 4) press('jump')
        }
        // 像人一样冲刺：跑到气快没了就走，回满了再跑
        if (S.stamina < 20) out.tired = true
        else if (S.stamina > S.staminaMax - 5) out.tired = false
        if (leg.sprint && m === 'ground' && !out.tired) lb.hold('sprint', true)
      }
      const before = S.move
      if (jumpHold > 0 && --jumpHold === 0) lb.hold('jump', false)
      game.step(1 / hz); step++
      game.input.virtual.lookX = 0; game.input.virtual.lookY = 0
      if (opts.each) opts.each(S, L, step)
      if (S.move !== before && out.trans.length < 60) out.trans.push([+(game.time - out.t0).toFixed(2), before + '>' + S.move, +p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2), +S.groundNormal.y.toFixed(2), +mv.ny(p.x, p.z).toFixed(2), +S.climbNormal.y.toFixed(2)])
      if (S.stamina < out.minSt) out.minSt = S.stamina
      if (step % 15 === 0) out.trace.push([+p.x.toFixed(1), +p.y.toFixed(1), +p.z.toFixed(1), S.move[0], Math.round(S.stamina)])
      if (step % camEvery === 0) {
        const c = mv.camCheck(), cm = out.cam
        cm.minNear = Math.min(cm.minNear, c.near); cm.minClear = Math.min(cm.minClear, c.clear); cm.minAbove = Math.min(cm.minAbove, c.above)
        if ((c.near < 0.3 || c.clear < 0.98 || c.above < 0.3) && cm.bad.length < 8) cm.bad.push([+p.x.toFixed(1), +p.y.toFixed(1), +p.z.toFixed(1), S.move, +c.near.toFixed(2), +c.clear.toFixed(2), +c.above.toFixed(2)])
      }
    }
    lb.move(0, 0); lb.hold('sprint', false)
    L.t = +(game.time - L.t0).toFixed(1)
    L.end = [+S.position.x.toFixed(1), +S.position.y.toFixed(1), +S.position.z.toFixed(1), S.move]
    L.st = Math.round(S.stamina)
    out.legs.push(L)
    if (!L.ok) { out.stuck = L; break }
  }
  lb.move(0, 0); lb.hold('sprint', false)
  out.T = +(game.time - out.t0).toFixed(1)
  return out
}
return true
`
