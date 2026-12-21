// 砚池：墨猪的场地。系统 'arenas'，排在 'seats' 之后、'colliders' 之前（init 里登记碰撞体）。
//
// 矩形 x∈[-188,-152]、z∈[288,312] 是一道朝南落下去的山脊坡：北沿地面约 28，南沿约 16。
// 不平，所以场地本身就是一方“巨砚”：砚面平在 FLOOR_Y，比矩形里最高的地还高一点；北沿接砚堂的门槛，
// 东、西、南三面起一道砚边（人得跳才过得去，免得一个让把自己让下台去）；南头挖一个墨池，墨猪卧在里面。
// 砚的四壁一直埋进坡里，南面立起来十来米，底下是竹林。矩形没挪。
//
// 场里六丛竹桩（“以竹为骨”）：每丛一个专门的圆柱碰撞体（tag 'mozhu-post'），墨猪滚进去就被串住。
// 砚外西、南两面一圈竹林，挡住砚台的脚，也给远看一个竹里的砚。
// 墨猪石的碰撞体也在这里先登记（tag 'mozhu-stone'），没打赢之前用 Queries.mask 当它不存在。
//
// 其余模块读这里导出的 ARENA / POSTS / STONE 和 arena（池子的墨、干、清，竹桩摇，墨猪石的碰撞开关）。

import * as THREE from 'three'
import { mulberry32 } from '../core/math'
import type { Game, System } from '../core/types'
import { addCamColumn, addCamFence } from '../player/camera'
import { Queries } from '../player/controller'
import { buildBamboo, makeLeafMaterial } from '../props/leafy'
import { makePaintMaterial } from '../render/materials'
import { addStone, mozhuDone, stoneTick } from './boss/mozhu-scenes'
import { addNavFloorHint } from './nav'

/** 场地：矩形、砚面高、砚边、墨池（世界坐标，米） */
export const ARENA = {
  x0: -188,
  x1: -152,
  z0: 288,
  z1: 312,
  cx: -170,
  cz: 300,
  /** 砚面（平的那一大片）的高 */
  floorY: 28.35,
  /** 东、西、南三面砚边：宽、高 */
  rimW: 1.5,
  rimH: 0.85,
  /** 墨池：椭圆的心、半轴、深（砚面以下）、池壁的坡宽（按半轴的比例） */
  pool: { x: -170, z: 306.6, ax: 10, az: 3.3, depth: 0.62, wall: 0.42 },
  /** 研墨磨出来的圈痕的心（砚堂正中） */
  grind: { x: -170, z: 296.5 },
  /** 主角跨过这条线（z 大于它、又在矩形里）就开打 */
  gateZ: 289,
} as const

/** 砚面以内（砚边里面）墨猪能待的范围 */
export const INNER = {
  x0: ARENA.x0 + ARENA.rimW,
  x1: ARENA.x1 - ARENA.rimW,
  z0: ARENA.z0 + 0.3,
  z1: ARENA.z1 - ARENA.rimW,
}

export interface Post {
  x: number
  z: number
  /** 圆柱碰撞体的半径（也是串住的判定） */
  r: number
  /** 这丛竹子的竹竿散开多远（画“竹骨透出来”的范围） */
  spread: number
}

/** 六丛竹桩：绕着场子一圈，中间留空。离池子、门槛都有几步 */
export const POSTS: Post[] = [
  { x: -181.5, z: 292.6, r: 0.6, spread: 1.15 },
  { x: -158.5, z: 292.6, r: 0.6, spread: 1.15 },
  { x: -184.3, z: 301.2, r: 0.6, spread: 1.15 },
  { x: -155.7, z: 301.2, r: 0.6, spread: 1.15 },
  { x: -182.6, z: 308.4, r: 0.6, spread: 1.15 },
  { x: -157.4, z: 308.4, r: 0.6, spread: 1.15 },
]

/** 墨猪石：赢了以后墨猪塌在这里（池北沿正中），面朝北 */
export const STONE = { x: -170, z: 301.7, rx: 1.35, rz: 1.15, top: 1.05, yaw: 0 }

/** 砚面在 (x, z) 的高（场地里；场外返回 -Infinity） */
export function floorAt(x: number, z: number): number {
  const A = ARENA
  if (x < A.x0 || x > A.x1 || z < A.z0 || z > A.z1) return -Infinity
  let y = A.floorY
  // 北沿（门槛）：一点倒角
  const dn = z - A.z0
  if (dn < 0.35) y -= 0.1 * (1 - dn / 0.35) ** 2
  // 砚边：东、西、南
  const d = Math.min(x - A.x0, A.x1 - x, A.z1 - z)
  if (d < A.rimW + 0.3) {
    y += A.rimH * smooth(A.rimW + 0.2, A.rimW - 0.06, d)
    if (d < 0.3) y -= 0.16 * (1 - d / 0.3) ** 2
  }
  // 墨池
  const s = poolS(x, z)
  if (s < 1) y -= A.pool.depth * smooth(1, 1 - A.pool.wall, s)
  return y
}

/** 墨池的“半径”：1 = 池边，0 = 池心 */
export function poolS(x: number, z: number): number {
  const P = ARENA.pool
  return Math.hypot((x - P.x) / P.ax, (z - P.z) / P.az)
}

export function inArena(x: number, z: number, margin = 0): boolean {
  return x >= ARENA.x0 - margin && x <= ARENA.x1 + margin && z >= ARENA.z0 - margin && z <= ARENA.z1 + margin
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

// ───────────────────────────── 对外的状态 ─────────────────────────────

/** 砚面上的墨迹：每格 0.25 米，R = 湿（慢慢干），G = 干了留下的淡痕（一直在） */
const STAIN_W = 144
const STAIN_H = 96
const stainData = new Uint8Array(STAIN_W * STAIN_H * 4)
const stainTex = new THREE.DataTexture(stainData, STAIN_W, STAIN_H, THREE.RGBAFormat)
stainTex.magFilter = THREE.LinearFilter
stainTex.minFilter = THREE.LinearFilter
stainTex.needsUpdate = true
let stainDirty = false
let stainAny = false

/** 池子、竹桩、墨猪石的开关（墨猪的大脑与过场写，这里每帧推给材质） */
export const arena = {
  /** 在砚面上落一块墨（x, z 处，半径 r 米，浓 amt 0..1）。滚过去是一道，墨浪是一圈 */
  stain(x: number, z: number, r: number, amt = 1): void {
    const A = ARENA
    const cx = ((x - A.x0) / (A.x1 - A.x0)) * STAIN_W
    const cz = ((z - A.z0) / (A.z1 - A.z0)) * STAIN_H
    const rr = (r / (A.x1 - A.x0)) * STAIN_W
    const i0 = Math.max(0, Math.floor(cx - rr - 1))
    const i1 = Math.min(STAIN_W - 1, Math.ceil(cx + rr + 1))
    const j0 = Math.max(0, Math.floor(cz - rr - 1))
    const j1 = Math.min(STAIN_H - 1, Math.ceil(cz + rr + 1))
    if (i0 > i1 || j0 > j1) return
    const a = Math.min(1, amt) * 255
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(i + 0.5 - cx, j + 0.5 - cz) / Math.max(0.5, rr)
        if (d >= 1) continue
        const k = (j * STAIN_W + i) * 4
        const w = a * Math.min(1, (1 - d) * 2.2)
        if (w > stainData[k]) stainData[k] = w
        const dry = w * 0.55
        if (dry > stainData[k + 1]) stainData[k + 1] = dry
      }
    }
    stainDirty = true
    stainAny = true
  },
  /** 擦掉（新开、测试） */
  clearStains(): void {
    stainData.fill(0)
    stainDirty = true
    stainAny = false
  },
  /** 池里的墨：1 满（深墨），0 没了 */
  ink: 1,
  /** 第三幕：池子干了（0..1） */
  dry: 0,
  /** 赢了以后：清水（0..1） */
  clear: 0,
  /** 池面的涟漪：墨猪在池里动的时候 */
  ripple: new THREE.Vector4(-170, 306.6, -100, 0),
  /** 每丛竹桩的摇（0..1，自己衰减）与方向 */
  shake: POSTS.map(() => ({ amt: 0, dx: 0, dz: 0, t: 0 })),
  /** 墨猪石的碰撞体开着没有 */
  stoneSolid: false,
  /** 摇一丛竹桩（墨猪撞上去、串住、挣开） */
  shakePost(i: number, amt: number, dx: number, dz: number): void {
    const s = arena.shake[i]
    if (!s) return
    const l = Math.hypot(dx, dz) || 1
    s.amt = Math.max(s.amt, amt)
    s.dx = dx / l
    s.dz = dz / l
    s.t = 0
  },
  /** 起一圈涟漪（池里） */
  stir(x: number, z: number, amp: number, now: number): void {
    arena.ripple.set(x, z, now, amp)
  },
}

/** 回到开打前（新开档、测试） */
export function resetArenaState(): void {
  arena.clearStains()
  arena.ink = 1
  arena.dry = 0
  arena.clear = 0
  arena.stoneSolid = false
}

// ───────────────────────────── 几何 ─────────────────────────────

/** 砚台：顶面一张网格（砚面、砚边、墨池一起）+ 四壁埋进坡里 */
function slabGeometry(g: Game, step: number, collider: boolean): THREE.BufferGeometry {
  const A = ARENA
  const nx = Math.round((A.x1 - A.x0) / step)
  const nz = Math.round((A.z1 - A.z0) / step)
  const pos: number[] = []
  const nor: number[] = []
  const uv: number[] = []
  const idx: number[] = []
  const e = 0.05
  const vtx = (x: number, y: number, z: number, n: THREE.Vector3) => {
    pos.push(x, y, z)
    nor.push(n.x, n.y, n.z)
    uv.push(x, z)
    return pos.length / 3 - 1
  }
  const n = new THREE.Vector3()
  const topNormal = (x: number, z: number) => {
    const xa = Math.max(A.x0, x - e)
    const xb = Math.min(A.x1, x + e)
    const za = Math.max(A.z0, z - e)
    const zb = Math.min(A.z1, z + e)
    const gx = (floorAt(xb, z) - floorAt(xa, z)) / (xb - xa)
    const gz = (floorAt(x, zb) - floorAt(x, za)) / (zb - za)
    return n.set(-gx, 1, -gz).normalize()
  }
  // 顶面
  const base = 0
  for (let j = 0; j <= nz; j++) {
    for (let i = 0; i <= nx; i++) {
      const x = A.x0 + (i / nx) * (A.x1 - A.x0)
      const z = A.z0 + (j / nz) * (A.z1 - A.z0)
      vtx(x, floorAt(x, z), z, topNormal(x, z))
    }
  }
  const at = (i: number, j: number) => base + j * (nx + 1) + i
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      // 对角线顺着池子的弧换向，池边不起锯齿
      const a = at(i, j)
      const b = at(i + 1, j)
      const c = at(i + 1, j + 1)
      const d = at(i, j + 1)
      if ((i + j) % 2 === 0) idx.push(a, d, c, a, c, b)
      else idx.push(a, d, b, b, d, c)
    }
  }
  // 四壁：顺着顶面的外沿，一直埋到坡下 1.2 米
  const wall = (pts: [number, number][], out: THREE.Vector3) => {
    const top: number[] = []
    const bot: number[] = []
    for (const [x, z] of pts) {
      const yt = floorAt(x, z)
      const yb = Math.min(yt - 0.5, g.world.heightAt(x, z) - 1.2)
      top.push(vtx(x, yt, z, out))
      bot.push(vtx(x, yb, z, out))
    }
    for (let k = 0; k < pts.length - 1; k++) idx.push(top[k], bot[k], bot[k + 1], top[k], bot[k + 1], top[k + 1])
  }
  const edge = (fx: (t: number) => [number, number], count: number) => Array.from({ length: count + 1 }, (_, k) => fx(k / count))
  // 法线朝外；顶点按逆时针（从外面看）排
  wall(edge((t) => [A.x1 - t * (A.x1 - A.x0), A.z0], nx), new THREE.Vector3(0, 0, -1))
  wall(edge((t) => [A.x0 + t * (A.x1 - A.x0), A.z1], nx), new THREE.Vector3(0, 0, 1))
  wall(edge((t) => [A.x0, A.z0 + t * (A.z1 - A.z0)], nz), new THREE.Vector3(-1, 0, 0))
  wall(edge((t) => [A.x1, A.z1 - t * (A.z1 - A.z0)], nz), new THREE.Vector3(1, 0, 0))
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  if (!collider) {
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  }
  geo.setIndex(idx)
  return geo
}

const SLAB_FRAG = /* glsl */ `
uniform float uPoolDry;
uniform float uPoolInk;
uniform float uPoolClear;
uniform sampler2D uStain;
const vec2 POOL_C = vec2(${ARENA.pool.x.toFixed(2)}, ${ARENA.pool.z.toFixed(2)});
const vec2 POOL_R = vec2(${ARENA.pool.ax.toFixed(2)}, ${ARENA.pool.az.toFixed(2)});
const vec2 GRIND = vec2(${ARENA.grind.x.toFixed(2)}, ${ARENA.grind.z.toFixed(2)});
const vec4 BOX = vec4(${ARENA.x0.toFixed(2)}, ${ARENA.x1.toFixed(2)}, ${ARENA.z0.toFixed(2)}, ${ARENA.z1.toFixed(2)});
const float FLOOR_Y = ${ARENA.floorY.toFixed(3)};
const float RIM_W = ${ARENA.rimW.toFixed(3)};
const vec3 L_PAINT = vec3(-0.545, 0.640, 0.542);

/** 一条宽 w 的线（d 到线心），按屏幕导数抗锯齿 */
float aaLine(float d, float w) {
  float fw = max(fwidth(d), 1e-5);
  return 1.0 - smoothstep(w - fw * 0.75, w + fw * 0.75, d);
}

void paint(inout vec3 col, inout float line, vec3 N) {
  vec3 wp = vWorldPos;
  float dist = distance(wp, uCamPos);
  float lit = dot(N, L_PAINT) * 0.5 + 0.5;
  float n1 = surfNoise(wp * 0.3, 1.6);
  float n2 = surfNoise(wp * 1.4 + 3.0, 0.6);
  float side = 1.0 - smoothstep(0.35, 0.7, N.y);
  float ps = length((wp.xz - POOL_C) / POOL_R);
  float rimD = min(min(wp.x - BOX.x, BOX.y - wp.x), BOX.w - wp.z);

  if (side < 0.5) {
    // 砚面：磨得发亮的淡墨石，几圈研墨的旧痕，越近池子墨迹越多
    float v = 0.80 + 0.07 * (n1 - 0.5) + 0.035 * (n2 - 0.5);
    float r = length(wp.xz - GRIND);
    float rings = 1.0 - smoothstep(0.0, 0.22, abs(fract(r * 0.33 + n1 * 0.35) - 0.5));
    v -= 0.045 * rings * smoothstep(11.0, 2.0, r);
    // 池北沿：溅出来、干在砚面上的墨
    float splash = smoothstep(2.4, 1.0, ps) * smoothstep(0.55, 0.75, surfNoise(wp * 0.9 + 11.0, 0.8));
    v -= 0.22 * splash * (1.0 - uPoolClear * 0.7);
    // 砚边：顶上深一点，靠里一道阴刻的线
    float rim = 1.0 - smoothstep(RIM_W - 0.05, RIM_W + 0.25, rimD);
    v -= 0.07 * rim;
    float groove = aaLine(abs(rimD - (RIM_W - 0.35)), 0.025) * step(0.0, wp.y - FLOOR_Y - 0.4);
    v -= 0.25 * groove * smoothstep(60.0, 20.0, dist);
    // 墨迹：墨猪走过、滚过、墨浪推过的地方。湿的是一片浓墨（边上被绢丝撕毛），干了留一层淡痕
    vec2 suv = vec2((wp.x - BOX.x) / (BOX.y - BOX.x), (wp.z - BOX.z) / (BOX.w - BOX.z));
    float jitter = (surfNoise(wp * 2.3 + 5.0, 0.35) - 0.5) * 0.35;
    vec2 st = texture(uStain, suv).rg;
    // 湿墨是一层罩上去的淡墨，边上积一线深的水痕（不是一摊柏油）；干了只剩一层更淡的影子
    vec2 we = washEdge(st.r + jitter, 0.1, 0.55);
    float mark = smoothstep(0.1, 0.4, st.g + jitter * 0.8);
    v = mix(v, v - 0.12, mark);
    v = mix(v, 0.3 + 0.12 * n2, we.x * 0.8);
    v -= 0.2 * we.y;
    // 池里：池壁、池底。有墨时看不见（墨面盖着）；干了是一层龟裂的干墨，清了是淡淡的石底
    float pool = 1.0 - smoothstep(0.97, 1.02, ps);
    // 干了：一饼哑光的干墨，几道大的龟裂（淡线），旧水线处积一圈深的墨渍
    float crack = aaLine(abs(surfNoise(wp, 1.1) - 0.5), 0.012) * smoothstep(0.95, 0.75, ps);
    float tide = smoothstep(0.1, 0.0, abs(ps - 0.86));
    float dried = 0.34 + 0.07 * n1 + crack * 0.2 - tide * 0.14;
    float clean = 0.62 + 0.1 * n1;
    float pv = mix(mix(0.18, dried, uPoolDry), clean, uPoolClear);
    v = mix(v, pv, pool);
    // 体积：顶面只有极淡的一层
    v -= 0.05 * (1.0 - washRamp(lit));
    col = inkWash(v);
    line = 0.75;
    lbLineN = vec3(0.0, 1.0, 0.0);
  } else {
    // 四壁：一整块砚石的侧面，斧劈皴，越往下越淡（埋进坡里，和地一起化开）
    float below = clamp((FLOOR_Y - wp.y) / 12.0, 0.0, 1.0);
    float form = washRamp(lit) + (n1 - 0.5) * 0.25;
    float v = mix(0.46, 0.84, clamp(form, 0.0, 1.0)) + below * 0.18;
    vec4 cs = cunInk(wp, N, dist, vec3(0.45, 0.85, 0.0) * (1.0 - below * 0.7));
    col = inkWash(v);
    col = mix(col, mix(INK, col * 0.5, 0.3), max(cs.r * 0.6, cs.g * 0.85));
    // 石青：歙石那一点青黑（找到石青才有）
    col = layPigment(col, granulate(mix(C_AZURITE_PALE, C_AZURITE, 0.3), wp, dist), 0.22 * (1.0 - below), PIG_BLUE, wp);
    line = 0.9;
  }
}
`

const POOL_FRAG = /* glsl */ `
uniform float uPoolInk;
uniform float uPoolClear;
uniform vec4 uRipple;
const vec2 POOL_C = vec2(${ARENA.pool.x.toFixed(2)}, ${ARENA.pool.z.toFixed(2)});
const vec2 POOL_R = vec2(${ARENA.pool.ax.toFixed(2)}, ${ARENA.pool.az.toFixed(2)});
float aaLine(float d, float w) {
  float fw = max(fwidth(d), 1e-5);
  return 1.0 - smoothstep(w - fw * 0.75, w + fw * 0.75, d);
}
void paint(inout vec3 col, inout float line, vec3 N) {
  vec3 wp = vWorldPos;
  float dist = distance(wp, uCamPos);
  vec3 V = normalize(uCamPos - wp);
  float n1 = surfNoise(wp * 0.4, 1.4);
  // 墨：焦墨，近边一圈更浓（湿边）；斜看时泛一层淡淡的绢色（墨面的光，不是高光）
  float ps = length((wp.xz - POOL_C) / POOL_R);
  float edge = smoothstep(0.8, 1.0, ps);
  float sheen = pow(1.0 - clamp(V.y, 0.0, 1.0), 3.0) * 0.35;
  float v = 0.05 + 0.05 * n1 + sheen - edge * 0.04;
  // 涟漪：从墨猪身边一圈圈荡开
  float r = length(wp.xz - uRipple.xy);
  float age = max(0.0, uTime - uRipple.z);
  float front = age * 2.2;
  float ring = aaLine(abs(r - front), 0.06) + aaLine(abs(r - front * 0.62), 0.05) * 0.6;
  v += 0.22 * ring * uRipple.w * exp(-age * 0.6) * smoothstep(0.0, 1.0, r);
  vec3 ink = inkWash(v);
  // 清水：留白的绢，几道细细的水纹，有石青就染一点
  // 几道细的水纹，断断续续（不是一圈圈满的环）；靠池壁一圈淡淡的深，看得出是一池水，不是一个洞
  float wav = aaLine(abs(fract(wp.z * 0.75 + 0.35 * sin(wp.x * 0.45 + uTime * 0.35) + n1 * 0.8) - 0.5), 0.035);
  wav *= smoothstep(0.42, 0.6, surfNoise(wp * 0.7 + vec3(uTime * 0.05, 0.0, 0.0), 1.2));
  float wv = 0.86 + 0.04 * n1 - 0.22 * wav * smoothstep(50.0, 12.0, dist) - smoothstep(0.7, 1.0, ps) * 0.16;
  vec3 water = inkWash(wv);
  water = layPigment(water, C_AZURITE_PALE, 0.25 + 0.2 * edge, PIG_BLUE, wp);
  col = mix(ink, water, uPoolClear);
  line = mix(0.6, 0.3, uPoolClear);
  lbLineN = vec3(0.0, 1.0, 0.0);
}
`

/** 墨池的面：一张椭圆片，高度跟着墨多少走 */
function poolGeometry(): THREE.BufferGeometry {
  const geo = new THREE.CircleGeometry(1, 64)
  geo.rotateX(-Math.PI / 2)
  geo.scale(ARENA.pool.ax * 0.985, 1, ARENA.pool.az * 0.985)
  return geo
}

/** 一个竖着的低模圆柱（碰撞体） */
function cylinder(x: number, y0: number, z: number, r: number, h: number): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(r, r, h, 10, 1, false)
  geo.translate(x, y0 + h / 2, z)
  return geo
}

/** 墨猪石的碰撞体：一块扁圆的石头（低模） */
export function stoneColliderGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 10, 6)
  const P = geo.getAttribute('position') as THREE.BufferAttribute
  for (let i = 0; i < P.count; i++) {
    const y = P.getY(i)
    // 顶削平，底埋进砚面
    const yy = y > 0.55 ? 0.55 + (y - 0.55) * 0.1 : y
    P.setXYZ(i, P.getX(i) * STONE.rx, ((yy + 1) / 1.555) * (STONE.top + 0.2) - 0.2, P.getZ(i) * STONE.rz)
  }
  geo.translate(STONE.x, ARENA.floorY, STONE.z)
  return geo
}

// ───────────────────────────── 系统 ─────────────────────────────

const STONE_TAG = 'mozhu-stone'
/** 门口（砚堂的门槛外一步，歇处在这附近） */
export const GATE = new THREE.Vector3(-170, 28.3, 286.4)

/**
 * 门口站得住的高度。砚堂前廊（台基面 29.94）正好盖住 (−170, 286.4)，
 * 按 28.3 挪过去人就嵌在台基里（探针：读档后 y 28.52、头顶 1.4 米就是台基面，一推摇杆从台基里走出来）。
 * 从上往下一层层找，取最低的、头顶空得出 2 米的那一层（同 levels/rest.ts 找歇处落脚的办法），不低于地形
 */
function gateStand(g: Game): THREE.Vector3 {
  const out = GATE.clone()
  const h = g.world.heightAt(out.x, out.z)
  const bvh = g.world.collider
  if (!bvh) return out
  const q = new Queries()
  q.bvh = bvh
  let best = Math.max(h, out.y)
  let top = Math.max(h, out.y) + 8
  for (let k = 0; k < 8 && top > h - 0.5; k++) {
    if (!q.raycast(out.x, top, out.z, 0, -1, 0, top - h + 0.5, true)) break
    const y = q.hitPoint.y
    if (y >= h - 0.05 && !q.raycast(out.x, y + 0.05, out.z, 0, 1, 0, 2, false)) best = Math.max(y, h)
    top = y - 0.05
  }
  out.y = best
  return out
}

export default function createArenas(g: Game): System {
  let slabMat: THREE.ShaderMaterial | null = null
  let poolMat: THREE.ShaderMaterial | null = null
  let pool: THREE.Mesh | null = null
  const bamboo: { mesh: THREE.InstancedMesh; list: { i: number; post: number; m: THREE.Matrix4 }[] }[] = []
  let stoneMaskOk = false
  let booted = false
  let stainT = 0
  let stainUp = 0
  let stoneMaskOn: boolean | null = null
  const shakeM = new THREE.Matrix4()
  const shakeQ = new THREE.Quaternion()
  const axis = new THREE.Vector3()

  const uniforms = {
    uPoolDry: { value: 0 },
    uPoolInk: { value: 1 },
    uPoolClear: { value: 0 },
    uRipple: { value: arena.ripple },
    uStain: { value: stainTex },
  }

  /** 墨猪石的碰撞：Queries.mask 里这一段设成 1（当它不存在）或 0（照常） */
  const applyStoneMask = (): boolean => {
    const bvh = g.world.collider
    const range = g.world.colliderRange?.(STONE_TAG)
    if (!bvh || !range) return false
    const total = bvh.geometry.getAttribute('position').count
    if (!Queries.mask || Queries.mask.length < total) {
      const m = new Uint8Array(total)
      if (Queries.mask) m.set(Queries.mask.subarray(0, Math.min(total, Queries.mask.length)))
      Queries.mask = m
    }
    Queries.mask.fill(arena.stoneSolid ? 0 : 1, range[0], range[1])
    Queries.maskRev++
    stoneMaskOn = arena.stoneSolid
    return true
  }

  return {
    name: 'arenas',
    init() {
      resetArenaState()
      const rng = mulberry32(4243)
      // 走格烘焙认砚面（nav 在 arenas 之后 init、烘焙）
      addNavFloorHint(floorAt)

      // 砚台
      slabMat = makePaintMaterial({ name: 'mozhu-inkstone', id: 180, fragment: SLAB_FRAG, uniforms })
      const slab = new THREE.Mesh(slabGeometry(g, 0.25, false), slabMat)
      slab.name = 'mozhu-inkstone'
      g.scene.add(slab)
      g.world.addCollider(slabGeometry(g, 0.5, true), undefined, 'mozhu-inkstone')

      // 墨池的面
      poolMat = makePaintMaterial({ name: 'mozhu-pool', id: 182, fragment: POOL_FRAG, uniforms })
      pool = new THREE.Mesh(poolGeometry(), poolMat)
      pool.name = 'mozhu-pool'
      pool.position.set(ARENA.pool.x, ARENA.floorY - 0.1, ARENA.pool.z)
      g.scene.add(pool)

      // 竹：场里六丛竹桩 + 砚外西、南两面
      const outer: [number, number][] = []
      // 西面一排从门槛线以南起（z ≥ 288 以北是砚堂、竹径，不往那边种、不放碰撞体）
      for (let k = 0; k < 9; k++) {
        const z = 289 + k * 3.3 + (rng() - 0.5) * 1.6
        outer.push([ARENA.x0 - 2.2 - rng() * 3.5, z])
      }
      for (let k = 0; k < 10; k++) {
        const x = ARENA.x0 + 1 + k * 3.7 + (rng() - 0.5) * 1.8
        outer.push([x, ARENA.z1 + 2.2 + rng() * 3.8])
      }
      const kinds = [buildBamboo(701, 'hi', 1).build(), buildBamboo(733, 'hi', 0.85).build()]
      const lists: { i: number; post: number; m: THREE.Matrix4 }[][] = [[], []]
      const put = (x: number, y: number, z: number, s: number, post: number) => {
        const k = Math.floor(rng() * 2)
        const m = new THREE.Matrix4().compose(
          new THREE.Vector3(x, y, z),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng() * Math.PI * 2),
          new THREE.Vector3(s, s * (0.9 + rng() * 0.2), s),
        )
        lists[k].push({ i: lists[k].length, post, m })
      }
      POSTS.forEach((p, i) => {
        put(p.x, ARENA.floorY - 0.05, p.z, 1.2, i)
        g.world.addCollider(cylinder(p.x, ARENA.floorY - 0.4, p.z, p.r, 6.5), undefined, 'mozhu-post')
        // 竹桩对镜头是“细”的（淡掉，不把镜头挤到人背上）
        addCamColumn(p.x, p.z, p.r, ARENA.floorY - 0.4, ARENA.floorY + 6.1)
      })
      for (const [x, z] of outer) {
        const y = g.world.heightAt(x, z)
        put(x, y, z, 0.95 + rng() * 0.35, -1)
        g.world.addCollider(cylinder(x, y - 1, z, 0.4, 5), undefined, 'mozhu-bamboo')
        addCamColumn(x, z, 0.4, y - 1, y + 4)
      }
      // 打墨猪时镜头不退进砚堂前廊（檐柱切开画面、看见地砖）。
      // 南檐口 287.9，栅在 288.5；人贴着门槛站时最少还能退 2.5 米
      addCamFence({ x0: ARENA.x0 - 2, x1: ARENA.x1 + 2, z: ARENA.z0 + 0.5, min: 2.5, on: () => g.combat?.encounter === 'mozhu' })
      const bamMat = makeLeafMaterial('mozhu-bamboo', 186, 'bamboo')
      kinds.forEach((geo, k) => {
        const list = lists[k]
        const mesh = new THREE.InstancedMesh(geo, bamMat, Math.max(1, list.length))
        mesh.name = `mozhu-bamboo-${k}`
        mesh.count = list.length
        for (const e of list) mesh.setMatrixAt(e.i, e.m)
        mesh.instanceMatrix.needsUpdate = true
        mesh.computeBoundingSphere()
        g.scene.add(mesh)
        bamboo.push({ mesh, list })
      })

      // 墨猪石的碰撞体（先登记，赢了才实）
      g.world.addCollider(stoneColliderGeometry(), undefined, STONE_TAG)
    },
    update(dt) {
      // 墨猪：没赢就让它卧在池里（一直在，回望坡、画室都望得见）；赢了只留墨猪石
      if (g.player) {
        if (!booted) {
          booted = true
          const done = mozhuDone(g)
          if (done) {
            addStone(g, false)
            arena.stoneSolid = true
            arena.clear = 1
            arena.ink = 0
          } else {
            // 读档时人在砚上（打到一半退出）：回到门口，面朝砚池
            const p = g.player.state.position
            if (inArena(p.x, p.z) && p.z > ARENA.gateZ - 0.5) g.player.teleport(gateStand(g), Math.PI)
          }
        }
        // 人走近了（150 米内）才把墨猪生出来；生了就一直在（离场、走远都记得打到第几幕），赢了才拿掉
        const pp = g.player.state.position
        const near = Math.hypot(pp.x - ARENA.cx, pp.z - ARENA.cz) < 150
        if (near && !mozhuDone(g) && g.enemies && !g.enemies.list().some((e) => e.combatant.id === 'mozhu' || e.combatant.id === 'mozhu-b')) {
          try {
            g.enemies.spawnSync('mozhu', new THREE.Vector3(ARENA.pool.x, floorAt(ARENA.pool.x, ARENA.pool.z), ARENA.pool.z), { id: 'mozhu', encounter: 'mozhu', yaw: 0 })
          } catch {
            // 模块还没预载好：下一帧再来
          }
        }
        stoneTick(g)
      }

      // 合并碰撞体以后才有 BVH：第一帧把墨猪石那一段屏蔽掉；之后开关变了再写
      if (!stoneMaskOk) stoneMaskOk = applyStoneMask()
      else if (stoneMaskOn !== arena.stoneSolid) applyStoneMask()

      // 墨迹慢慢干（约 16 秒），一秒传四次
      stainT += dt
      if (stainAny && stainT >= 0.25) {
        const dec = Math.round((stainT / 16) * 255)
        stainT = 0
        let any = false
        for (let k = 0; k < stainData.length; k += 4) {
          const r = stainData[k]
          if (r > 0) {
            stainData[k] = r > dec ? r - dec : 0
            any = true
          }
        }
        stainAny = any
        stainDirty = true
      }
      if (stainDirty) {
        stainUp += dt
        if (stainUp >= 0.1) {
          stainUp = 0
          stainDirty = false
          stainTex.needsUpdate = true
        }
      }
      uniforms.uPoolDry.value = arena.dry
      uniforms.uPoolInk.value = arena.ink
      uniforms.uPoolClear.value = arena.clear
      if (pool) {
        // 墨少了、干了：墨面往下沉；清水的面比墨面略低
        const level = ARENA.floorY - 0.1 - (1 - arena.ink) * (ARENA.pool.depth - 0.12) * (1 - arena.clear) - arena.clear * 0.06
        pool.position.y = level
        pool.visible = arena.ink > 0.02 || arena.clear > 0.02
      }

      // 竹桩：被撞、被串住时摇，自己衰减
      for (const b of bamboo) {
        let dirty = false
        for (const e of b.list) {
          if (e.post < 0) continue
          const s = arena.shake[e.post]
          if (s.amt <= 0 && s.t < 0) continue
          if (s.amt > 0) {
            s.t += dt
            const a = s.amt * Math.exp(-s.t * 2.2) * Math.sin(s.t * 13) * 0.09
            axis.set(s.dz, 0, -s.dx)
            shakeQ.setFromAxisAngle(axis, a)
            shakeM.makeRotationFromQuaternion(shakeQ)
            // 绕根部摇：先挪到原点、转、再挪回去
            const p = POSTS[e.post]
            const y0 = ARENA.floorY
            const m = new THREE.Matrix4().makeTranslation(p.x, y0, p.z).multiply(shakeM).multiply(new THREE.Matrix4().makeTranslation(-p.x, -y0, -p.z)).multiply(e.m)
            b.mesh.setMatrixAt(e.i, m)
            dirty = true
            if (s.t > 3) {
              s.amt = 0
              s.t = -1
              b.mesh.setMatrixAt(e.i, e.m)
            }
          }
        }
        if (dirty) b.mesh.instanceMatrix.needsUpdate = true
      }
    },
  }
}
