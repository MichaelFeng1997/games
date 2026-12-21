// 墨滴落在世界里的墨：脚下洇开的一圈、爬过的洇痕、打散后的墨摊、甩在岩壁上的墨、挨打溅的墨点，
// 还有点化以后留下的苔点（scenery 'moss' 用这里的 MossLayer 画）。
//
// 画法：全是“投在景物上的笔触”（makeStrokeMaterial，合成之后叠在画上，像最后添上去的几笔湿墨）。
//   每块墨一个正对镜头的四边形，盖住它那一团；片元里按景物深度还原出这个像素在世界里的点，
//   换到这块墨自己的平面坐标（法线 = 地面或岩面）里去画形状。离开这块平面（人的腿、石头的侧面）就不画：
//   所以墨摊顺着坡起伏，岩壁上的墨贴着崖面，人站在墨摊里脚也不会被染黑。
//   一层（一次绘制）放全部会消失的墨；苔点另一层（永久）。
//
// 玩法（在 enemies 的 fixedUpdate 里，按 paced 的时间）：
//   · 墨摊：脚踩在里面（地上）走得慢（×0.55，随墨干慢慢没那么黏），每秒掉 4 点形 × 难度的 damageTaken（无敌、god 时不掉）。
//     变慢经 PlayerApi.addMoveModifier 的 speedScale（原来是“包一层招式层钩子”；不在墨摊里返回 null，
//     控制器逐位照旧）。墨摊不致死：形掉到 1 点为止（倒下只能是疵打的，见 tickInk 里的注释）。
//   · 岩壁上的墨：手（脚上 1.35 米）按在墨里攀爬时，同一个修正给 staminaScale 2：控制器自己花的气（攀爬、湿岩、上纵）×2。
//     （原来是事后再扣一遍，连“啄”的气也翻倍；现在啄的气归招式层，不翻倍。）
//   · 声音：墨摊、岩壁的墨落下、主角踩进墨摊时发 'enemy:ink'。

import * as THREE from 'three'
import type { Game, MoveModifier } from '../core/types'
import { makeStrokeMaterial } from '../render/materials'
import { FX_VERT_COMMON, quadGeometry } from '../env/fx/lib'

export const INK_KIND = { HALO: 0, TRAIL: 1, PUDDLE: 2, SPLAT: 3, SPATTER: 4, MOSS: 5 } as const

/** 墨摊：最慢 ×0.55；每秒掉形 */
const PUDDLE_SLOW = 0.45
const PUDDLE_DRAIN = 4
/** 墨摊掉形掉到这里为止（不致死） */
const PUDDLE_FLOOR = 1
/** 墨摊多久干透（毫秒），最后 2 秒淡去 */
const PUDDLE_LIFE = 15000
/** 岩壁上的墨多久干透（毫秒） */
const SPLAT_LIFE = 26000

// ───────────────────────────── 画：投影笔触层 ─────────────────────────────

const DECAL_VERT = /* glsl */ `
attribute vec4 aC;
attribute vec4 aN;
attribute vec4 aT;
attribute vec4 aL;
out vec4 vC;
out vec4 vN;
out vec4 vT;
out vec4 vL;
${FX_VERT_COMMON}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  vC = aC; vN = aN; vT = aT; vL = aL;
  if (aC.w <= 0.0 || aL.x <= 0.002) { wp = vec3(0.0, -1e5, 0.0); return; }
  vec3 c = aC.xyz;
  // 墨的形状（瓣、洇开的边）最远伸到半径的 1.4 倍
  float R = aC.w * 1.45;
  float d = length(cameraPosition - c);
  // 球在画面上的投影比它在球心处的截面大一点：近看时放大
  float k = d > R * 1.05 ? d / sqrt(d * d - R * R) : 3.0;
  wp = c + (fxCamRight() * position.x + fxCamUp() * position.y) * R * k;
}
`

const DECAL_FRAG = /* glsl */ `
in vec4 vC;
in vec4 vN;
in vec4 vT;
in vec4 vL;
float dk(vec2 p, vec2 c, vec2 r) { vec2 d = (p - c) / r; return length(d); }
vec4 stroke() {
  float sz = sceneViewZ();
  vec3 P = cameraPosition + (vWorldPos - cameraPosition) * (sz / max(vViewZ, 1e-3));
  vec3 n = vN.xyz;
  vec3 dP = P - vC.xyz;
  float R = vC.w;
  float h = dot(dP, n);
  int kind = int(vN.w + 0.5);
  float thick = kind == 3 ? 0.35 * R + 0.15 : 0.18 * R + 0.06;
  if (abs(h) > thick) return vec4(0.0);
  // 景物这里的朝向：和墨的平面差太多（侧面、人腿）就不染
  vec3 sn = cross(dFdx(P), dFdy(P));
  float sl = length(sn);
  float facing = sl > 1e-9 ? abs(dot(sn / sl, n)) : 1.0;
  // 地上的墨只认和墨面几乎平行的地方（地形在一米内弯得很少）：疵的身子、人的鞋面、石头的侧面都不染；
  // 岩壁凹凸大，放宽些
  float face = kind == 3 ? smoothstep(0.45, 0.75, facing) : smoothstep(0.78, 0.93, facing);
  vec3 T = vT.xyz - n * dot(vT.xyz, n);
  T = length(T) > 1e-4 ? normalize(T) : normalize(cross(n, vec3(0.0, 0.0, 1.0)) + vec3(1e-4));
  vec3 B = cross(n, T);
  vec2 q = vec2(dot(dP, T), dot(dP, B)) / R;
  float r = length(q);
  float seed = vT.w;
  float alpha = vL.x;
  float age = vL.y;
  float dry = vL.z;
  float extra = vL.w;
  // 纸纤维：洇开的边不是圆的
  float ang = atan(q.y, q.x);
  float fib = tnoise(vec2(ang * 9.0 + seed * 31.0, r * 4.0 + seed * 7.0)) - 0.5;
  float fib2 = tnoise(P.xz * 9.0 + P.y * 5.0 + seed) - 0.5;
  vec3 col = INK;
  float a = 0.0;
  if (kind == 0) {
    // 脚下洇开的一圈：淡墨，边上毛
    float e = r + 0.08 * fib + 0.1 * fib2;
    a = (1.0 - smoothstep(0.3, 1.0, e)) * 0.5;
    col = inkWash(0.2 + 0.3 * smoothstep(0.2, 1.0, r));
  } else if (kind == 1) {
    // 洇痕：一滴墨滚过去，纸上留一道淡墨的干笔。前后几块首尾相叠、两头渐隐，连成一条不断的线
    // （原来是一块块分开的焦墨椭圆，游戏镜头里像一排脚印、一条虚线）。
    // 笔毛的丝按“沿走向的世界距离”取噪声，前后两块的接缝对得上；越干丝越断（飞白）
    float env = smoothstep(-1.0, -0.35, q.x) * (1.0 - smoothstep(0.35, 1.0, q.x));
    float hw = 0.3 + 0.05 * fib;
    float body = 1.0 - smoothstep(0.4, 1.0, abs(q.y) / hw + 0.12 * fib2);
    float along = dot(P, T);
    float hair = tnoise(vec2(along * 1.7, dot(dP, B) * 70.0 + 3.0));
    float hairs = smoothstep(0.3 + 0.3 * dry, 0.6 + 0.25 * dry, hair);
    a = body * env * mix(0.5, 0.3, dry) * mix(1.0, hairs, 0.3 + 0.6 * dry);
    col = inkWash(0.26 + 0.26 * dry);
  } else if (kind == 2) {
    // 墨摊：不规则的一摊，中间湿亮的焦墨，边上一圈积墨（水干时墨被推到边上），再外一圈洇进绢里
    float lobe = 0.16 * sin(ang * 3.0 + seed * 6.2) + 0.1 * sin(ang * 5.0 + seed * 2.3) + 0.12 * (tfbm(q * 1.7 + seed * 9.0) - 0.5);
    float e = r / (1.0 + lobe) + 0.05 * fib;
    float body = 1.0 - smoothstep(0.86, 0.94, e);
    float rim = smoothstep(0.62, 0.9, e) * body;
    float bleed = (1.0 - smoothstep(0.9, 1.08 + 0.12 * fib2, e)) * (1.0 - body);
    float wet = 1.0 - dry;
    float core = mix(0.02, 0.34, dry) + 0.06 * fib2 + dry * 0.18 * smoothstep(0.0, 0.4, tfbm(P.xz * 3.1 + seed) - 0.45);
    float tone = mix(core, 0.0, rim * mix(0.75, 0.95, dry));
    col = inkWash(tone);
    // 湿的时候中间偏一块淡（墨面映着绢，不是高光）
    float gleam = wet * (1.0 - smoothstep(0.0, 0.38, length(q - vec2(-0.18, 0.22)) + 0.12 * fib2)) * 0.35;
    col = mix(col, inkWash(0.55), gleam);
    a = max(body * mix(0.96, 0.82, dry), bleed * 0.42 * wet);
  } else if (kind == 3) {
    // 岩壁上的墨：一团甩上去的焦墨（边上洇开一圈淡的）、往外溅的墨点（顺着甩的方向拖成短尾）、往下淌的两三道（T 是崖面上的“下”）
    float ph1 = seed * 37.0, ph2 = seed * 71.0;
    float lobe = 0.12 * sin(ang * 3.0 + ph1) + 0.08 * sin(ang * 5.0 + ph2) + 0.05 * sin(ang * 8.0 + ph1 * 1.7) + 0.22 * (tfbm(q * 2.1 + seed * 5.0) - 0.5);
    float eb = r / (1.0 + lobe) + 0.05 * fib;
    float blot = 1.0 - smoothstep(0.4, 0.45, eb);
    float bleed = (1.0 - smoothstep(0.45, 0.6 + 0.06 * fib2, eb)) * (1.0 - blot);
    float dots = 0.0;
    for (int i = 0; i < 9; i++) {
      float fi = float(i);
      float an = seed * 40.0 + fi * 2.399 + 0.4 * sin(fi * 3.1);
      float rr = 0.55 + 0.42 * fract(sin(fi * 12.9 + seed * 78.2) * 437.5);
      vec2 dir = vec2(cos(an), sin(an));
      vec2 c = dir * rr;
      float sz = 0.018 + 0.04 * fract(sin(fi * 7.3 + seed * 3.1) * 912.1) * (1.1 - rr * 0.6);
      // 顺着甩出去的方向拖一点尾巴
      vec2 dq = q - c;
      float al = dot(dq, dir);
      float pe = dot(dq, vec2(-dir.y, dir.x));
      float tail = al < 0.0 ? al / (1.0 + 2.5 * sz / 0.05) : al;
      float e = length(vec2(tail * 0.8, pe)) / sz + 0.35 * (tnoise(dq * 40.0 + fi) - 0.5);
      dots = max(dots, 1.0 - smoothstep(0.75, 1.0, e));
    }
    float drip = 0.0;
    for (int i = 0; i < 2; i++) {
      float fi = float(i);
      // 一道长的偏一边，一道短的偏另一边（不对称，免得看成两条腿）
      float sgn = fi < 0.5 ? 1.0 : -1.0;
      float x0 = sgn * (0.06 + 0.22 * fract(sin(fi * 3.7 + seed * 19.1) * 735.3)) * (fract(seed * 3.3) < 0.5 ? 1.0 : -1.0);
      float L = (0.5 + 0.55 * fract(sin(fi * 5.1 + seed * 7.7) * 231.7)) * (fi < 0.5 ? 1.0 : 0.45);
      float qx = q.x - 0.28 - 0.06 * fi;
      // q.x 朝下为正；从墨团的下沿起
      float tt = clamp(qx / L, 0.0, 1.0);
      float w = mix(0.04, 0.012, sqrt(tt));
      float xw = q.y - x0 - 0.025 * sin(q.x * 6.0 + fi * 2.0 + seed * 9.0);
      float line = (1.0 - smoothstep(w * 0.55, w, abs(xw))) * smoothstep(-0.12, -0.02, qx) * step(qx, L);
      float bulb = 1.0 - smoothstep(0.018, 0.03, length(vec2(qx - L, xw)));
      drip = max(drip, max(line, bulb) * step(fi, 0.5 + step(0.35, fract(seed * 7.0))));
    }
    float m = max(blot, max(dots, drip * 0.92));
    col = inkWash(mix(0.02, 0.28, dry) + 0.07 * fib2);
    col = mix(col, inkWash(0.45), bleed * (1.0 - m));
    a = max(m * mix(0.96, 0.78, dry), bleed * 0.45 * (1.0 - dry));
  } else if (kind == 4) {
    // 挨打溅出的墨点
    float dots = 0.0;
    for (int i = 0; i < 6; i++) {
      float fi = float(i);
      float an = seed * 50.0 + fi * 1.9;
      float rr = 0.2 + 0.75 * fract(sin(fi * 9.9 + seed * 41.2) * 137.5);
      vec2 c = vec2(cos(an), sin(an) * 0.6) * rr + vec2(0.25, 0.0);
      float sz = 0.06 + 0.07 * fract(sin(fi * 3.3 + seed * 9.1) * 512.1);
      dots = max(dots, 1.0 - smoothstep(sz * 0.6, sz, length(q - c) + 0.02 * fib));
    }
    a = dots * 0.85;
    col = inkWash(0.04);
  } else {
    // 苔点 / 米点（extra = 已经点了几成，0..1）：先一小丘淡墨（有了石绿时是淡石绿）垫底，再从丘心往外一笔笔横点焦墨，
    // 中间密而大、边上疏而小，后点的压着先点的，积成一丘苔。
    // 点的位置钉在地上；每一点的“横”跟着画面走（画里的米点总是横着的，从哪儿看都不该竖起来）
    vec3 V = normalize(cameraPosition - vC.xyz);
    vec3 Hs = cross(V, n);
    Hs = length(Hs) > 1e-4 ? normalize(Hs) : T;
    vec2 hx = vec2(dot(Hs, T), dot(Hs, B));
    hx = length(hx) > 1e-4 ? normalize(hx) : vec2(1.0, 0.0);
    float mound = 1.0 - smoothstep(0.3, 1.0, length(q / vec2(1.1, 0.72)) + 0.22 * (tnoise(q * 3.0 + seed * 17.0) - 0.5) + 0.12 * fib2);
    float grow = smoothstep(0.0, 0.3, extra);
    float m = 0.0;
    float tdark = 1.0;
    for (int i = 0; i < 26; i++) {
      float fi = float(i);
      if (fi / 26.0 > extra) break;
      float k = fract(sin(fi * 17.3 + seed * 91.7) * 4375.5);
      float k2 = fract(sin(fi * 5.7 + seed * 13.3) * 2753.1);
      // 先点丘心，越往后越往外
      float rr0 = (0.1 + 0.9 * pow(fi / 25.0, 0.7)) * (0.55 + 0.45 * k) * 0.8;
      float an = k2 * 6.2832 + fi * 2.399;
      vec2 c = vec2(cos(an) * 1.15, sin(an) * 0.72) * rr0;
      float sz = mix(0.12, 0.055, rr0 / 0.8) * (0.85 + 0.3 * fract(k * 7.1 + k2));
      vec2 dq = q - c;
      vec2 d = vec2(dot(dq, hx), dot(dq, vec2(-hx.y, hx.x))) / vec2(sz * 1.9, sz);
      // 毛边用平面噪声（fib 是按极角取的，在丘心那一点会拧成一朵星）
      float e = length(d) + 0.16 * (tnoise(q * 7.0 + seed * 31.0) - 0.5) + 0.14 * (tnoise(q * 16.0 + fi * 3.0) - 0.5);
      // 起笔略重、收笔略轻
      float dot1 = (1.0 - smoothstep(0.7, 1.0, e)) * mix(1.0, 0.85, smoothstep(-1.0, 1.0, d.x));
      tdark = mix(tdark, 0.02 + 0.08 * k, smoothstep(0.0, 0.55, dot1));
      m = max(m, dot1);
    }
    vec3 under = layPigment(SILK, C_MALACHITE_PALE, 1.0, PIG_GREEN, P);
    float green = step(0.001, distance(under, SILK));
    vec3 base = mix(inkWash(0.6 + 0.06 * fib2), under, green);
    col = mix(base, inkWash(min(tdark, 1.0) + 0.04 * fib2), m);
    a = max(m, mound * grow * mix(0.3, 0.6, green));
  }
  return vec4(col, a * alpha * face);
}
`

let sharedMat: THREE.ShaderMaterial | null = null
function decalMaterial(): THREE.ShaderMaterial {
  if (!sharedMat) {
    sharedMat = makeStrokeMaterial({
      name: 'enemy-ink',
      vertex: DECAL_VERT,
      fragment: DECAL_FRAG,
      // 自己按景物深度还原位置，遮挡天然正确；四边形本身不比深度
      depthTest: false,
    })
  }
  return sharedMat
}

/** 一层投影墨：固定容量，每块墨占一格 */
export class DecalLayer {
  readonly mesh: THREE.Mesh
  readonly cap: number
  private aC: THREE.InstancedBufferAttribute
  private aN: THREE.InstancedBufferAttribute
  private aT: THREE.InstancedBufferAttribute
  private aL: THREE.InstancedBufferAttribute
  private dirty = false

  constructor(g: Game, cap: number, name: string) {
    this.cap = cap
    const base = quadGeometry()
    const geo = new THREE.InstancedBufferGeometry()
    geo.index = base.index
    geo.setAttribute('position', base.getAttribute('position'))
    geo.setAttribute('uv', base.getAttribute('uv'))
    geo.setAttribute('normal', base.getAttribute('normal'))
    const mk = () => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4)
      a.setUsage(THREE.DynamicDrawUsage)
      return a
    }
    this.aC = mk()
    this.aN = mk()
    this.aT = mk()
    this.aL = mk()
    geo.setAttribute('aC', this.aC)
    geo.setAttribute('aN', this.aN)
    geo.setAttribute('aT', this.aT)
    geo.setAttribute('aL', this.aL)
    geo.instanceCount = cap
    this.mesh = new THREE.Mesh(geo, decalMaterial())
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 4
    this.mesh.name = name
    g.scene.add(this.mesh)
  }

  set(i: number, c: THREE.Vector3, radius: number, n: THREE.Vector3, kind: number, t: THREE.Vector3, seed: number): void {
    const C = this.aC.array as Float32Array
    const N = this.aN.array as Float32Array
    const T = this.aT.array as Float32Array
    C[i * 4] = c.x
    C[i * 4 + 1] = c.y
    C[i * 4 + 2] = c.z
    C[i * 4 + 3] = radius
    N[i * 4] = n.x
    N[i * 4 + 1] = n.y
    N[i * 4 + 2] = n.z
    N[i * 4 + 3] = kind
    T[i * 4] = t.x
    T[i * 4 + 1] = t.y
    T[i * 4 + 2] = t.z
    T[i * 4 + 3] = seed
    this.dirty = true
  }

  /** 不透明度、年龄（秒）、干（0..1）、附加量 */
  life(i: number, alpha: number, age: number, dry: number, extra: number): void {
    const L = this.aL.array as Float32Array
    L[i * 4] = alpha
    L[i * 4 + 1] = age
    L[i * 4 + 2] = dry
    L[i * 4 + 3] = extra
    this.dirty = true
  }

  radius(i: number, r: number): void {
    ;(this.aC.array as Float32Array)[i * 4 + 3] = r
    this.dirty = true
  }

  clear(i: number): void {
    ;(this.aC.array as Float32Array)[i * 4 + 3] = 0
    ;(this.aL.array as Float32Array)[i * 4] = 0
    this.dirty = true
  }

  upload(): void {
    if (!this.dirty) return
    this.dirty = false
    for (const a of [this.aC, this.aN, this.aT, this.aL]) a.needsUpdate = true
  }
}

// ───────────────────────────── 会干的墨 ─────────────────────────────

interface Mark {
  kind: number
  pos: THREE.Vector3
  n: THREE.Vector3
  t: THREE.Vector3
  radius: number
  seed: number
  /** 毫秒（paced） */
  age: number
  life: number
  /** 点化时被收走：在这么多毫秒里缩没 */
  absorb: number
  absorbAt: number
  id: number
}

const UP = new THREE.Vector3(0, 1, 0)
/** 固定的槽：前 HALOS 个给每只墨滴脚下那一圈（跟着走），后面是会干的墨（环形复用） */
const HALOS = 48
const CAP = 224

let layer: DecalLayer | null = null
let gameRef: Game | null = null
const marks: (Mark | null)[] = []
let ring = HALOS
let markSeq = 0
const haloUsed = new Uint8Array(HALOS)
let rng = 0x9e3779b9

function rnd(): number {
  rng ^= rng << 13
  rng ^= rng >>> 17
  rng ^= rng << 5
  return (rng >>> 0) / 4294967296
}

/** enemies 系统 init 时调 */
export function initInk(g: Game): void {
  gameRef = g
  layer = new DecalLayer(g, CAP, 'enemy-ink')
  marks.length = CAP
  marks.fill(null)
  ring = HALOS
  haloUsed.fill(0)
}

export function allocHalo(): number {
  for (let i = 0; i < HALOS; i++) {
    if (!haloUsed[i]) {
      haloUsed[i] = 1
      return i
    }
  }
  return -1
}

export function freeHalo(i: number): void {
  if (i < 0 || !layer) return
  haloUsed[i] = 0
  layer.clear(i)
}

const tmpT = new THREE.Vector3()
const tmpN = new THREE.Vector3()

/** 每只墨滴脚下那一圈（lateUpdate 里每帧写）：alpha 0 就藏起来 */
export function setHalo(i: number, pos: THREE.Vector3, radius: number, n: THREE.Vector3, alpha: number, seed: number): void {
  if (i < 0 || !layer) return
  layer.set(i, pos, radius, n, INK_KIND.HALO, tmpT.set(1, 0, 0), seed)
  layer.life(i, alpha, 0, 0, 0)
}

function addMark(kind: number, pos: THREE.Vector3, n: THREE.Vector3, t: THREE.Vector3, radius: number, life: number): Mark | null {
  if (!layer) return null
  // 环形找一格：先找空的，没有就顶掉最老的
  let slot = -1
  for (let k = 0; k < CAP - HALOS; k++) {
    const i = HALOS + ((ring - HALOS + k) % (CAP - HALOS))
    if (!marks[i]) {
      slot = i
      break
    }
  }
  if (slot < 0) {
    let oldest = -1
    let best = -1
    for (let i = HALOS; i < CAP; i++) {
      const m = marks[i]!
      const left = m.life - m.age
      // 墨摊、岩壁上的墨有玩法：尽量顶掉别的
      const keep = m.kind === INK_KIND.PUDDLE || m.kind === INK_KIND.SPLAT ? 1e6 : 0
      const score = -left - keep
      if (oldest < 0 || score > best) {
        best = score
        oldest = i
      }
    }
    slot = oldest
  }
  ring = HALOS + ((slot - HALOS + 1) % (CAP - HALOS))
  const m: Mark = {
    kind,
    pos: pos.clone(),
    n: n.clone().normalize(),
    t: t.clone(),
    radius,
    seed: rnd(),
    age: 0,
    life,
    absorb: 0,
    absorbAt: 0,
    id: ++markSeq,
  }
  marks[slot] = m
  layer.set(slot, m.pos, radius, m.n, kind, m.t, m.seed)
  layer.life(slot, 0, 0, 0, 0)
  return m
}

/** 爬过的洇痕：一笔，dir 是走的方向 */
export function addTrail(pos: THREE.Vector3, n: THREE.Vector3, dir: THREE.Vector3, len: number, life = 4200): void {
  addMark(INK_KIND.TRAIL, pos, n, dir, len, life)
}

/** 打散后的墨摊，返回它的编号（点化时收走用） */
export function addPuddle(pos: THREE.Vector3, n: THREE.Vector3, radius: number): number {
  const m = addMark(INK_KIND.PUDDLE, pos, n, tmpT.set(1, 0, 0), radius, PUDDLE_LIFE)
  if (m) gameRef?.events.emit('enemy:ink', { kind: 'puddle', pos: m.pos.clone() })
  return m ? m.id : 0
}

/** 甩在岩壁上的墨：point 在崖面上，n 是崖面法线 */
export function addSplat(point: THREE.Vector3, n: THREE.Vector3, radius = 0.95): number {
  // 平面上的“下”：重力投到崖面上
  tmpT.set(0, -1, 0).addScaledVector(n, n.y)
  if (tmpT.lengthSq() < 1e-4) tmpT.set(1, 0, 0)
  const m = addMark(INK_KIND.SPLAT, point, n, tmpT.normalize(), radius, SPLAT_LIFE)
  if (m) gameRef?.events.emit('enemy:ink', { kind: 'splat', pos: m.pos.clone() })
  return m ? m.id : 0
}

/** 挨打溅出的墨点（落在地上） */
export function addSpatter(pos: THREE.Vector3, n: THREE.Vector3, dir: THREE.Vector3, radius = 0.7): void {
  addMark(INK_KIND.SPATTER, pos, n, dir, radius, 2200)
}

/** 点化：这一摊墨在 ms 毫秒里缩进苔点里去 */
export function absorbPuddle(id: number, ms = 900): void {
  for (const m of marks) {
    if (m && m.id === id && m.kind === INK_KIND.PUDDLE && !m.absorb) {
      m.absorb = ms
      m.absorbAt = m.age
    }
  }
}

/** 一块墨此刻的“劲”：0..1（铺开、干、收走都算进去） */
function strength(m: Mark): number {
  const t = m.age / m.life
  let s = 1
  if (m.kind === INK_KIND.PUDDLE) {
    // 前 0.4 秒从破处流开；后半段慢慢干，最后 2 秒淡去
    s = Math.min(1, m.age / 400)
    s *= 1 - 0.55 * smooth01((t - 0.45) / 0.45)
  }
  const tail = (m.life - m.age) / 2000
  if (tail < 1) s *= Math.max(0, tail)
  if (m.absorb) s *= Math.max(0, 1 - (m.age - m.absorbAt) / m.absorb)
  return s
}

function smooth01(x: number): number {
  const t = Math.min(1, Math.max(0, x))
  return t * t * (3 - 2 * t)
}

// ───────────────────────────── 玩法：慢、掉形、攀爬耗气 ×2 ─────────────────────────────

/** 此刻主角脚下墨摊给的速度倍率（1 = 不慢） */
let slowK = 1
/** 此刻手按在岩壁的墨里攀爬（耗气 ×2） */
let onSplat = false
let lastStamina = -1
/** 统计（测试用） */
const stats = { puddleMs: 0, splatMs: 0, extraStamina: 0, hpDrained: 0 }

/**
 * 控制器的移动修正（PlayerApi.addMoveModifier，每个物理步问一次）：墨摊里地上走得慢；岩壁的墨里攀爬耗气 ×2。
 * 别的时候 null（控制器逐位照旧）。结果对象复用，不每步分配
 */
const SLOW_OUT = { speedScale: 1 }
const WET_OUT = { staminaScale: 2 }
const modifier: MoveModifier = (move) => {
  if (move === 'ground' && slowK < 0.999) {
    SLOW_OUT.speedScale = slowK
    return SLOW_OUT
  }
  if (move === 'climb' && onSplat) return WET_OUT
  return null
}
let modifierOn: Game | null = null

/** 第一次（enemies 的 update）：把修正挂到控制器上；一局只挂一次 */
export function ensureInkHook(g: Game): void {
  if (modifierOn === g || !g.player?.addMoveModifier) return
  g.player.addMoveModifier(modifier)
  modifierOn = g
}

const hands = new THREE.Vector3()
const off = new THREE.Vector3()

/** 每个物理子步（paced，enemies.fixedUpdate 里、大脑之后）：墨变老；主角踩墨摊、抓岩壁上的墨 */
export function tickInk(dt: number): void {
  const g = gameRef
  if (!g || !layer || !(dt > 0)) return
  const ms = dt * 1000
  for (let i = HALOS; i < CAP; i++) {
    const m = marks[i]
    if (!m) continue
    m.age += ms
    if (m.age >= m.life || (m.absorb && m.age - m.absorbAt >= m.absorb)) {
      marks[i] = null
      layer.clear(i)
    }
  }
  const s = g.player?.state
  if (!s) return
  // —— 墨摊 ——
  let k = 1
  if (s.move === 'ground' || s.move === 'still') {
    const p = s.position
    for (let i = HALOS; i < CAP; i++) {
      const m = marks[i]
      if (!m || m.kind !== INK_KIND.PUDDLE) continue
      const st = strength(m)
      if (st <= 0.05) continue
      const dx = p.x - m.pos.x
      const dz = p.z - m.pos.z
      const rr = m.radius * 0.85 * Math.min(1, m.age / 400)
      if (dx * dx + dz * dz > rr * rr || Math.abs(p.y - m.pos.y) > 0.6) continue
      k = Math.min(k, 1 - PUDDLE_SLOW * st)
    }
  }
  // 踩进一摊墨（从不慢到慢的那一步）：一声湿的
  if (k < 1 && slowK >= 1) g.events.emit('enemy:ink', { kind: 'step', pos: s.position.clone() })
  slowK = k
  if (k < 1) {
    stats.puddleMs += ms
    const st = (1 - k) / PUDDLE_SLOW
    const immune = s.iframe || g.combat?.god
    if (!immune && s.hp > PUDDLE_FLOOR) {
      // 按难度（assist.damageTaken）掉；墨摊自己不致死：掉到 1 点形为止，倒下只能是疵打的。
      // 原来最后一点交给 g.player.hurt，hurt 会把它当一下挨打——受击后的保护期里 'immune'、
      // 举着伞时 'guarded'（每个子步扣一次挡的气）、接的窗口里 'parried'（回形），淡彩（×0.5）下只扣一半，
      // 人就在墨摊里一下下地受击、永远倒不下。
      const d = Math.min(s.hp - PUDDLE_FLOOR, PUDDLE_DRAIN * st * dt * (g.combat?.assist.damageTaken ?? 1))
      s.hp -= d
      stats.hpDrained += d
    }
  }
  // —— 岩壁上的墨：攀爬耗气 ×2 ——
  if (s.move === 'climb') {
    let on = false
    hands.copy(s.position).y += 1.35
    for (let i = HALOS; i < CAP; i++) {
      const m = marks[i]
      if (!m || m.kind !== INK_KIND.SPLAT || strength(m) <= 0.05) continue
      off.subVectors(hands, m.pos)
      const h = off.dot(m.n)
      if (Math.abs(h) > 0.9) continue
      off.addScaledVector(m.n, -h)
      if (off.length() < m.radius * 0.8 + 0.35) {
        on = true
        break
      }
    }
    onSplat = on
    if (on) {
      stats.splatMs += ms
      // 修正让控制器多花了一倍：这一步花掉的一半是墨多出来的（只是统计）
      if (lastStamina >= 0) {
        const spent = lastStamina - s.stamina
        if (spent > 0) stats.extraStamina += spent / 2
      }
    }
  } else onSplat = false
  lastStamina = s.stamina
}

/** lateUpdate：把年龄、干湿写进实例数据 */
export function drawInk(): void {
  if (!layer) return
  for (let i = HALOS; i < CAP; i++) {
    const m = marks[i]
    if (!m) continue
    const t = m.age / m.life
    let alpha = Math.min(1, m.age / 120)
    let radius = m.radius
    let dry = 0
    if (m.kind === INK_KIND.PUDDLE) {
      radius = m.radius * (0.35 + 0.65 * easeOut(Math.min(1, m.age / 450)))
      dry = smooth01((t - 0.35) / 0.55)
      if (m.absorb) radius *= Math.max(0.05, 1 - (m.age - m.absorbAt) / m.absorb)
    } else if (m.kind === INK_KIND.SPLAT) {
      dry = smooth01((t - 0.4) / 0.5)
      radius = m.radius * (0.6 + 0.4 * easeOut(Math.min(1, m.age / 160)))
    } else if (m.kind === INK_KIND.TRAIL) {
      dry = smooth01(t * 1.4)
    }
    const tail = (m.life - m.age) / (m.kind === INK_KIND.TRAIL ? m.life * 0.55 : m.kind === INK_KIND.SPATTER ? m.life * 0.7 : 2000)
    if (tail < 1) alpha *= Math.max(0, tail)
    if (m.absorb) alpha *= Math.max(0, 1 - (m.age - m.absorbAt) / m.absorb)
    layer.radius(i, radius)
    layer.life(i, alpha, m.age / 1000, dry, 0)
  }
  layer.upload()
}

function easeOut(x: number): number {
  return 1 - (1 - x) * (1 - x)
}

/** 调试 / 测试：现在有哪些墨、主角此刻被拖慢多少、累计 */
export function inkInfo() {
  const list: { kind: number; pos: [number, number, number]; radius: number; age: number; life: number; strength: number }[] = []
  for (let i = HALOS; i < CAP; i++) {
    const m = marks[i]
    if (m) list.push({ kind: m.kind, pos: [m.pos.x, m.pos.y, m.pos.z], radius: m.radius, age: m.age, life: m.life, strength: strength(m) })
  }
  return { slow: slowK, marks: list, ...stats }
}

/** 测试：重置累计 */
export function resetInkStats(): void {
  stats.puddleMs = 0
  stats.splatMs = 0
  stats.extraStamina = 0
  stats.hpDrained = 0
}

// ───────────────────────────── 苔点层（永久） ─────────────────────────────

/** 点化以后的苔点：一处一格，永不消失。scenery 'moss' 用 */
export class MossLayer {
  private layer: DecalLayer | null = null
  private used: (null | { appear: number; age: number })[] = []
  private g: Game
  constructor(g: Game) {
    this.g = g
  }
  private ensure(): DecalLayer {
    if (!this.layer) {
      this.layer = new DecalLayer(this.g, 160, 'enemy-moss')
      this.used = new Array(160).fill(null)
    }
    return this.layer
  }
  /** 放一处苔点；appearMs > 0：一笔一笔点出来（点化的那一下），0：直接画好（读档） */
  add(pos: THREE.Vector3, n: THREE.Vector3, yaw: number, seed: number, appearMs: number): number {
    const L = this.ensure()
    const i = this.used.indexOf(null)
    if (i < 0) return -1
    this.used[i] = { appear: appearMs, age: 0 }
    tmpN.copy(n).normalize()
    // 米点横着：T 取朝向在平面上的投影
    tmpT.set(Math.cos(yaw), 0, -Math.sin(yaw))
    // 大小按种子错开一点（seed 是整数：seed % 1 恒为 0，原来每处都一样大）
    L.set(i, pos, 0.62 + 0.18 * ((seed * 0.381966) % 1), tmpN, INK_KIND.MOSS, tmpT, (seed * 0.618034) % 1)
    L.life(i, 1, 0, 0, appearMs > 0 ? 0 : 1)
    L.upload()
    return i
  }
  remove(i: number): void {
    if (i < 0 || !this.layer) return
    this.used[i] = null
    this.layer.clear(i)
    this.layer.upload()
  }
  /** 每帧（真实时间也行）：点出来的进度 */
  tick(dtMs: number): void {
    if (!this.layer) return
    let any = false
    for (let i = 0; i < this.used.length; i++) {
      const u = this.used[i]
      if (!u || u.appear <= 0) continue
      u.age += dtMs
      const k = Math.min(1, u.age / u.appear)
      this.layer.life(i, 1, 0, 0, k)
      if (k >= 1) u.appear = 0
      any = true
    }
    if (any) this.layer.upload()
  }
}

export const INK_UP = UP
