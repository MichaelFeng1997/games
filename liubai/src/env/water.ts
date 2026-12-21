// 水：湖、悬湖、潭各一张水面；瀑布与叠水是一条条“白练”；溪口与出湖的河用水面里顺流的线来画。
//
// 画法：水大部分是留白的绢。只有线：
//   · 鱼鳞纹：一个个圆只画背着镜头的那一段弧（从哪里看都是“∩”形的小浪头）；远处压扁成长长的横线，
//     越远、越近岸越密，开阔的近水处渐渐没有——那是整幅画里最大的一块留白；
//   · 岸边：贴岸一线蛤粉白，外面几道顺着岸的细线，慢慢向岸边推（拍岸）；
//   · 溪与河：顺着两岸的长线，断成一截截往下游走；
//   · 雨：一圈圈小涟漪；瀑布落处：一圈圈往外推的水纹；
//   · 日、月：在水里是一列断开的短横（金、银）。
// 水下的深浅只是极淡的一层墨；找到石青、石绿后只染上最淡的一点颜色。
//
// 启动时烘一张“水图”（见 bakeWaterMap）：R = 离岸距离（米，水里为正、岸上为负），
// G = 从开阔湖面沿水路走过去的距离（米，只有窄水道里有意义），B = 流向（+1 出湖，-1 入湖），A = 水道程度 0..1。

import * as THREE from 'three'
import { smoothstep } from '../core/math'
import type { Game, Landmark, System } from '../core/types'
import { makePaintMaterial } from '../render/materials'

// ───────────────────────────── 水图 ─────────────────────────────

/** 水图上一格多少米 */
const MAP_CELL = 0.8
/** 水图每边最多多少格 */
const MAP_MAX = 1024
/** 离岸超过这么远就算开阔水面（溪、河的半宽都比它小） */
const OPEN_DIST = 14
/** 从开阔水面沿水路走出这么远之后才算水道（中间渐变） */
const CHANNEL_D0 = 14
const CHANNEL_D1 = 46

export interface WaterMap {
  tex: THREE.DataTexture
  /** minX, minZ, 1/宽, 1/深（米） */
  box: THREE.Vector4
  nx: number
  nz: number
  data: Float32Array
}

/** 水图查询：fx 用（萤火虫贴着岸、鹤站在浅水、鱼跳在开阔处） */
export const waterInfo = {
  map: null as WaterMap | null,
  /** (x,z) 处离岸距离（米）：水里为正，岸上为负；水图之外按出界的距离往下估 */
  shoreDist(x: number, z: number): number {
    const m = this.map
    if (!m) return -999
    let fx = (x - m.box.x) * m.box.z * m.nx - 0.5
    let fz = (z - m.box.y) * m.box.w * m.nz - 0.5
    // 水图之外：取边上的值，再减去出界的距离（米）——总之是岸上、而且更远
    let out = 0
    if (fx < 0 || fz < 0 || fx > m.nx - 1 || fz > m.nz - 1) {
      const cx = Math.min(Math.max(fx, 0), m.nx - 1)
      const cz = Math.min(Math.max(fz, 0), m.nz - 1)
      out = Math.hypot((fx - cx) / (m.box.z * m.nx), (fz - cz) / (m.box.w * m.nz))
      fx = cx
      fz = cz
    }
    const ix = Math.min(Math.floor(fx), m.nx - 2)
    const iz = Math.min(Math.floor(fz), m.nz - 2)
    const tx = fx - ix
    const tz = fz - iz
    const d = m.data
    const i = (iz * m.nx + ix) * 4
    const j = i + m.nx * 4
    const a = d[i] + (d[i + 4] - d[i]) * tx
    const b = d[j] + (d[j + 4] - d[j]) * tx
    const v = a + (b - a) * tz
    return out > 0 ? Math.min(v, 0) - out : v
  },
  /** 水道程度 0..1（溪、河里为 1） */
  channel(x: number, z: number): number {
    const m = this.map
    if (!m) return 0
    const ix = Math.round((x - m.box.x) * m.box.z * m.nx - 0.5)
    const iz = Math.round((z - m.box.y) * m.box.w * m.nz - 0.5)
    if (ix < 0 || iz < 0 || ix >= m.nx || iz >= m.nz) return 0
    return m.data[(iz * m.nx + ix) * 4 + 3]
  },
}

/** 一维平方距离变换（Felzenszwalb & Huttenlocher） */
function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0
  v[0] = 0
  z[0] = -Infinity
  z[1] = Infinity
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
    while (s <= z[k]) {
      k--
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
    }
    k++
    v[k] = q
    z[k] = s
    z[k + 1] = Infinity
  }
  k = 0
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++
    const dq = q - v[k]
    d[q] = dq * dq + f[v[k]]
  }
}

/** 二维欧氏距离（格）：到 mask 为 true 的最近格子 */
function edt2d(mask: Uint8Array, nx: number, nz: number): Float32Array {
  const INF = 1e12
  const n = Math.max(nx, nz)
  const f = new Float64Array(n)
  const d = new Float64Array(n)
  const v = new Int32Array(n)
  const zz = new Float64Array(n + 1)
  const tmp = new Float64Array(nx * nz)
  for (let i = 0; i < nx * nz; i++) tmp[i] = mask[i] ? 0 : INF
  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < nz; y++) f[y] = tmp[y * nx + x]
    edt1d(f, nz, d, v, zz)
    for (let y = 0; y < nz; y++) tmp[y * nx + x] = d[y]
  }
  const out = new Float32Array(nx * nz)
  for (let y = 0; y < nz; y++) {
    for (let x = 0; x < nx; x++) f[x] = tmp[y * nx + x]
    edt1d(f, nx, d, v, zz)
    for (let x = 0; x < nx; x++) out[y * nx + x] = Math.sqrt(d[x])
  }
  return out
}

/** 一个很小的二叉堆（Dijkstra 用） */
class Heap {
  private k: number[] = []
  private v: number[] = []
  get size(): number {
    return this.k.length
  }
  push(key: number, val: number): void {
    const k = this.k
    const v = this.v
    let i = k.length
    k.push(key)
    v.push(val)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (k[p] <= key) break
      k[i] = k[p]
      v[i] = v[p]
      i = p
    }
    k[i] = key
    v[i] = val
  }
  /** 弹出最小的，返回它的值；键在 lastKey */
  lastKey = 0
  pop(): number {
    const k = this.k
    const v = this.v
    const topV = v[0]
    this.lastKey = k[0]
    const key = k.pop()!
    const val = v.pop()!
    const n = k.length
    if (n > 0) {
      let i = 0
      for (;;) {
        let c = 2 * i + 1
        if (c >= n) break
        if (c + 1 < n && k[c + 1] < k[c]) c++
        if (k[c] >= key) break
        k[i] = k[c]
        v[i] = v[c]
        i = c
      }
      k[i] = key
      v[i] = val
    }
    return topV
  }
}

export function bakeWaterMap(g: Game): WaterMap {
  const w = g.world
  const half = w.size / 2
  // 1. 找出有水的范围
  let x0 = Infinity
  let z0 = Infinity
  let x1 = -Infinity
  let z1 = -Infinity
  for (let z = -half; z <= half; z += 2) {
    for (let x = -half; x <= half; x += 2) {
      if (w.waterLevelAt(x, z) > w.heightAt(x, z)) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (z < z0) z0 = z
        if (z > z1) z1 = z
      }
    }
  }
  const margin = 12
  x0 = Math.max(-half, x0 - margin)
  z0 = Math.max(-half, z0 - margin)
  x1 = Math.min(half, x1 + margin)
  z1 = Math.min(half, z1 + margin)
  const cell = Math.max(MAP_CELL, (x1 - x0) / MAP_MAX, (z1 - z0) / MAP_MAX)
  const nx = Math.ceil((x1 - x0) / cell)
  const nz = Math.ceil((z1 - z0) / cell)
  const sx = nx * cell
  const sz = nz * cell

  // 2. 每格：水还是岸
  const N = nx * nz
  const wet = new Uint8Array(N)
  const dry = new Uint8Array(N)
  for (let j = 0; j < nz; j++) {
    const z = z0 + (j + 0.5) * cell
    for (let i = 0; i < nx; i++) {
      const x = x0 + (i + 0.5) * cell
      const k = j * nx + i
      if (w.waterLevelAt(x, z) > w.heightAt(x, z)) wet[k] = 1
      else dry[k] = 1
    }
  }
  // 3. 离岸距离（水里：到最近的岸；岸上：到最近的水，取负）
  const toDry = edt2d(dry, nx, nz)
  const toWet = edt2d(wet, nx, nz)
  const shore = new Float32Array(N)
  for (let k = 0; k < N; k++) shore[k] = wet[k] ? Math.max(0, toDry[k] - 0.5) * cell : -Math.max(0, toWet[k] - 0.5) * cell

  // 4. 从开阔水面沿水路走的距离（8 邻域的 Dijkstra）
  const dist = new Float64Array(N).fill(Infinity)
  const heap = new Heap()
  for (let k = 0; k < N; k++) {
    if (wet[k] && shore[k] > OPEN_DIST) {
      dist[k] = 0
      heap.push(0, k)
    }
  }
  const D8 = [-1, 0, 1, 0, 0, -1, 0, 1, -1, -1, 1, -1, -1, 1, 1, 1]
  while (heap.size) {
    const k = heap.pop()
    const dk = heap.lastKey
    if (dk > dist[k]) continue
    const i = k % nx
    const j = (k / nx) | 0
    for (let n = 0; n < 8; n++) {
      const ii = i + D8[n * 2]
      const jj = j + D8[n * 2 + 1]
      if (ii < 0 || jj < 0 || ii >= nx || jj >= nz) continue
      const kk = jj * nx + ii
      if (!wet[kk]) continue
      const nd = dk + (n < 4 ? cell : cell * Math.SQRT2)
      if (nd < dist[kk]) {
        dist[kk] = nd
        heap.push(nd, kk)
      }
    }
  }

  // 5. 水道分块，定流向：水道的尽头挨着瀑布落点的是入湖（溪），否则是出湖（河）
  const falls = w.layout.landmarks.filter((l: Landmark) => l.kind === 'waterfall' && l.end)
  const comp = new Int32Array(N).fill(-1)
  const sign: number[] = []
  const stack: number[] = []
  for (let k0 = 0; k0 < N; k0++) {
    if (comp[k0] >= 0 || !wet[k0] || !(dist[k0] > CHANNEL_D0) || dist[k0] === Infinity) continue
    const id = sign.length
    let far = k0
    stack.length = 0
    stack.push(k0)
    comp[k0] = id
    while (stack.length) {
      const k = stack.pop()!
      if (dist[k] > dist[far]) far = k
      const i = k % nx
      const j = (k / nx) | 0
      for (let n = 0; n < 4; n++) {
        const ii = i + D8[n * 2]
        const jj = j + D8[n * 2 + 1]
        if (ii < 0 || jj < 0 || ii >= nx || jj >= nz) continue
        const kk = jj * nx + ii
        if (comp[kk] >= 0 || !wet[kk] || !(dist[kk] > CHANNEL_D0) || dist[kk] === Infinity) continue
        comp[kk] = id
        stack.push(kk)
      }
    }
    const fxp = x0 + ((far % nx) + 0.5) * cell
    const fzp = z0 + (((far / nx) | 0) + 0.5) * cell
    let inflow = false
    for (const f of falls) if (Math.hypot(f.end!.x - fxp, f.end!.z - fzp) < 25) inflow = true
    sign.push(inflow ? -1 : 1)
  }

  // 6. 装进贴图
  const data = new Float32Array(N * 4)
  for (let k = 0; k < N; k++) {
    const o = k * 4
    data[o] = shore[k]
    const dk = dist[k]
    const fin = dk !== Infinity
    data[o + 1] = fin ? dk : 0
    data[o + 2] = comp[k] >= 0 ? sign[comp[k]] : 1
    data[o + 3] = fin && comp[k] >= 0 ? smoothstep(CHANNEL_D0, CHANNEL_D1, dk) : 0
  }
  // 水道程度在岸上也延一点（线性插值时边上不至于掉成 0）
  const tex = new THREE.DataTexture(data, nx, nz, THREE.RGBAFormat, THREE.FloatType)
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.needsUpdate = true
  return { tex, box: new THREE.Vector4(x0, z0, 1 / sx, 1 / sz), nx, nz, data }
}

// ───────────────────────────── 着色器 ─────────────────────────────

/** 水面材质和瀑布材质共用的几个 uniform */
export const WATER_U = {
  uWaterMap: { value: null as THREE.Texture | null },
  uWaterBox: { value: new THREE.Vector4(0, 0, 1, 1) },
  /** 瀑布落点：xyz，w = 水帘宽（米）；w = 0 表示没有 */
  uFallFoot: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
  /** 几处一次性的涟漪（鱼跃、鹤起落）：xyz 中心，w 出现的时刻 */
  uRipple: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, -1e4, 0, -100)) },
  /** 谢时臣《巫峡云涛》的水纹（512×128，u 顺流、v 横过水面；白 = 墨）。见 public/tex/f2-waves.png */
  uWaveTex: { value: blankTex() as THREE.Texture },
  /** 同一卷里的急湍（256×512，竖着平铺）：瀑布里一丝丝的水线。见 public/tex/f2-torrent.png */
  uTorrentTex: { value: blankTex() as THREE.Texture },
}

/** 贴图到之前先用的一张（全黑 = 没有墨） */
function blankTex(): THREE.Texture {
  const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1)
  t.needsUpdate = true
  return t
}

/**
 * 取一张 public/tex 下的灰度贴图（只有墨的浓淡，没有颜色），登记到 g.assets：开局前一定到了。
 * 取不到就留着全黑的那张（没有水纹），不卡游戏。以后可以并进 stamps.png 图集，从那里取。
 */
export function loadInkTex(g: Game, file: string, onLoad: (t: THREE.Texture) => void): void {
  const url = `${import.meta.env.BASE_URL}tex/${file}`
  const p = new THREE.TextureLoader().loadAsync(url).then((t) => {
    t.wrapS = THREE.RepeatWrapping
    t.wrapT = THREE.RepeatWrapping
    t.colorSpace = THREE.NoColorSpace
    t.generateMipmaps = true
    t.minFilter = THREE.LinearMipmapLinearFilter
    t.magFilter = THREE.LinearFilter
    t.anisotropy = 4
    t.needsUpdate = true
    onLoad(t)
    return t
  })
  g.assets.track(p, `贴图 ${file}`)
}

let rippleNext = 0
/** 在水面上留一圈涟漪（鱼跃、鹤起落、东西落水） */
export function addRipple(x: number, y: number, z: number, time: number): void {
  WATER_U.uRipple.value[rippleNext].set(x, y, z, time)
  rippleNext = (rippleNext + 1) % WATER_U.uRipple.value.length
}

export const WATER_GLSL = /* glsl */ `
uniform sampler2D uWaterMap;
uniform vec4 uWaterBox;
uniform vec4 uFallFoot[4];
uniform vec4 uRipple[6];
uniform sampler2D uWaveTex;
uniform sampler2D uTorrentTex;

/** 地形高度（与 world.heightAt 一致的取样位置） */
float lbGroundAt(vec2 xz) {
  float res = float(textureSize(uHeightTex, 0).x);
  vec2 uv = ((xz + uWorldSize * 0.5) * ((res - 1.0) / uWorldSize) + 0.5) / res;
  return texture(uHeightTex, uv).r;
}

vec4 lbWaterMap(vec2 xz) {
  return texture(uWaterMap, (xz - uWaterBox.xy) * uWaterBox.zw);
}
`

const WATER_FRAG = /* glsl */ `
${WATER_GLSL}

/**
 * 一级鱼鳞纹。p 水面坐标（米，已随风漂移），W 格宽（米）。
 * 每格一个圆，只画背着镜头那一侧的弧（看上去总是一个个小浪头）。
 * v / a：视线的水平方向与它的垂直方向；pxV / pxA：沿视线、横着视线，一个参考像素是多少米。
 * dens：有浪头的格子比例；wPx：笔画半宽（参考像素）；aaPx：抗锯齿的软边（参考像素）。
 */
float scaleLevel(vec2 p, vec2 cam, vec2 v, vec2 a, float pxV, float pxA, float W, float dens, float wPx, float aaPx) {
  float H = W * 0.5;
  float gy = p.y / H;
  float j0 = floor(gy);
  float acc = 0.0;
  for (int dj = -1; dj <= 1; dj++) {
    float j = j0 + float(dj);
    float off = mod(j, 2.0) * 0.5;
    float i0 = floor(p.x / W - off);
    for (int di = -1; di <= 1; di++) {
      float i = i0 + float(di);
      vec2 id = vec2(i, j) + W * 0.731;
      float h = hash12(id * 1.37);
      // 有没有这一笔：按密度软取，免得密度变化处一刀切断
      float on = smoothstep(h - 0.12, h + 0.12, dens);
      if (on <= 0.0) continue;
      vec2 r2 = hash22(id + 3.7);
      vec2 c = vec2((i + off + 0.5 + (r2.x - 0.5) * 0.4) * W, (j + 0.5 + (r2.y - 0.5) * 0.35) * H);
      float R = W * (0.40 + 0.16 * r2.y);
      vec2 d = p - c;
      float len = length(d);
      vec2 u = d / max(len, 1e-4);
      // 背着镜头的那一侧
      vec2 away = normalize(c - cam);
      float ca = dot(u, away);
      float span = 0.35 + 0.25 * r2.x;
      float win = smoothstep(span, span + 0.4, ca);
      if (win <= 0.0) continue;
      // 这条弧离这个像素有多少参考像素
      float e = len - R;
      float uv_ = dot(u, v) / pxV;
      float ua_ = dot(u, a) / pxA;
      float px = abs(e) * sqrt(uv_ * uv_ + ua_ * ua_);
      // 起笔收笔细，弧顶粗；每一笔的轻重不同
      float w = wPx * (0.35 + 0.65 * win) * (0.7 + 0.6 * hash11(h * 91.0));
      float s = 1.0 - smoothstep(w - aaPx, w + aaPx, px);
      acc = max(acc, s * on * (0.55 + 0.45 * win));
    }
  }
  return acc;
}

/**
 * 溪、河里的水纹：照谢时臣《巫峡云涛》的画法——三四根线并成一束，顺着水势起伏，束里的线时聚时散（像拧着的绳），
 * 一笔一笔地长出来、收进去；束与束之间留白，贴岸的束多，往水中间少。整个随水往下游走。
 * x 顺流（米），y 离岸（米），fw 一个像素是多少米。返回墨（0..1）。
 * 笔里的浓淡用谢时臣那卷的扫描（uWaveTex）调：一笔里有枯有润，不是一条匀的线。
 */
float streamLines(float x, float y, float fw, float t, float flowSign) {
  const float BW = 1.05;
  float acc = 0.0;
  float b0 = floor(y / BW);
  // 束里的线挤成一片时（远了）只画束心一根；束也挤在一起时，只剩一层淡淡的调子（调用处加）
  float fine = smoothstep(1.8, 3.2, 0.1 / fw);
  for (int db = -1; db <= 1; db++) {
    float b = b0 + float(db);
    if (b < 0.0) continue;
    float hb = hash11(b * 3.17 + 0.5);
    float xs = x - flowSign * t * (0.9 + 0.4 * hb);
    // 沿水一笔接一笔：每段长 9–17 米，笔长占六到九成
    float Lb = 9.0 + 8.0 * hb;
    float seg = xs / Lb + hb * 5.0;
    float si = floor(seg);
    float sf = fract(seg);
    float hs = hash12(vec2(b * 1.3 + 0.7, si));
    if (hs > mix(0.92, 0.5, smoothstep(1.0, 4.0, b * BW))) continue;
    float len = 0.6 + 0.3 * hash11(hs * 17.0);
    float env = smoothstep(0.0, 0.1, sf) * (1.0 - smoothstep(len - 0.14, len, sf));
    if (env <= 0.0) continue;
    // 束心顺着水势起伏
    float yc = (b + 0.5) * BW + 0.3 * sin(xs * 0.5 + hb * 6.28) + 0.12 * sin(xs * 1.45 + hb * 11.0);
    int n = fine > 0.5 ? 3 + int(hs * 2.99) : 1;
    // 时聚时散
    float sp = 0.085 + 0.06 * sin(xs * 0.85 + hb * 4.0);
    float swell = 0.4 + 0.6 * sin(clamp(sf / len, 0.0, 1.0) * 3.14159);
    for (int j = 0; j < 5; j++) {
      if (j >= n) break;
      float o = (float(j) - float(n - 1) * 0.5) * sp * (1.0 + 0.35 * sin(xs * 2.2 + float(j) * 1.3));
      float d = abs(y - yc - o);
      float w = max(fw * 0.65, 0.032 * swell * (0.75 + 0.5 * hash11(float(j) * 5.1 + hs * 3.0)));
      float on = 1.0 - smoothstep(w - fw * 0.5, w + fw * 0.5, d);
      acc = max(acc, on * env * (0.72 + 0.28 * hash11(float(j) + hs * 7.0)));
    }
  }
  // 笔里的枯润
  float dry = texture(uWaveTex, vec2(x / 7.0, y / 1.7)).r;
  return acc * mix(0.5, 1.0, smoothstep(0.1, 0.55, dry));
}

/** 一圈涟漪：中心 c，半径 r，粗 w（米），返回 0..1 */
float ringAt(vec2 p, vec2 c, float r, float w) {
  return 1.0 - smoothstep(w * 0.5, w, abs(distance(p, c) - r));
}

void paint(inout vec3 col, inout float line, vec3 N) {
  vec3 wp = vWorldPos;
  float ground = lbGroundAt(wp.xz);
  float depth = wp.y - ground;
  if (depth < -0.05) discard;
  vec4 wm = lbWaterMap(wp.xz);
  float shoreD = max(wm.r, 0.0);
  // 水道：烘的时候从开阔湖面沿水路 14–46 米才渐渐算水道；短的溪（叠水下到湖口只有三四十米）因此一直半湖半溪，
  // 水纹淡得看不见。这里让它在 14–28 米就成了溪
  float chan = max(wm.a, step(0.001, wm.a) * smoothstep(14.0, 28.0, wm.g));
  // 小水面（悬湖、潭）水图里也有；离岸距离不会太大
  float t = uTime;
  // 水纹的漂、聚散、往岸上推、顺流走按漂移钟（平时就是 uTime；坐看时随时间流速加快，湖面一直在动）。
  // 只跟上三分之一：二十四倍时浪头一明一暗不到一秒一次，看着是闪；八倍左右是“流”
  float td = t + (uDrift.x - t) * 0.35;

  vec3 toCam = uCamPos - wp;
  float dist = length(toCam);
  vec2 v = normalize(wp.xz - uCamPos.xz + vec2(1e-4));
  vec2 a = vec2(-v.y, v.x);
  float sinE = clamp(toCam.y / dist, 0.015, 1.0);
  // 参考像素（900 线的画面）：横着视线、沿着视线各是多少米
  float pxA = dist * uLodScale * 0.00109;
  float pxV = pxA / sinE;
  // 一个真实像素是多少参考像素（抗锯齿的软边用）
  float k = pxA / max(length(dFdx(wp)), 1e-5);
  float aa = 0.55 / max(k, 0.3) + 0.25;

  // ── 底色：绢；深处一层极淡的墨 ──
  float deep = smoothstep(0.6, 9.0, depth);
  col = mix(mix(SILK, SILK_LIGHT, 0.35), inkWash(0.95), deep * 0.6);
  // 颜色：只是最淡的一点；深处、远处偏石青，近岸浅处偏石绿
  float farK = smoothstep(80.0, 420.0, dist);
  col = layPigment(col, mix(col, C_AZURITE_PALE, 0.55), 0.30 * (0.35 + 0.65 * max(deep, farK)), PIG_BLUE, wp);
  col = layPigment(col, mix(col, C_MALACHITE_PALE, 0.5), 0.22 * (1.0 - deep) * (1.0 - farK), PIG_GREEN, wp);

  float ink = 0.0;

  // ── 鱼鳞纹 ──
  // 浪头随风慢慢漂
  vec2 drift = uWind.xy * td * (0.10 + 0.12 * uWind.z);
  vec2 p = wp.xz - drift;
  // 疏密：远处、近岸密，开阔的近水处几乎没有；一片片聚散，随时间慢慢“呼吸”
  float breathe = 0.5 + 0.5 * sin(td * 0.21 + tfbm(wp.xz * 0.004) * 9.0);
  float patchN = tfbm(wp.xz * 0.012 + vec2(td * 0.004, 0.0));
  float nearShore = 1.0 - smoothstep(1.5, 18.0, shoreD);
  // “远”是指斜着看过去、被压扁的那一片水（从峰顶俯看，湖心照样是留白）
  float farD = smoothstep(90.0, 380.0, dist) * (1.0 - smoothstep(0.12, 0.35, sinE));
  // 开阔水面上只有零星几片浪头
  float openW = smoothstep(0.58, 0.82, patchN) * 0.16;
  float dens = max(max(nearShore * 0.62, farD * 0.55), openW);
  dens *= 0.75 + 0.35 * breathe;
  // 起风时浪头更多
  dens += uWind.z * 0.10 * (0.3 + nearShore + farD);
  // 水道里改画顺流的线
  dens *= 1.0 - chan;
  // 一行浪头在画面上约 target 个参考像素高：近处大、远处细密
  float target = mix(11.0, 4.5, farD);
  // 太贴着水面看时，弧会拉得很长：宽度不超过约 140 个参考像素（但行距不小于 3 个）
  float Wt = clamp(target * pxV * 2.0, 6.0 * pxV, max(140.0 * pxA, 6.0 * pxV));
  float L = log2(max(Wt, 0.6) / 0.6);
  float l0 = floor(L);
  float lf = smoothstep(0.2, 0.8, L - l0);
  float W0 = 0.6 * exp2(l0);
  float wPx = 0.5 + 0.2 * uRain;
  float sc = 0.0;
  if (dens > 0.02) {
    if (lf < 0.999) sc += (1.0 - lf) * scaleLevel(p, uCamPos.xz, v, a, pxV, pxA, W0, dens, wPx, aa);
    if (lf > 0.001) sc += lf * scaleLevel(p, uCamPos.xz, v, a, pxV, pxA, W0 * 2.0, dens, wPx, aa);
  }
  // 远的浪头淡一些（空气还会再冲淡）
  ink = max(ink, sc * mix(0.8, 0.62, farD));

  // ── 近岸：贴岸一线留白，外面几道顺着岸的线，慢慢往岸上推 ──
  float fwS = max(fwidth(shoreD), 1e-4);
  float sp = 1.5;
  float ph = shoreD / sp + td * 0.11;
  float fr = fract(ph);
  float li = floor(ph);
  float dpx = min(fr, 1.0 - fr) * sp / fwS;
  // 每道线一截截断开，长短不一
  float brk = smoothstep(0.38, 0.55, tnoise(wp.xz * 0.21 + li * 7.31));
  float shoreLine = (1.0 - smoothstep(0.55, 1.6, dpx * k * 0.5)) * brk;
  // 离岸 1..5 道；线密到挤成一片（远处）就不画了
  float shoreAmp = smoothstep(0.4, 1.2, shoreD) * (1.0 - smoothstep(sp * 2.5, sp * 5.0, shoreD)) * smoothstep(4.0, 9.0, sp / fwS);
  ink = max(ink, shoreLine * shoreAmp * 0.6 * (1.0 - chan));

  // ── 溪与河：一束束顺流的水纹（见 streamLines）；河心、潭心宽处留白 ──
  float edgeT = 0.0;
  if (chan > 0.01) {
    float fwY = max(length(vec2(dFdx(shoreD), dFdy(shoreD))), 1e-4);
    float fl = streamLines(wm.g, shoreD, fwY, td, wm.b);
    // 远了（束与束挤在一起）：一层淡淡的顺流调子
    float far = 1.0 - smoothstep(4.0, 9.0, 1.05 / fwY);
    fl = mix(fl, 0.14, far);
    fl *= smoothstep(0.08, 0.4, shoreD) * (1.0 - smoothstep(6.0, 9.0, shoreD));
    // 浅滩上水急：线重一些
    float shallow = 1.0 - smoothstep(0.5, 1.0, depth);
    ink = max(ink, fl * chan * (0.85 + 0.15 * shallow));
    edgeT = chan * (1.0 - smoothstep(0.1, 1.5, shoreD));
  }

  // ── 雨：小涟漪（近处） ──
  if (uRain > 0.02 && dist < 60.0) {
    float rr = 0.0;
    for (int kk = 0; kk < 2; kk++) {
      float cs = kk == 0 ? 1.4 : 2.1;
      vec2 o = vec2(float(kk) * 0.37, float(kk) * 0.61) * cs;
      vec2 cid = floor((wp.xz + o) / cs);
      vec2 h2 = hash22(cid + float(kk) * 11.0);
      float rate = 0.7 + 0.5 * h2.x;
      float cyc = t * rate + h2.y;
      float age = fract(cyc);
      // 每一轮换个位置
      vec2 j2 = hash22(cid + floor(cyc) * 1.71);
      vec2 cc = (cid + 0.35 + 0.3 * j2) * cs - o;
      float r = 0.04 + age * 0.26 * cs;
      float wR = max(pxA * 0.9, 0.012);
      // 断开的一圈：只留大半
      float ang = atan(wp.z - cc.y, wp.x - cc.x);
      float arcOn = smoothstep(-0.2, 0.3, sin(ang + j2.x * 6.28) + 0.4);
      float ring = ringAt(wp.xz, cc, r, wR * 1.8) * (1.0 - age) * (1.0 - age) * arcOn;
      ring *= step(hash12(cid * 3.1 + floor(cyc)), uRain * 0.75);
      rr = max(rr, ring);
    }
    ink = max(ink, rr * 0.7 * (1.0 - smoothstep(20.0, 55.0, dist)));
  }

  // ── 一次性的涟漪：鱼跃、鹤起落 ──
  for (int i = 0; i < 6; i++) {
    vec4 rp = uRipple[i];
    float age = t - rp.w;
    if (age < 0.0 || age > 3.0 || abs(wp.y - rp.y) > 0.5) continue;
    for (int r = 0; r < 2; r++) {
      float ag = age - float(r) * 0.35;
      if (ag <= 0.0) continue;
      float rad = 0.15 + ag * 1.3;
      ink = max(ink, ringAt(wp.xz, rp.xz, rad, max(pxA * 1.0, 0.02) * 1.7) * (1.0 - ag / 3.0) * 0.7);
    }
  }

  // ── 瀑布落处：一圈圈往外推的水纹 ──
  for (int i = 0; i < 4; i++) {
    vec4 ff = uFallFoot[i];
    if (ff.w <= 0.0) continue;
    float dd = distance(wp.xz, ff.xz);
    float reach = ff.w * 2.6 + 3.0;
    if (dd > reach || abs(wp.y - ff.y) > 1.0) continue;
    for (int r = 0; r < 3; r++) {
      float age = fract(t * 0.45 + float(r) / 3.0);
      float rad = ff.w * 0.5 + age * (reach - ff.w * 0.5);
      float ang = atan(wp.z - ff.z, wp.x - ff.x);
      float brkR = smoothstep(0.3, 0.6, tnoise(vec2(ang * 3.0, float(r) * 5.0 + floor(t * 0.45 + float(r) / 3.0) * 3.3)));
      ink = max(ink, ringAt(wp.xz, ff.xz, rad, max(pxA * 1.0, 0.03) * 1.7) * (1.0 - age) * brkR * 0.5);
    }
  }

  // ── 日、月在水里：一列断开的短横 ──
  vec3 rd = -toCam / dist;
  vec3 rr3 = vec3(rd.x, -rd.y, rd.z);
  float glint = 0.0;
  vec3 glintCol = C_WHITE;
  {
    vec3 L1 = uNight > 0.5 ? uMoonDir : uSunDir;
    float vis = uNight > 0.5 ? smoothstep(0.5, 0.9, uNight) : (1.0 - uNight * 2.0) * smoothstep(-0.02, 0.05, uSunDir.y);
    vec2 lh = normalize(L1.xz + 1e-5);
    vec2 rh = normalize(rr3.xz + 1e-5);
    float az = dot(lh, rh);
    // 横向很窄、纵向拉长：一列
    float colW = mix(0.9993, 0.9965, smoothstep(0.0, 0.5, L1.y));
    float column = smoothstep(colW, 1.0, az) * (1.0 - smoothstep(0.05, 0.35, abs(rr3.y - L1.y)));
    // 一截截的短横：沿视线分行（行距约 5 个参考像素），每行切成几段，随机亮灭
    float Hg = exp2(floor(log2(max(6.0 * pxV, 0.05))));
    float rq = dot(wp.xz, v) / Hg;
    float rowI = floor(rq);
    float rf = fract(rq);
    float dashRow = smoothstep(0.0, 0.1, rf) * (1.0 - smoothstep(0.22, 0.34, rf));
    float Ag = exp2(floor(log2(max(18.0 * pxA, 0.05))));
    float aq = dot(wp.xz, a) / Ag + hash11(rowI) * 3.0;
    float af = fract(aq);
    float dashA = smoothstep(0.0, 0.15, af) * (1.0 - smoothstep(0.6, 0.85, af));
    float dashG = dashRow * dashA * step(0.42, hash12(vec2(rowI, floor(aq)) + floor(t * 1.3) * 0.173));
    float jit = 1.0;
    glint = column * dashG * jit * vis * (1.0 - uRain) * (1.0 - smoothstep(0.6, 0.95, uMist) * 0.7);
    glintCol = uNight > 0.5 ? lbNightLine() : mix(C_WHITE, C_GOLD_BRIGHT, smoothstep(0.1, 0.6, uDusk));
  }

  // ── 合起来 ──
  // 贴岸一线蛤粉白（留白的边）
  float rim = (1.0 - smoothstep(0.15, 0.7, depth)) * (1.0 - smoothstep(0.6, 1.8, shoreD));
  col = mix(col, C_WHITE, rim * 0.55 * (1.0 - chan));
  // 溪、河贴岸一带：一层淡墨（墨稿）；有了石青，罩一层花青（石青里调一点墨和石绿的冷色）
  col = mix(col, inkWash(0.86), edgeT * 0.3);
  vec3 huaqing = mix(mix(C_AZURITE, C_MALACHITE_DEEP, 0.3), INK, 0.15);
  col = layPigment(col, mix(col, huaqing, 0.55), edgeT * 0.55, PIG_BLUE, wp);
  // 夜里水纹转成金线：略重一些，免得整片湖沉成一块黑
  col = mix(col, INK_WARM, clamp(ink, 0.0, 1.0) * (0.55 + 0.3 * uNight));
  col = mix(col, glintCol, glint);
  lbGlow = glint;
  line = 0.7;
  lbLineN = vec3(0.0, 1.0, 0.0);
}
`

// ───────────────────────────── 瀑布 ─────────────────────────────

const FALL_FRAG = /* glsl */ `
${WATER_GLSL}
uniform float uFallLen;
uniform float uFallW;
uniform float uFallSeed;
/** 分股的多少：高瀑 1；缓坡上的叠水少一些（一片急水里几道缝） */
uniform float uFallGap;

/**
 * 瀑布：不是一整条白练，是几股——陈洪绶《五泄山》、谢时臣《巫峡云涛》里的瀑布都是几道宽窄不一的白，
 * 中间夹着露出崖壁的缝，每股里几丝顺流的水线。缝时分时合，随水往下慢慢走；水线按落下的时间走，越往下越快、拉得越长。
 */
void paint(inout vec3 col, inout float line, vec3 N) {
  // vUv.x 横（0..1），vUv.y 从瀑顶 0 到瀑底 1
  float u = vUv.x;
  float s = vUv.y;
  float t = uTime;
  float fallS = s * uFallLen;
  // 水从瀑顶落下来用了多久（秒）：水线随它走，所以越往下越快
  float tau = sqrt(2.0 * fallS / 9.8);
  // 两边毛：底下水帘散开，边上一丝丝断开
  float edge = min(u, 1.0 - u);
  float rag = tnoise(vec2(u * 9.0, fallS * 0.35 - t * 2.2)) * (0.10 + 0.25 * s);
  if (edge < rag * 0.6) discard;
  // 股与股之间的缝：横向低频（一道瀑布分成两三股、四五股），竖向拉得很长；缝跟着水慢慢往下走
  float xw = u * uFallW;
  float gapN = smoothstep(0.3, 0.7, tnoise(vec2(xw * 2.4 + uFallSeed * 7.0, fallS * 0.05 - t * 0.08)));
  gapN += 0.25 * (tnoise(vec2(xw * 5.0 - uFallSeed * 3.0, (tau - t) * 1.1)) - 0.5);
  // 刚翻过石坎的一段是整的，往下才分股；越往下缝越宽。远了（整道瀑布在画面上没几个像素宽）不分股，免得一闪一闪
  float fallPx = 1.0 / max(fwidth(u), 1e-4);
  float split = smoothstep(0.03, 0.2, s) * smoothstep(14.0, 40.0, fallPx);
  float gapT = split * mix(0.3, 0.42, s) * uFallGap;
  // 两边的股细一些（缝更容易开在边上）
  gapT += split * 0.1 * (1.0 - smoothstep(0.0, 0.2, edge));
  if (gapN < gapT) discard;
  // 底下一段散成一缕缕（竖着拉长的缝，而不是一个个洞）
  float foot = smoothstep(0.8, 1.0, s);
  if (foot > 0.0 && tnoise(vec2(u * 26.0 + 3.1, s * uFallLen * 0.09 - t * 1.6)) < foot * 0.8) discard;

  // 白练：蛤粉白
  col = C_WHITE;
  // 水线：急湍的贴图，横着整道瀑布 0.7 格，竖着按落下的时间平铺（上面密，底下拉得长）
  vec2 tuv = vec2(u * 0.7 + uFallSeed, (tau - t) * 1.2);
  float tv = texture(uTorrentTex, tuv).r;
  vec2 dT = fwidth(tuv) * vec2(256.0, 512.0);
  float legible = 1.0 - smoothstep(1.5, 4.0, max(dT.x, dT.y));
  // 看得清时是一丝丝的线；看不清了是一层顺流的淡调子
  float streak = mix(tv * 0.45, smoothstep(0.45, 0.8, tv), legible);
  // 每一股贴着缝的那一边：一道顺流的淡墨（白练的边是用墨“让”出来的）
  float side = (1.0 - smoothstep(gapT, gapT + 0.06, gapN)) * split;
  float ink = max(streak * 0.6, side * 0.55) * (1.0 - foot * 0.7);
  // 顶上刚翻过石坎的那一段略带绢色
  float lip = 1.0 - smoothstep(0.0, 0.05, s);
  col = mix(col, INK_WARM, ink * 0.75);
  col = mix(col, SILK_LIGHT, lip * 0.3);
  // 远处也是一道亮线；夜里是一道银线
  col = mix(col, mix(col, C_SILVER, 0.5), uNight);
  lbGlow = 0.35 + 0.4 * uNight;
  line = 0.85;
  lbLineN = normalize(vec3(uCamPos.x - vWorldPos.x, 0.0, uCamPos.z - vWorldPos.z) + 1e-4);
}
`

/** 瀑布的水帘：从瀑顶抛出去的一条弧，贴着崖壁但不钻进去 */
function buildFallGeometry(g: Game, fall: Landmark): { geo: THREE.BufferGeometry; len: number } {
  const lip = fall.pos
  const foot = fall.end!
  const width = fall.scale ?? 3
  const drop = Math.max(0.5, lip.y - foot.y)
  const dirX = foot.x - lip.x
  const dirZ = foot.z - lip.z
  const reach = Math.hypot(dirX, dirZ) || 1
  const fx = dirX / reach
  const fz = dirZ / reach
  // 横向（水帘的宽）
  const ax = -fz
  const az = fx
  const ROWS = Math.max(6, Math.min(48, Math.round(drop / 1.5)))
  const COLS = 6
  const pos: number[] = []
  const uv: number[] = []
  const nor: number[] = []
  const idx: number[] = []
  let len = 0
  let prev: THREE.Vector3 | null = null
  for (let r = 0; r <= ROWS; r++) {
    const s = r / ROWS
    // 抛物线：水平走的距离 ∝ √(落差)
    const y = lip.y - drop * s
    let out = reach * Math.sqrt(s)
    const half = (width / 2) * (1 + 0.35 * s)
    // 离崖壁至少半米：沿水平方向往外推，直到各列都在地形之外
    for (let it = 0; it < 30; it++) {
      let inside = false
      for (let c = 0; c <= COLS; c++) {
        const k = (c / COLS - 0.5) * 2 * half
        const px = lip.x + fx * out + ax * k
        const pz = lip.z + fz * out + az * k
        if (g.world.heightAt(px, pz) > y - 0.5 && s > 0.02) inside = true
      }
      if (!inside) break
      out += 0.4
    }
    const cx = lip.x + fx * out
    const cz = lip.z + fz * out
    const here = new THREE.Vector3(cx, y, cz)
    if (prev) len += here.distanceTo(prev)
    prev = here
    for (let c = 0; c <= COLS; c++) {
      const uu = c / COLS
      const k = (uu - 0.5) * 2 * half
      // 微微向外鼓：侧着看也不至于成一条线
      const bulge = 0.25 * width * (1 - (2 * uu - 1) ** 2) * (0.3 + s)
      pos.push(cx + ax * k + fx * bulge, y, cz + az * k + fz * bulge)
      uv.push(uu, s)
      nor.push(-fx, 0, -fz)
    }
  }
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const a = r * (COLS + 1) + c
      const b = a + COLS + 1
      idx.push(a, b, a + 1, a + 1, b, b + 1)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  geo.setIndex(idx)
  geo.computeBoundingSphere()
  return { geo, len }
}

// ───────────────────────────── 系统 ─────────────────────────────

export default function createWater(g: Game): System {
  return {
    name: 'water',
    init() {
      const map = bakeWaterMap(g)
      waterInfo.map = map
      // 调试用：game.env.water
      ;(g.env as unknown as { water?: typeof waterInfo }).water = waterInfo
      WATER_U.uWaterMap.value = map.tex
      WATER_U.uWaterBox.value.copy(map.box)
      loadInkTex(g, 'f2-waves.png', (t) => (WATER_U.uWaveTex.value = t))
      loadInkTex(g, 'f2-torrent.png', (t) => (WATER_U.uTorrentTex.value = t))

      const falls = g.world.layout.landmarks.filter((l) => l.kind === 'waterfall' && l.end)
      falls.slice(0, 4).forEach((f, i) => {
        WATER_U.uFallFoot.value[i].set(f.end!.x, f.end!.y, f.end!.z, f.scale ?? 3)
      })

      const mat = makePaintMaterial({
        name: 'water',
        id: 3,
        fragment: WATER_FRAG,
        uniforms: WATER_U,
      })
      for (const w of g.world.layout.waters) {
        // 大湖用一块大圆；圆心处密一些（近处的水面）
        const geo = new THREE.CircleGeometry(w.radius, w.radius > 100 ? 128 : 48)
        geo.rotateX(-Math.PI / 2)
        const mesh = new THREE.Mesh(geo, mat)
        mesh.position.set(w.center.x, w.level, w.center.y)
        mesh.name = `water-${w.id}`
        mesh.renderOrder = 1
        g.scene.add(mesh)
      }

      let fi = 0
      const drop = (f: Landmark) => f.pos.y - f.end!.y
      for (const f of falls) {
        const { geo, len } = buildFallGeometry(g, f)
        const fm = makePaintMaterial({
          name: `fall-${f.id}`,
          id: 5,
          fragment: FALL_FRAG,
          uniforms: { ...WATER_U, uFallLen: { value: len }, uFallW: { value: f.scale ?? 3 }, uFallSeed: { value: (fi++ * 0.37) % 1 }, uFallGap: { value: drop(f) > 12 ? 1 : 0.62 } },
          side: THREE.DoubleSide,
          alphaTest: true,
        })
        const mesh = new THREE.Mesh(geo, fm)
        mesh.name = `fall-${f.id}`
        mesh.renderOrder = 1
        g.scene.add(mesh)
      }
    },
  }
}
