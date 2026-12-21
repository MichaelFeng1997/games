// 扁平生灵：成群的小疵一次画完的身子。现在给墨滴用（勾线分组号 240）。
//
// “扁平”说的是画法：没骨的一团平涂焦墨，不画明暗体积，只在受光的一侧淡一层（墨分五色里的“焦”与“浓”），
// 轮廓交给合成去勾（分组号 240，不被镜头淡出）。身子是一个实例化的坠滴（车出来的回转体：底圆、尖往后勾，齐膝高），
// 每只的形变在顶点着色器里做：
//   · 呼吸：慢慢起伏；
//   · 拉长（stretch 0..1）：起手时朝前抻成一笔，身子压低；
//   · 压扁（squash -1..1）：落地、挨打、甩完摊成一片；负的是缩成一颗往上抽；
//   · 前倾（lean）：跑起来、往坡下滚时头往前栽；
//   · 眼：八大山人的眼——一圈留白、眼珠顶在圈边上朝上翻（两侧各一只，像画里的鱼和鸟，侧着看只见一只）。
// 片元：
//   · 焦墨里留一小块淡（湿墨面映着绢，不是高光）；
//   · 墨少了（ink 0..1）身上露出飞白，一道道顺着身子转；
//   · 褪成炭稿（charcoal 0..1）：里面成了绢，只剩合成勾的那圈轮廓和一点炭痕，眼的位置亮一点（点化落笔处）；
//   · 淡去（fade 0..1）：顺着纸纹一片片挖掉，像墨被纸吃掉。
// 一个实例 = 一只；空着的实例半径为 0，顶点被扔到远处。

import * as THREE from 'three'
import { OUTLINE_GROUP, type Game } from '../../core/types'
import { makePaintMaterial } from '../../render/materials'

/** 一只的样子（lateUpdate 里每帧写） */
export interface FlatPose {
  pos: THREE.Vector3
  /** 身子朝向（同主角的 yaw：朝 (-sin, 0, -cos)） */
  yaw: number
  radius: number
  height: number
  /** 0..1 起手时朝前抻长 */
  stretch: number
  /** -1..1 压扁（正）/ 往上抽（负） */
  squash: number
  /** -1..1 前倾 */
  lean: number
  /** 0..1 墨还剩多少（少了露飞白） */
  ink: number
  /** 0..1 褪成炭稿 */
  charcoal: number
  /** 0..1 淡去（0 = 在，1 = 没了） */
  fade: number
  /** 0..1 闭眼 */
  blink: number
  /** 眼珠往哪儿看：相对身子朝向的偏航（弧度） */
  look: number
  /** 呼吸的相位（秒，paced） */
  phase: number
  seed: number
}

function dropGeometry(): THREE.BufferGeometry {
  // 一滴坠下来的墨：底下圆鼓、贴地那一圈略收（像湿墨坐在纸上），往上收成笔尖拖出来的一个尖。
  // 半径 ≤ 1，y 0..1（1 = 尖）。尖的弯（往后勾）在顶点着色器里做。
  const prof: [number, number][] = [
    [0.0, 0.0],
    [0.8, 0.0],
    [0.93, 0.05],
    [0.99, 0.13],
    [1.0, 0.21],
    [0.96, 0.31],
    [0.86, 0.41],
    [0.7, 0.52],
    [0.52, 0.62],
    [0.35, 0.72],
    [0.21, 0.81],
    [0.11, 0.89],
    [0.04, 0.96],
    [0.0, 1.0],
  ]
  const pts = prof.map(([r, y]) => new THREE.Vector2(r, y))
  const g = new THREE.LatheGeometry(pts, 24)
  g.computeVertexNormals()
  return g
}

const VERT = /* glsl */ `
attribute vec4 aP;
attribute vec4 aS;
attribute vec4 aA;
attribute vec4 aB;
attribute vec4 aE;
out vec3 vU;
out vec4 vG;
out vec4 vE;
out vec3 vFwd;
void vertWorld(inout vec3 wp, inout vec3 wn) {
  vU = position; vG = aA; vE = aE;
  if (aS.x <= 0.0) { wp = vec3(0.0, -1e5, 0.0); return; }
  float R = aS.x, H = aS.y, st = aS.z, sq = aS.w;
  float lean = aB.x, phase = aB.w, seed = aA.w;
  vec3 p = position;
  vec3 n = normal;
  float y = p.y;
  // 呼吸
  float br = sin(phase * 2.3 + seed * 6.28);
  float sr = 1.0 + 0.03 * br;
  float sy = 1.0 - 0.05 * br;
  // 压扁 / 往上抽
  sr *= 1.0 + 0.4 * sq;
  sy *= 1.0 - 0.5 * sq;
  // 拉长：朝前（-z）抻，前半截比后半截抻得多；抻长了就矮下去、变窄
  float front = smoothstep(0.15, -0.15, p.z);
  float sz = sr * mix(1.0 + 0.2 * st, 1.0 + 1.8 * st, front);
  sr *= 1.0 - 0.2 * st;
  sy *= 1.0 - 0.4 * st;
  vec3 q = vec3(p.x * sr, y * sy, p.z * sz);
  // 抻长时前头贴地、尖下去（像一笔的起笔）
  q.y *= 1.0 - 0.45 * st * front * clamp(-p.z, 0.0, 1.0);
  // 尖往后勾（+z），呼吸时轻轻摆；抻长、压扁时尖顺下去
  float tip = smoothstep(0.42, 1.0, y);
  float curl = (0.55 + 0.12 * br + 0.9 * st + 0.4 * max(sq, 0.0)) * tip * tip;
  q.z += curl * 0.9;
  q.y -= curl * curl * 0.18;
  q.x += 0.06 * tip * sin(phase * 1.7 + seed * 3.0);
  // 前倾：越高挪得越多
  q.z -= lean * 0.55 * y * y;
  // 法线：按各轴缩放的逆（勾尖的那点弯忽略）
  vec3 nn = normalize(vec3(n.x / sr, n.y / max(sy, 0.2), n.z / sz));
  // 局部 → 世界：半径、高、朝向（yaw 0 朝 -z）
  float c = cos(aP.w), s = sin(aP.w);
  vec3 lq = vec3(q.x * R, q.y * H, q.z * R);
  wp = aP.xyz + vec3(lq.x * c + lq.z * s, lq.y, -lq.x * s + lq.z * c);
  vec3 ln = normalize(vec3(nn.x / R, nn.y / H, nn.z / R));
  wn = normalize(vec3(ln.x * c + ln.z * s, ln.y, -ln.x * s + ln.z * c));
  vFwd = vec3(-s, 0.0, -c);
}
`

const FRAG = /* glsl */ `
in vec3 vU;
in vec4 vG;
in vec4 vE;
in vec3 vFwd;
void paint(inout vec3 col, inout float line, vec3 N) {
  float ink = vG.x, charcoal = vG.y, fade = vG.z, seed = vG.w;
  float blink = vE.x, look = vE.y;
  vec3 u = vU;
  // 身子上的坐标：绕着转的角（0 = 正前）、高
  float ang = atan(u.x, -u.z);
  float rr = length(u.xz);
  // 贴在身子上的噪声坐标（不随视线游走）
  vec2 nq = u.xz * 2.3 + vec2(u.y * 3.1, -u.y * 1.7) + seed * 11.0;
  // 淡去：顺着纸纹一片片挖掉
  if (fade > 0.0) {
    float f = tfbm(nq * 1.4) * 0.75 + tnoise(vWorldPos.xz * 7.0 + vWorldPos.y * 3.0) * 0.25;
    if (f < fade * 1.15 - 0.08) discard;
  }
  vec3 V = normalize(cameraPosition - vWorldPos);
  float facing = clamp(dot(N, V), 0.0, 1.0);
  float lit = softLight(N);
  // 纸上的墨色起伏：两个方向的噪声混一下，免得顺着身子拉成一道道
  float gran = 0.5 * (tfbm(vec2(u.x, u.y * 1.8) * 3.0 + seed * 7.0) + tfbm2(vec2(u.z, u.y * 1.8) * 3.0 + seed * 3.0));
  float speck = tnoise(vWorldPos.xz * 23.0 + vWorldPos.y * 17.0);
  // 积墨：边上焦，中间一层湿的浓墨（透出一点点底下的绢色），受光那侧再淡半层
  float rim = 1.0 - smoothstep(0.15, 0.6, facing + 0.14 * (gran - 0.5));
  float tone = 0.06 + 0.05 * washRamp(lit) + 0.08 * (gran - 0.5) + 0.03 * (speck - 0.5);
  tone = mix(tone, 0.0, rim);
  // 破墨：湿墨里化开的几团淡墨（贴在身子上，不随视线走）
  float blot = smoothstep(0.56, 0.72, tfbm2(vec2(u.x + u.z * 0.6, u.y * 1.5) * 2.2 + seed * 13.0)) * (1.0 - rim) * smoothstep(0.85, 0.3, u.y);
  tone = mix(tone, 0.24 + 0.08 * gran, blot * 0.75);
  // 留白：受光那一侧，贴着轮廓里面一道不画的白（画鱼、画鸟背上那一笔留白），中间粗两头尖、有飞白断口
  vec3 Nv = (viewMatrix * vec4(N, 0.0)).xyz;
  vec2 ns = length(Nv.xy) > 1e-3 ? normalize(Nv.xy) : vec2(0.0, 1.0);
  float side2 = dot(ns, normalize(vec2(-0.55, 0.84)));
  float along = smoothstep(0.35, 0.85, side2);
  float wv = 0.06 * along + 0.02 * (tnoise(vec2(u.y * 9.0, ang * 5.0) + seed * 4.0) - 0.5);
  float hl = (1.0 - smoothstep(wv * 0.35, wv, abs(facing - 0.36))) * along;
  hl *= smoothstep(0.25, 0.55, tnoise(vec2(ang * 11.0 + u.y * 7.0, seed * 3.0)) + 0.35);
  hl *= smoothstep(0.08, 0.3, u.y);
  tone = mix(tone, 0.8, hl * (1.0 - charcoal) * (1.0 - blink * 0.0));
  // 贴地那一圈洇进纸里：淡一点、毛一点
  float foot = 1.0 - smoothstep(0.0, 0.09 + 0.05 * gran, u.y);
  tone = mix(tone, 0.34, foot * 0.6);
  // 飞白：墨少了，身上一道道顺着身子往上的干笔
  float dry = 1.0 - ink;
  float streak = tfbm(vec2(ang * 2.2 + seed * 5.0, u.y * 0.7) * 2.0);
  float fb = smoothstep(0.0, 0.14, dry * 1.3 - (1.0 - streak) * 1.0);
  tone = mix(tone, 0.84, fb * (1.0 - charcoal));
  col = inkWash(tone);
  // 炭稿：里面成绢，留一点炭痕
  if (charcoal > 0.0) {
    // 炭稿：绢底，背光那一侧几道斜着的炭笔排线（按世界坐标排，不随身子转成一圈圈）
    float hp = dot(vWorldPos, vec3(0.62, 0.95, 0.38)) * 26.0;
    float hatch = smoothstep(0.55, 0.9, sin(hp) * 0.5 + 0.5) * smoothstep(0.45, 0.62, tnoise(vWorldPos.xz * 5.0 + vWorldPos.y * 3.0 + seed * 7.0));
    hatch *= smoothstep(0.62, 0.35, lit) * smoothstep(0.08, 0.3, u.y);
    vec3 sketch = mix(SILK, inkWash(0.55), 0.08 + 0.5 * hatch);
    col = mix(col, sketch, charcoal);
  }
  // 眼：两侧各一只（八大山人的眼：一个留白的圈，眼珠顶在圈的上沿——白眼看天）
  float side = u.x >= 0.0 ? 1.0 : -1.0;
  float ea = 0.95 * side;
  // 眼周围的坐标：横 = 绕着身子（按这一圈的半径换成长度），竖 = 往上（身子高是半径的 1.8 倍）
  vec2 e = vec2((ang - ea) * max(rr, 0.3), (u.y - 0.4) * 1.8) / vec2(0.13, 0.1);
  if (dot(e, e) < 2.5) {
    float open = 1.0 - blink;
    vec2 eo = vec2(e.x, e.y / max(open, 0.06));
    float wob = 0.06 * (tnoise(vec2(atan(eo.y, eo.x) * 2.0, seed * 9.0)) - 0.5);
    float rr2 = length(eo) + wob;
    float white = 1.0 - smoothstep(0.86, 1.0, rr2);
    // 眼珠：贴着圈的上沿，朝 look 那边偏一点
    vec2 pc = vec2(clamp(look * side, -0.45, 0.45) * 0.9, 0.5);
    float pupil = 1.0 - smoothstep(0.34, 0.46, length(eo - pc));
    pupil *= white;
    vec3 ec = mix(col, SILK_LIGHT, white * step(0.15, open));
    ec = mix(ec, INK, pupil * step(0.15, open));
    // 闭眼：一道往下弯的线（留白）
    if (open < 0.15) {
      float lid = 1.0 - smoothstep(0.05, 0.16, abs(e.y + 0.12 * e.x * e.x));
      ec = mix(col, SILK_LIGHT, lid * step(abs(e.x), 0.9) * 0.85);
    }
    // 炭稿：眼成了一个空圈——只剩炭笔勾的一圈，没有眼珠（点化就是给它点睛），圈里微微亮
    float ring = smoothstep(0.62, 0.8, rr2) * (1.0 - smoothstep(0.92, 1.08, rr2));
    vec3 cc = mix(col, mix(C_WHITE, C_SILVER, uNight), white * 0.7);
    cc = mix(cc, inkWash(0.3), ring * 0.85);
    col = mix(ec, cc, charcoal);
    lbGlow = max(lbGlow, charcoal * white * (1.0 - ring) * 0.75);
  }
  // 只勾外轮廓
  lbLineN = vec3(0.0, 1.0, 0.0);
  line = 1.0;
}
`

/** 一群扁平生灵（一个网格、一次绘制）。槽位 alloc / free；每帧 set 写姿势 */
export class FlatSwarm {
  readonly mesh: THREE.Mesh
  readonly cap: number
  private used: Uint8Array
  private aP: THREE.InstancedBufferAttribute
  private aS: THREE.InstancedBufferAttribute
  private aA: THREE.InstancedBufferAttribute
  private aB: THREE.InstancedBufferAttribute
  private aE: THREE.InstancedBufferAttribute
  private dirty = false

  constructor(g: Game, cap: number, name: string, outline: number = OUTLINE_GROUP.modi) {
    this.cap = cap
    this.used = new Uint8Array(cap)
    const base = dropGeometry()
    const geo = new THREE.InstancedBufferGeometry()
    geo.index = base.index
    for (const k of ['position', 'normal', 'uv']) geo.setAttribute(k, base.getAttribute(k))
    const mk = () => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4)
      a.setUsage(THREE.DynamicDrawUsage)
      return a
    }
    this.aP = mk()
    this.aS = mk()
    this.aA = mk()
    this.aB = mk()
    this.aE = mk()
    geo.setAttribute('aP', this.aP)
    geo.setAttribute('aS', this.aS)
    geo.setAttribute('aA', this.aA)
    geo.setAttribute('aB', this.aB)
    geo.setAttribute('aE', this.aE)
    geo.instanceCount = cap
    const mat = makePaintMaterial({ name, id: outline, vertex: VERT, fragment: FRAG, alphaTest: true })
    this.mesh = new THREE.Mesh(geo, mat)
    this.mesh.frustumCulled = false
    this.mesh.name = name
    g.scene.add(this.mesh)
  }

  alloc(): number {
    for (let i = 0; i < this.cap; i++) {
      if (!this.used[i]) {
        this.used[i] = 1
        return i
      }
    }
    if (!this.warned) {
      this.warned = true
      console.warn(`[flat] ${this.mesh.name} 满了（${this.cap} 只），多出来的不画`)
    }
    return -1
  }
  private warned = false

  free(i: number): void {
    if (i < 0) return
    this.used[i] = 0
    ;(this.aS.array as Float32Array)[i * 4] = 0
    this.dirty = true
  }

  set(i: number, p: FlatPose): void {
    if (i < 0) return
    const P = this.aP.array as Float32Array
    const S = this.aS.array as Float32Array
    const A = this.aA.array as Float32Array
    const B = this.aB.array as Float32Array
    const E = this.aE.array as Float32Array
    const o = i * 4
    P[o] = p.pos.x
    P[o + 1] = p.pos.y
    P[o + 2] = p.pos.z
    P[o + 3] = p.yaw
    S[o] = p.fade >= 1 ? 0 : p.radius
    S[o + 1] = p.height
    S[o + 2] = p.stretch
    S[o + 3] = p.squash
    A[o] = p.ink
    A[o + 1] = p.charcoal
    A[o + 2] = p.fade
    A[o + 3] = p.seed
    B[o] = p.lean
    B[o + 1] = 0
    B[o + 2] = 0
    B[o + 3] = p.phase
    E[o] = p.blink
    E[o + 1] = p.look
    E[o + 2] = 0
    E[o + 3] = 0
    this.dirty = true
  }

  /** 每帧最后（enemies 的 lateUpdate 末尾）上传一次 */
  upload(): void {
    if (!this.dirty) return
    this.dirty = false
    for (const a of [this.aP, this.aS, this.aA, this.aB, this.aE]) a.needsUpdate = true
  }

  get count(): number {
    let c = 0
    for (let i = 0; i < this.cap; i++) c += this.used[i]
    return c
  }
}
