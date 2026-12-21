// 山形图：从高度图里读出“山是怎么长的”，烘成两张贴图给地形着色器用。
//
// 青绿山水不是按海拔上色的：每一个山头、每一块石头各有各的“头”，石青石绿染在头上，
// 往下褪成赭石；相邻的山头一青一绿。所以这里先把地形分成一个个山体（每个点顺着最陡的方向
// 往上走，走到哪个山顶就属于哪个山体，太小的鼓包并进旁边的大山），再算每个点在自己山体里
// 有多“靠近山头”。另外还有大形的坡向（给皴笔定方向）和凹处的积墨。
//
// 只依赖 U.uHeightTex（世界系统写入的高度图），地形怎么改都能用；高度图换了会自动重烘。
//
//   A：R 山头程度  G 青头(1)/绿头(0)  B 离最近一条脊线的距离  A 凸处(>0.5)/凹处(<0.5)
//   B：RG 大形法线的 xz（*0.5+0.5）   B 大尺度的凹凸（>0.5 为谷）  A 离最近一条沟线的距离
// 两个“距离”都是 0（就在线上）… 1（14 米开外）。皴笔挨着沟线落、苔点挨着脊线点，靠的就是它们。

import * as THREE from 'three'
import { hash2 } from '../core/math'
import { buildTerrainInk, type InkLine } from './terrainInk'
import { U } from './uniforms'

/** 比这个矮的鼓包不算独立的山头，并进相邻的山体 */
const MIN_PROMINENCE = 9
/** 沟线、脊线的“势力范围”（米）：距离图在这个距离上到 1 */
const LINE_REACH = 14

let lastTex: THREE.Texture | null = null
let lastVersion = -1
let mapA: THREE.DataTexture | null = null
let mapB: THREE.DataTexture | null = null

function boxBlur(src: Float32Array, n: number, r: number, passes: number): Float32Array {
  let a = Float32Array.from(src)
  let b = new Float32Array(src.length)
  const w = 2 * r + 1
  for (let p = 0; p < passes; p++) {
    // 横向
    for (let y = 0; y < n; y++) {
      const row = y * n
      let sum = 0
      for (let k = -r; k <= r; k++) sum += a[row + Math.min(n - 1, Math.max(0, k))]
      for (let x = 0; x < n; x++) {
        b[row + x] = sum / w
        sum += a[row + Math.min(n - 1, x + r + 1)] - a[row + Math.max(0, x - r)]
      }
    }
    // 纵向
    for (let x = 0; x < n; x++) {
      let sum = 0
      for (let k = -r; k <= r; k++) sum += b[Math.min(n - 1, Math.max(0, k)) * n + x]
      for (let y = 0; y < n; y++) {
        a[y * n + x] = sum / w
        sum += b[Math.min(n - 1, y + r + 1) * n + x] - b[Math.max(0, y - r) * n + x]
      }
    }
  }
  return a
}

/** 按高度从高到低给格点排序（计数排序，精度约 4 毫米） */
function orderByHeightDesc(h: Float32Array): Uint32Array {
  let lo = Infinity
  let hi = -Infinity
  for (let i = 0; i < h.length; i++) {
    if (h[i] < lo) lo = h[i]
    if (h[i] > hi) hi = h[i]
  }
  const B = 65536
  const k = (B - 1) / Math.max(hi - lo, 1e-6)
  const count = new Uint32Array(B + 1)
  const key = new Uint16Array(h.length)
  for (let i = 0; i < h.length; i++) {
    const q = B - 1 - Math.floor((h[i] - lo) * k)
    key[i] = q
    count[q + 1]++
  }
  for (let i = 0; i < B; i++) count[i + 1] += count[i]
  const out = new Uint32Array(h.length)
  for (let i = 0; i < h.length; i++) out[count[key[i]]++] = i
  return out
}

/** 3-4 倒角距离变换：mask 里为 1 的格子距离为 0，返回到最近的 1 的距离（单位：格） */
function distanceField(mask: Uint8Array, n: number): Float32Array {
  const INF = 1e9
  const d = new Float32Array(n * n)
  for (let i = 0; i < d.length; i++) d[i] = mask[i] ? 0 : INF
  const A = 1
  const Bd = 1.4142
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x
      let v = d[i]
      if (x > 0) v = Math.min(v, d[i - 1] + A)
      if (y > 0) {
        v = Math.min(v, d[i - n] + A)
        if (x > 0) v = Math.min(v, d[i - n - 1] + Bd)
        if (x < n - 1) v = Math.min(v, d[i - n + 1] + Bd)
      }
      d[i] = v
    }
  }
  for (let y = n - 1; y >= 0; y--) {
    for (let x = n - 1; x >= 0; x--) {
      const i = y * n + x
      let v = d[i]
      if (x < n - 1) v = Math.min(v, d[i + 1] + A)
      if (y < n - 1) {
        v = Math.min(v, d[i + n] + A)
        if (x < n - 1) v = Math.min(v, d[i + n + 1] + Bd)
        if (x > 0) v = Math.min(v, d[i + n - 1] + Bd)
      }
      d[i] = v
    }
  }
  return d
}


/**
 * 山的脉络：顺着水往下流的方向把汇水面积累加起来，汇得多的地方就是沟（up = true 时反过来，得到脊）。
 * 把这些沟、脊串成一条条折线，交给 terrainInk 画成墨线——山石内部的轮廓线就是这么来的。
 */
function traceLines(hs: Float32Array, raw: Float32Array, n: number, cell: number, lake: number, orderDesc: Uint32Array, up: boolean): InkLine[] {
  const N = n * n
  const sgn = up ? -1 : 1
  const flow = new Int32Array(N).fill(-1)
  const drop = new Float32Array(N)
  const off = [-n - 1, -n, -n + 1, -1, 1, n - 1, n, n + 1]
  const len = [1.4142, 1, 1.4142, 1, 1, 1.4142, 1, 1.4142]
  for (let i = 0; i < N; i++) {
    const x = i % n
    let best = 0
    for (let k = 0; k < 8; k++) {
      const j = i + off[k]
      if (j < 0 || j >= N || Math.abs((j % n) - x) > 1) continue
      const d = ((hs[i] - hs[j]) * sgn) / len[k]
      if (d > best) {
        best = d
        flow[i] = j
      }
    }
    drop[i] = best / cell
  }
  // 沿流向累加（从源头往下游）
  const acc = new Float32Array(N).fill(1)
  for (let oi = 0; oi < N; oi++) {
    const i = up ? orderDesc[N - 1 - oi] : orderDesc[oi]
    if (flow[i] >= 0) acc[flow[i]] += acc[i]
  }
  const T = up ? 70 : 44
  // 平缓的地方不画（不然草地上全是水流的痕迹）
  const minSlope = up ? 0.24 : 0.22
  const on = new Uint8Array(N)
  for (let i = 0; i < N; i++) {
    const x = i % n
    const y = (i - x) / n
    if (x < 2 || y < 2 || x > n - 3 || y > n - 3) continue
    const gx = (hs[i + 1] - hs[i - 1]) / (2 * cell)
    const gz = (hs[i + n] - hs[i - n]) / (2 * cell)
    if (acc[i] >= T && Math.hypot(gx, gz) >= minSlope && raw[i] > lake + 0.5) on[i] = 1
  }
  // 每个点到这条线尽头还有多长，用来先描主干、后描支流
  const toEnd = new Float32Array(N)
  const hasIn = new Uint8Array(N)
  for (let oi = N - 1; oi >= 0; oi--) {
    const i = up ? orderDesc[N - 1 - oi] : orderDesc[oi]
    if (!on[i]) continue
    const j = flow[i]
    if (j >= 0 && on[j]) {
      toEnd[i] = toEnd[j] + 1
      hasIn[j] = 1
    } else toEnd[i] = 1
  }
  const heads: number[] = []
  for (let i = 0; i < N; i++) if (on[i] && !hasIn[i]) heads.push(i)
  heads.sort((p, q) => toEnd[q] - toEnd[p])

  const half = (cell * (n - 1)) / 2
  const sample = (x: number, z: number): number => {
    const fx = Math.min(n - 1.001, Math.max(0, (x + half) / cell))
    const fz = Math.min(n - 1.001, Math.max(0, (z + half) / cell))
    const ix = Math.floor(fx)
    const iz = Math.floor(fz)
    const tx = fx - ix
    const tz = fz - iz
    const i = iz * n + ix
    return raw[i] + (raw[i + 1] - raw[i]) * tx + (raw[i + n] - raw[i]) * tz + (raw[i] - raw[i + 1] - raw[i + n] + raw[i + n + 1]) * tx * tz
  }
  const seen = new Uint8Array(N)
  const lines: InkLine[] = []
  for (const head of heads) {
    const path: number[] = []
    let i = head
    while (i >= 0 && on[i]) {
      path.push(i)
      if (seen[i]) break
      seen[i] = 1
      i = flow[i]
    }
    // 太短的不画：陡崖脚下汇水处会冒出一排平行的短沟线（十几米长），像一圈毛刺
    if (path.length * cell < 20) continue
    const m = path.length
    let px = new Float32Array(m)
    let pz = new Float32Array(m)
    for (let k = 0; k < m; k++) {
      px[k] = -half + (path[k] % n) * cell
      pz[k] = -half + Math.floor(path[k] / n) * cell
    }
    // 把格子走出来的锯齿抹顺
    for (let pass = 0; pass < 4; pass++) {
      const qx = Float32Array.from(px)
      const qz = Float32Array.from(pz)
      for (let k = 1; k < m - 1; k++) {
        qx[k] = px[k - 1] * 0.25 + px[k] * 0.5 + px[k + 1] * 0.25
        qz[k] = pz[k - 1] * 0.25 + pz[k] * 0.5 + pz[k + 1] * 0.25
      }
      px = qx
      pz = qz
    }
    // 手是会抖的：给线加一点横向的摆动
    const ph = hash2(head % n, Math.floor(head / n), 31) * 6.283
    const wl = 0.35 + hash2(head % n, Math.floor(head / n), 47) * 0.4
    const pts = new Float32Array(m * 3)
    for (let k = 0; k < m; k++) {
      const a = Math.max(0, k - 1)
      const b = Math.min(m - 1, k + 1)
      const tx = px[b] - px[a]
      const tz = pz[b] - pz[a]
      const tl = Math.hypot(tx, tz) || 1
      const ends = Math.min(1, k / 3, (m - 1 - k) / 3)
      const wob = (Math.sin(k * wl + ph) * 0.45 + Math.sin(k * wl * 2.7 + ph * 1.7) * 0.2) * ends
      const x = px[k] + (-tz / tl) * wob
      const z = pz[k] + (tx / tl) * wob
      pts[k * 3] = x
      pts[k * 3 + 1] = sample(x, z)
      pts[k * 3 + 2] = z
    }
    lines.push({ points: pts, rank: 0, ridge: up })
  }
  // 主次：按线的实际长短（米）定，不按名次——这样剔掉一批短线不会连累长线变“次要”。
  // 16 米的短线 rank = 0，130 米以上的主沟主脊 = 1。远看只留主要的几笔，走近了细的才出来。
  for (const l of lines) {
    const m = l.points.length / 3
    let len = 0
    for (let k = 1; k < m; k++) len += Math.hypot(l.points[k * 3] - l.points[k * 3 - 3], l.points[k * 3 + 2] - l.points[k * 3 - 1])
    l.rank = Math.min(1, Math.max(0, Math.log(len / 16) / Math.log(130 / 16)))
  }
  return lines
}

/**
 * 石棱还是石沟：只看“横向”的弯——沿等高线方向往两边各走 d 米，两边都比这里低就是棱（正），都高就是沟（负）。
 * 不看顺坡方向的弯（山脚的翘起、崖顶的转折），不然整个山脚都会被当成一条大沟。
 * 平地上等高线没有方向，退回到四面八方的平均。返回米。
 */
function planCurvature(hs: Float32Array, n: number, cell: number, d: number): Float32Array {
  const out = new Float32Array(n * n)
  const k = d / cell
  const tap = (fx: number, fy: number): number => {
    fx = Math.min(n - 1.001, Math.max(0, fx))
    fy = Math.min(n - 1.001, Math.max(0, fy))
    const ix = Math.floor(fx)
    const iy = Math.floor(fy)
    const tx = fx - ix
    const ty = fy - iy
    const i = iy * n + ix
    return hs[i] + (hs[i + 1] - hs[i]) * tx + (hs[i + n] - hs[i]) * ty + (hs[i] - hs[i + 1] - hs[i + n] + hs[i + n + 1]) * tx * ty
  }
  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      const i = y * n + x
      const gx = (hs[i + 1] - hs[i - 1]) / (2 * cell)
      const gy = (hs[i + n] - hs[i - n]) / (2 * cell)
      const g = Math.hypot(gx, gy)
      const tx = g > 1e-4 ? -gy / g : 1
      const ty = g > 1e-4 ? gx / g : 0
      const across = hs[i] - 0.5 * (tap(x + tx * k, y + ty * k) + tap(x - tx * k, y - ty * k))
      const along = hs[i] - 0.5 * (tap(x + ty * k, y - tx * k) + tap(x - ty * k, y + tx * k))
      const w = Math.min(1, g / 0.12)
      out[i] = across * w + 0.5 * (across + along) * (1 - w)
    }
  }
  return out
}

/** 把折线们踩到格子上，再算每个格子到最近一条线的距离（米） */
function lineDistance(lines: InkLine[], n: number, cell: number): Float32Array {
  const mask = new Uint8Array(n * n)
  const half = (cell * (n - 1)) / 2
  for (const l of lines) {
    const p = l.points
    for (let k = 0; k < p.length; k += 3) {
      const ix = Math.round((p[k] + half) / cell)
      const iz = Math.round((p[k + 2] + half) / cell)
      if (ix >= 0 && iz >= 0 && ix < n && iz < n) mask[iz * n + ix] = 1
    }
  }
  const d = distanceField(mask, n)
  for (let i = 0; i < d.length; i++) d[i] *= cell
  return d
}

function bake(h: Float32Array, n: number, worldSize: number, lake: number): { a: Uint8Array; b: Uint8Array; lines: InkLine[] } {
  const N = n * n
  const cell = worldSize / (n - 1)
  const hs = boxBlur(h, n, 1, 2) // 去掉网格噪声
  const hw = boxBlur(h, n, 3, 3) // 分山体用：只看十来米以上的形
  const hb = boxBlur(h, n, 5, 3) // 大形：给皴笔定方向
  const hbig = boxBlur(h, n, 14, 3) // 更大的形：判断谷和脊

  // ── 分山体：从高往低扫，带“显著度”的并查集 ──
  const order = orderByHeightDesc(hw)
  const parent = new Int32Array(N).fill(-1)
  const peak = new Float32Array(N)
  const find = (i: number): number => {
    let r = i
    while (parent[r] !== r) r = parent[r]
    while (parent[i] !== r) {
      const nx = parent[i]
      parent[i] = r
      i = nx
    }
    return r
  }
  const nbr = [-n - 1, -n, -n + 1, -1, 1, n - 1, n, n + 1]
  const roots: number[] = []
  for (let oi = 0; oi < N; oi++) {
    const i = order[oi]
    const x = i % n
    roots.length = 0
    let main = -1
    let bestH = -Infinity
    for (let k = 0; k < 8; k++) {
      const j = i + nbr[k]
      // 越界，或者绕到了上一行/下一行的另一头
      if (j < 0 || j >= N || Math.abs((j % n) - x) > 1) continue
      if (parent[j] === -1) continue
      const r = find(j)
      if (!roots.includes(r)) roots.push(r)
      if (hw[j] > bestH) {
        bestH = hw[j]
        main = r
      }
    }
    if (main === -1) {
      parent[i] = i
      peak[i] = hw[i]
      continue
    }
    for (const r of roots) {
      const rr = find(r)
      main = find(main)
      if (rr === main) continue
      if (Math.min(peak[rr], peak[main]) - hw[i] < MIN_PROMINENCE) {
        if (peak[rr] > peak[main]) {
          parent[main] = rr
          main = rr
        } else parent[rr] = main
      }
    }
    parent[i] = main
  }

  // ── 每个山体的山顶、山脚 ──
  const label = new Int32Array(N)
  const index = new Map<number, number>()
  const rPeak: number[] = []
  const rBase: number[] = []
  const rSeed: number[] = []
  for (let i = 0; i < N; i++) {
    const r = find(i)
    let id = index.get(r)
    if (id === undefined) {
      id = rPeak.length
      index.set(r, id)
      rPeak.push(peak[r])
      rBase.push(hw[i])
      rSeed.push(r)
    }
    label[i] = id
    if (hw[i] < rBase[id]) rBase[id] = hw[i]
  }
  const R = rPeak.length

  // ── 相邻的山体一青一绿：从最高的山开始，尽量和已经定了色的邻居不同 ──
  const adj: Map<number, number>[] = Array.from({ length: R }, () => new Map<number, number>())
  const link = (a: number, b: number) => {
    adj[a].set(b, (adj[a].get(b) ?? 0) + 1)
    adj[b].set(a, (adj[b].get(a) ?? 0) + 1)
  }
  for (let y = 0; y < n - 1; y++) {
    for (let x = 0; x < n - 1; x++) {
      const i = y * n + x
      if (label[i] !== label[i + 1]) link(label[i], label[i + 1])
      if (label[i] !== label[i + n]) link(label[i], label[i + n])
    }
  }
  const byHeight = Array.from({ length: R }, (_, i) => i).sort((p, q) => rPeak[q] - rPeak[p])
  const blue = new Int8Array(R).fill(-1)
  for (const id of byHeight) {
    let nb = 0
    let ng = 0
    for (const [o, w] of adj[id]) {
      if (blue[o] === 1) nb += w
      else if (blue[o] === 0) ng += w
    }
    if (nb === ng) blue[id] = id === byHeight[0] ? 1 : hash2(rSeed[id] % n, Math.floor(rSeed[id] / n), 7) > 0.5 ? 1 : 0
    else blue[id] = nb > ng ? 0 : 1
  }

  // ── 逐点 ──
  const crown = new Float32Array(N)
  const which = new Float32Array(N)
  for (let i = 0; i < N; i++) {
    const id = label[i]
    const rise = rPeak[id] - rBase[id]
    const drop = Math.min(80, Math.max(12, rise * 0.5))
    // 矮的土包、贴着水面的小丘不算“山头”
    const strong = Math.min(1, Math.max(0, (rise - 10) / 22)) * Math.min(1, Math.max(0, (rPeak[id] - lake - 6) / 14))
    crown[i] = Math.min(1, Math.max(0, 1 - (rPeak[id] - hs[i]) / drop)) * strong
    which[i] = blue[id]
  }
  const whichSoft = boxBlur(which, n, 1, 2)
  // 石棱与石沟：细的（七八米宽的棱）和粗的（十几米）各看一遍
  const curvFine = planCurvature(hs, n, cell, 6)
  const curvWide = planCurvature(hb, n, cell, 13)
  const order2 = orderByHeightDesc(hs)
  const gullies = traceLines(hs, h, n, cell, lake, order2, false)
  const ridges = traceLines(hs, h, n, cell, lake, order2, true)
  const gullyDist = lineDistance(gullies, n, cell)
  const ridgeDist = lineDistance(ridges, n, cell)

  const a = new Uint8Array(N * 4)
  const b = new Uint8Array(N * 4)
  const at = (f: Float32Array, x: number, y: number) => f[Math.min(n - 1, Math.max(0, y)) * n + Math.min(n - 1, Math.max(0, x))]
  const byte = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255)
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x
      a[i * 4] = byte(crown[i])
      a[i * 4 + 1] = byte(whichSoft[i])
      a[i * 4 + 2] = byte(ridgeDist[i] / LINE_REACH)
      // 石棱（> 0.5）还是石沟（< 0.5）
      a[i * 4 + 3] = byte(0.5 + curvFine[i] / 3.2 + curvWide[i] / 9)
      const gx = (at(hb, x + 1, y) - at(hb, x - 1, y)) / (2 * cell)
      const gz = (at(hb, x, y + 1) - at(hb, x, y - 1)) / (2 * cell)
      const l = Math.hypot(gx, 1, gz)
      b[i * 4] = byte((-gx / l) * 0.5 + 0.5)
      b[i * 4 + 1] = byte((-gz / l) * 0.5 + 0.5)
      b[i * 4 + 2] = byte(0.5 + (hbig[i] - hs[i]) / 40)
      b[i * 4 + 3] = byte(gullyDist[i] / LINE_REACH)
    }
  }
  return { a, b, lines: [...gullies, ...ridges] }
}

function makeMap(data: Uint8Array, n: number, name: string): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.name = name
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 4
  tex.needsUpdate = true
  return tex
}

let inkMesh: THREE.Mesh | null = null

/** 每帧由管线调用：高度图出现或更换时（重新）烘焙山形图，并把山石脉络的墨线放进场景 */
export function updateTerrainMaps(scene: THREE.Scene): void {
  const tex = U.uHeightTex.value
  if (tex === lastTex && (!tex || tex.version === lastVersion)) return
  lastTex = tex
  lastVersion = tex ? tex.version : -1
  mapA?.dispose()
  mapB?.dispose()
  mapA = mapB = null
  if (inkMesh) {
    scene.remove(inkMesh)
    inkMesh.geometry.dispose()
    inkMesh = null
  }
  U.uTerrainMapA.value = null
  U.uTerrainMapB.value = null
  U.uTerrainMapOn.value = 0
  const img = (tex as THREE.DataTexture | null)?.image as { data?: unknown; width?: number; height?: number } | undefined
  if (!img || !(img.data instanceof Float32Array) || !img.width || img.width !== img.height) return
  const n = img.width
  if (img.data.length < n * n) return
  // 高度图可能是单通道，也可能是多通道（取第一个通道）
  const stride = Math.floor(img.data.length / (n * n))
  let h = img.data
  if (stride > 1) {
    h = new Float32Array(n * n)
    for (let i = 0; i < n * n; i++) h[i] = img.data[i * stride]
  }
  const { a, b, lines } = bake(h, n, U.uWorldSize.value, U.uLakeLevel.value)
  mapA = makeMap(a, n, 'lb-terrain-a')
  mapB = makeMap(b, n, 'lb-terrain-b')
  U.uTerrainMapA.value = mapA
  U.uTerrainMapB.value = mapB
  U.uTerrainMapOn.value = 1
  inkMesh = buildTerrainInk(lines)
  if (inkMesh) scene.add(inkMesh)
}
