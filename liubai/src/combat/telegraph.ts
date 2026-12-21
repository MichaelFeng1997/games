// 预警：单线、双钩、虚线、朱框的炭线，从起笔端变黑，黑透即出手。系统 'telegraph'（paced）。
//
// 三部分：
//   · TelegraphBook：账本。combat.telegraph(spec) 交给它记下来、发 'combat:telegraph'，返回的 handle 的 progress
//     按账本的钟 clock 从 0 走到 1。clock = g.pace.pacedNow 减去过场（g.interact.busy）里走掉的时间：顿的时候停，
//     过场的时候也停（疵在过场里不动，预警也不该在过场里黑透、一收场就落下来）。
//     黑透以后再留 LINGER_MS 给画“落墨”的那一下，取消的下一次 prune 拿掉（画的那边自己再擦 ERASE_MS）。
//     combat 系统持有一本（g.combat.telegraphs 就是它的 list），每帧调 tick(busy)（过场里也调），不 busy 时再调 prune()。
//   · 画（系统 'telegraph'）：读 g.combat.telegraphs，每帧把账上的每一道拼成几条“笔”（朝镜头展开的带子），
//     一个网格、一次绘制，透明笔触材质（画在合成之后、最上层；不进 G-buffer，不勾线）。
//       单线  一道炭线；起稿时画师的手先“找”两遍（一深一浅两道），墨从起笔端往前吃，吃过的地方只剩一道墨。
//       双钩  空心描边：一道宽笔的两条边（两头圆收），整条边一起从起笔端变黑；圈就是两道同心圆。
//       虚线  一截一截的短笔（从地下来）。
//       朱框  印章一族：地上一个朱色的方框，从框的一角绕一圈印实。
//     炭是淡灰的颗粒、一截截时轻时重；墨是实的，前锋处笔头鼓一点，尾巴带一点飞白。夜里换成白粉（蛤粉）。
//     黑透的那一下线压粗一点（落墨），然后在 LINGER_MS 里淡去；被取消的，炭线在 ERASE_MS 里擦掉。
//     线宽：近处按米，远处不细过 2 个多像素（1280×800 下量过）。被景物挡住的部分淡一些，但不消失。
//     不走空气透视（雾里也要读得清），40 米外渐淡。
//   · 屏幕边沿的一小笔：出手的疵在画面外（镜头背后、两侧）时，在屏幕边上朝那个方向甩一笔，跟着进度从淡到浓。
//     画在自己挂的一张 canvas 上（#stage 和 #ui 之间）。noui、暂停、过场时不画。
//   · 炭笔划纸声的节奏：每道预警按 scratchTicks(ms) 的时刻发 'telegraph:scratch'（越来越密，黑透为止；被取消就停）。
//     这个事件登记在 GameEvents、audio 的 EVENTS、pilot 的 EVENT_NAMES、COMBAT_EVENTS 里。
//
// 额外的线形参数（TelegraphSpec 的可选项，定义在 types.ts；combat 不看）：
// inkFrom / inkAt（圭角：只有最后一折落墨）、sharp（折线不圆滑）、ringStart（圈从哪个方位起笔）、width（线宽，米）。
//
// 另：点化时“画圆”的一笔墨圈（不是预警，不进账）：inkCircle(center, radius, ms)。
//
// 成景的小景（石、松、鹭）在这里顺手登记：系统模块在 init 之前就全部载入，这样读档重建时画法已经在了
// （疵的大脑是懒加载的，等它们载入就晚了）。

import * as THREE from 'three'
import { clamp, mulberry32 } from '../core/math'
import { debugExt } from '../core/debug-ext'
import type { Game, System, TelegraphEntry, TelegraphKind, TelegraphSpec } from '../core/types'
import { makeStrokeMaterial } from '../render/materials'
import { U } from '../render/uniforms'
import { registerPaperScenery } from '../enemies/creature/paper'
import { registerPolylineScenery } from '../enemies/creature/polyline'

/** 黑透以后在账上再留多久（毫秒，按 pace） */
export const LINGER_MS = 250
/** pacedNow 是逐子步累加的，会有 1e-12 量级的误差：差这么一点（毫秒）也算到了 */
export const TIME_EPS = 1e-6
/** 起稿：炭线从头到尾画出来要多久（毫秒）——按招的长短取，夹在这两个数之间 */
export const DRAW_MIN_MS = 90
export const DRAW_MAX_MS = 170
/** 被取消的预警，炭线擦掉要多久（毫秒） */
export const ERASE_MS = 200
/** 线宽的下限（像素，按 CSS 像素算；1280×800 截图上量） */
export const MIN_PX = 2.6

/** 一道预警的“位置”：线的起笔端、圈心、框心；都没有给就是原点 */
export function telegraphAnchor(spec: TelegraphSpec, out = new THREE.Vector3()): THREE.Vector3 {
  if (spec.path && spec.path.length) return out.copy(spec.path[0])
  if (spec.ring) return out.copy(spec.ring.center)
  if (spec.rect) return out.copy(spec.rect.center)
  return out.set(0, 0, 0)
}

/**
 * 炭笔划纸声的节奏（相对起稿的毫秒）：开头疏（150 毫秒一下），越往后越密（黑透前 40 毫秒一下）。
 * 纯函数，同一个 ms 永远给同一串；排声音也可以直接拿它。
 */
export function scratchTicks(ms: number): number[] {
  const out: number[] = []
  if (!(ms > 0)) return out
  let t = 0
  for (let i = 0; i < 64 && t < ms - 20; i++) {
    out.push(t)
    const k = Math.pow(t / ms, 0.8)
    t += 150 + (40 - 150) * k
  }
  return out
}

/** 现役的账本（combat 只建一本）：画的那边读它的钟 */
let activeBook: TelegraphBook | null = null

export class TelegraphBook {
  readonly list: TelegraphEntry[] = []
  private seq = 0
  private g: Game
  /** 过场里走掉的 paced 毫秒（账本的钟不算这段） */
  private stalled = 0
  /** 上一次 tick 时的 pacedNow；还没 tick 过为 -1 */
  private seen = -1

  constructor(g: Game) {
    this.g = g
    activeBook = this
  }

  /** 账本的钟（毫秒）：g.pace.pacedNow 减去过场里走掉的。预警的 t0、progress 都按它 */
  get clock(): number {
    return this.g.pace.pacedNow - this.stalled
  }

  /** combat 每帧（update 开头，过场里也调）调一次：busy 的这一帧不算进钟里（按帧算，差一帧的边） */
  tick(busy: boolean): void {
    const now = this.g.pace.pacedNow
    if (busy && this.seen >= 0) this.stalled += now - this.seen
    this.seen = now
  }

  add(spec: TelegraphSpec): TelegraphEntry {
    const g = this.g
    const t0 = this.clock
    const ms = Number.isFinite(spec.ms) ? Math.max(0, spec.ms) : 0
    // entry 的 getter 里 this 是 entry：先拿住账本
    const book = this
    let cancelled = false
    let frozen = 0
    const entry: TelegraphEntry = {
      id: ++this.seq,
      spec,
      t0,
      get cancelled() {
        return cancelled
      },
      get progress() {
        if (cancelled) return frozen
        if (ms <= 0) return 1
        const d = book.clock - t0
        if (d + TIME_EPS >= ms) return 1
        return d <= 0 ? 0 : d / ms
      },
      cancel() {
        if (cancelled) return
        frozen = entry.progress
        cancelled = true
      },
    }
    this.list.push(entry)
    g.events.emit('combat:telegraph', { owner: spec.owner, kind: spec.kind, ms, pos: telegraphAnchor(spec) })
    return entry
  }

  /** 取消的、黑透以后留够了的，从账上拿掉 */
  prune(): void {
    const now = this.clock
    let w = 0
    for (const e of this.list) {
      const end = e.t0 + Math.max(0, e.spec.ms) + LINGER_MS
      if (!e.cancelled && now < end) this.list[w++] = e
    }
    this.list.length = w
  }

  /** 拿掉某个 owner 的全部（疵被收稿、注销时） */
  cancelOwner(owner: string): void {
    for (const e of this.list) if (e.spec.owner === owner) e.cancel()
  }
}

// ───────────────────────────── 几何：把一道预警拼成几条笔 ─────────────────────────────

/** 笔的角色（着色器里按它画） */
const R_MAIN = 0 // 单线的主笔：炭 → 墨
const R_SEARCH = 1 // 起稿时“找”的那一道淡炭：墨吃到哪里，它就在哪里消失
const R_OUTLINE = 2 // 双钩的边
const R_DASH = 3 // 虚线的一截
const R_SEAL = 4 // 朱框
const R_DECOR = 5 // 点化画圆的墨圈（不是预警）

/** 各种笔的线宽（米） */
const W_MAIN = 0.085
const W_SEARCH = 0.04
const W_OUTLINE = 0.08 // 0.055 → 0.08：墨猪的滚、涨（双钩）在地上太细
const W_DASH = 0.085
const W_SEAL = 0.13
const W_DECOR = 0.11

/** 一条笔：中线上的点、每点的“墨的参数” s（0..1：墨从 s 小的一头吃过来）与笔内的位置 t（0..1，粗细收放用） */
interface Stroke {
  pts: THREE.Vector3[]
  s: number[]
  width: number
  role: number
  seed: number
  closed: boolean
}

/** 每道预警在画的那边的记录 */
interface Rec {
  e: TelegraphEntry
  /** 圈的起笔方位（第一次看到时定下来） */
  ringStart: number
  /** 被取消（或从账上消失）后擦了多久（毫秒）；-1 = 还在账上 */
  erase: number
  /** 下一下划纸声是第几下 */
  tick: number
  ticks: number[]
  /** 这一帧还在账上 */
  alive: boolean
  /** 最后一次看到的进度 */
  p: number
  /** 拼好的笔（线形不变就一直用它；spec 的几何变了才重拼） */
  strokes: Stroke[] | null
  sig: number
}

/** spec 的几何指纹：线形没变就不重拼（调用方若每帧挪动同一个 spec 的点，这里会跟着重拼） */
function specSig(spec: TelegraphSpec): number {
  let h = 17
  const mix = (x: number) => {
    h = Math.imul(h ^ Math.round(x * 1000), 16777619) >>> 0
  }
  if (spec.path) for (const p of spec.path) (mix(p.x), mix(p.y), mix(p.z))
  if (spec.ring) (mix(spec.ring.center.x), mix(spec.ring.center.y), mix(spec.ring.center.z), mix(spec.ring.radius))
  if (spec.rect) (mix(spec.rect.center.x), mix(spec.rect.center.y), mix(spec.rect.center.z), mix(spec.rect.half[0]), mix(spec.rect.half[1]), mix(spec.rect.yaw))
  mix(spec.width ?? -1)
  mix(spec.path?.length ?? -1)
  mix(spec.sharp ? 1 : 0)
  for (let i = 0; i < spec.kind.length; i++) mix(spec.kind.charCodeAt(i))
  return h
}

interface Decor {
  center: THREE.Vector3
  radius: number
  ms: number
  age: number
  start: number
  seed: number
  /** 拼好的那一笔（第一次画时拼） */
  st: Stroke | null
}

const _a = new THREE.Vector3()
const _b = new THREE.Vector3()
const _t = new THREE.Vector3()
const _side = new THREE.Vector3()
const UP = new THREE.Vector3(0, 1, 0)

function pathLength(p: readonly THREE.Vector3[]): number {
  let L = 0
  for (let i = 1; i < p.length; i++) L += p[i].distanceTo(p[i - 1])
  return L
}

/** 折线上最大的拐角（弧度） */
function maxTurn(p: readonly THREE.Vector3[]): number {
  let m = 0
  for (let i = 1; i < p.length - 1; i++) {
    _a.subVectors(p[i], p[i - 1])
    _b.subVectors(p[i + 1], p[i])
    const la = _a.length()
    const lb = _b.length()
    if (la < 1e-4 || lb < 1e-4) continue
    m = Math.max(m, Math.acos(clamp(_a.dot(_b) / (la * lb), -1, 1)))
  }
  return m
}

/** 按弧长重新取点：sharp 时沿折线（保住拐角，拐角处一定有点），否则沿 Catmull-Rom */
function resample(src: readonly THREE.Vector3[], step: number, sharp: boolean, maxN = 72): THREE.Vector3[] {
  const L = pathLength(src)
  if (L < 1e-4) return [src[0].clone(), src[src.length - 1].clone().add(_a.set(0, 0.001, 0))]
  if (!sharp && src.length >= 3) {
    const curve = new THREE.CatmullRomCurve3(src.map((v) => v.clone()), false, 'centripetal')
    const n = clamp(Math.ceil(L / step), 6, maxN)
    return curve.getSpacedPoints(n)
  }
  const out: THREE.Vector3[] = [src[0].clone()]
  const per = Math.max(step, L / maxN)
  for (let i = 1; i < src.length; i++) {
    const a = src[i - 1]
    const b = src[i]
    const l = a.distanceTo(b)
    const n = Math.max(1, Math.ceil(l / per))
    for (let k = 1; k <= n; k++) out.push(new THREE.Vector3().lerpVectors(a, b, k / n))
  }
  return out
}

/** 累计长度的比例 */
function fractions(p: readonly THREE.Vector3[]): number[] {
  const s = [0]
  let L = 0
  for (let i = 1; i < p.length; i++) {
    L += p[i].distanceTo(p[i - 1])
    s.push(L)
  }
  return s.map((x) => (L > 0 ? x / L : 0))
}

/** 横向（水平面里、垂直于走向）的方向；走向接近竖直时用世界 x */
function sideOf(t: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  out.crossVectors(t, UP)
  if (out.lengthSq() < 1e-6) out.set(1, 0, 0)
  return out.normalize()
}

/**
 * 手的抖：沿走向的横向小偏移（两端收为 0，起止点准），amp 米。返回新的点列。
 * 另可整体横移 shift 米、两头各探出 over 米（“找”的那一道：炭稿的线常常画过头）。
 */
function wobble(p: readonly THREE.Vector3[], seed: number, amp: number, shift = 0, overA = 0, overB = 0): THREE.Vector3[] {
  const rng = mulberry32(seed)
  const f1 = 0.7 + rng() * 0.8
  const f2 = 1.9 + rng() * 1.4
  const ph1 = rng() * 6.28
  const ph2 = rng() * 6.28
  const s = fractions(p)
  const out: THREE.Vector3[] = []
  const n = p.length
  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - 1)
    const i1 = Math.min(n - 1, i + 1)
    _t.subVectors(p[i1], p[i0])
    if (_t.lengthSq() < 1e-10) _t.set(0, 0, -1)
    _t.normalize()
    sideOf(_t, _side)
    const env = Math.sqrt(Math.sin(Math.PI * s[i]))
    const w = amp * env * (0.62 * Math.sin(6.2832 * f1 * s[i] + ph1) + 0.38 * Math.sin(6.2832 * f2 * s[i] + ph2)) + shift
    out.push(p[i].clone().addScaledVector(_side, w))
  }
  if (overA > 0 && n >= 2) {
    _t.subVectors(out[0], out[1]).normalize()
    out.unshift(out[0].clone().addScaledVector(_t, overA))
  }
  if (overB > 0 && n >= 2) {
    _t.subVectors(out[out.length - 1], out[out.length - 2]).normalize()
    out.push(out[out.length - 1].clone().addScaledVector(_t, overB))
  }
  return out
}

/** 沿中线左右平移 off 米（水平面里），得到双钩的一条边；两头接半个圆（start / end 两半各一半） */
function offsetSide(p: readonly THREE.Vector3[], off: number, sign: number, cap: number): { pts: THREE.Vector3[]; s: number[] } {
  const n = p.length
  const s0 = fractions(p)
  const pts: THREE.Vector3[] = []
  const s: number[] = []
  const tan = (i: number) => {
    const i0 = Math.max(0, i - 1)
    const i1 = Math.min(n - 1, i + 1)
    return new THREE.Vector3().subVectors(p[i1], p[i0]).normalize()
  }
  // 起笔端的半圆：从中线背后那一点绕到这一边
  {
    const t = tan(0)
    const sd = sideOf(t, new THREE.Vector3())
    for (let k = 0; k <= cap; k++) {
      const a = (k / cap) * (Math.PI / 2)
      pts.push(p[0].clone().addScaledVector(t, -Math.cos(a) * off).addScaledVector(sd, sign * Math.sin(a) * off))
      s.push(0)
    }
  }
  for (let i = 1; i < n - 1; i++) {
    const t = tan(i)
    const sd = sideOf(t, new THREE.Vector3())
    pts.push(p[i].clone().addScaledVector(sd, sign * off))
    s.push(s0[i])
  }
  {
    const t = tan(n - 1)
    const sd = sideOf(t, new THREE.Vector3())
    for (let k = cap; k >= 0; k--) {
      const a = (k / cap) * (Math.PI / 2)
      pts.push(p[n - 1].clone().addScaledVector(t, Math.cos(a) * off).addScaledVector(sd, sign * Math.sin(a) * off))
      s.push(1)
    }
  }
  return { pts, s }
}

/** 一个圈：圆心 c、半径 r、从方位 a0 起逆时针（俯视）一圈；贴着地（不低于地形） */
function ringPoints(g: Game, c: THREE.Vector3, r: number, a0: number, seed: number, wob: number): THREE.Vector3[] {
  const n = clamp(Math.ceil((Math.PI * 2 * r) / 0.22), 28, 120)
  const rng = mulberry32(seed)
  const ph = rng() * 6.28
  const out: THREE.Vector3[] = []
  for (let i = 0; i <= n; i++) {
    const u = i / n
    const a = a0 + u * Math.PI * 2
    const rr = r * (1 + wob * Math.sin(u * 6.2832 * 2 + ph))
    const x = c.x - Math.sin(a) * rr
    const z = c.z - Math.cos(a) * rr
    const y = Math.max(c.y, g.world.heightAt(x, z)) + 0.06
    out.push(new THREE.Vector3(x, y, z))
  }
  return out
}

// ───────────────────────────── 着色器 ─────────────────────────────

/** 带子比笔芯宽多少（多出来的是墨洇开的那一圈、炭擦出的灰） */
const HALO = 1.7

const TELE_VERT = /* glsl */ `
in vec4 aA;   // s（墨的参数）, 线宽（米）, 角色（+8 = 闭合的圈、框）, 种子
in vec4 aB;   // 墨的前锋, 起稿画到哪, 落墨后过了多少（0..1；没落 -1）, 整体的淡
in vec4 aC;   // 笔内位置 t, 沿笔的米数, 这道预警的进度, 墨从哪里开始吃（s）
out vec4 vA;
out vec4 vB;
out vec4 vC;
out float vPx;
out float vW;
uniform float uPx;
void vertWorld(inout vec3 wp, inout vec3 wn) {
  // 朝镜头展开：走向 × 视线
  vec3 t = normalize(wn);
  vec3 vdir = normalize(wp - uCamPos);
  vec3 sd = cross(t, vdir);
  float l = length(sd);
  sd = l > 1e-4 ? sd / l : vec3(0.0, 1.0, 0.0);
  float dist = distance(wp, uCamPos);
  float px = dist * uPx;
  int rc = int(aA.z + 0.5);
  int role = rc & 7;
  bool closed = rc >= 8;
  float minPx = role == 1 ? 1.6 : (role == 2 ? 2.4 : ${MIN_PX.toFixed(2)});
  // 笔芯最窄只占带子的 0.8（见片元的 wcore）：最小像素数按笔芯算
  float w = max(aA.y, px * minPx / 0.8);
  float tl = aC.x;
  // 起笔略重、收笔出锋（闭合的圈、框和虚线不收）
  if (!closed && role != 3 && role != 4) {
    w *= mix(0.8, 1.0, smoothstep(0.0, 0.06, tl)) * mix(0.34, 1.0, smoothstep(1.0, 0.78, tl));
  }
  // 墨的前锋：笔头鼓一点（一团刚蘸饱的墨）
  float front = aB.x;
  if (role != 1 && role != 5 && front > aC.w && front < 0.999) {
    float d = (aA.x - front) / 0.03;
    w *= 1.0 + 0.55 * exp(-d * d);
  }
  // 落墨：黑透的那一下线压粗，随后收回
  if (aB.z >= 0.0) w *= 1.0 + 0.5 * (1.0 - smoothstep(0.0, 0.6, aB.z));
  wp += sd * uv.y * w * 0.5 * ${HALO.toFixed(2)};
  vA = aA;
  vB = aB;
  vC = aC;
  vPx = px;
  vW = w / max(px, 1e-5);
}
`

const TELE_FRAG = /* glsl */ `
in vec4 vA;
in vec4 vB;
in vec4 vC;
in float vPx;
in float vW;
uniform vec4 uShield;
/** 挡住这一点的东西是不是主角自己（脚底 uShield.xyz、半径 uShield.w 的竖胶囊）：沿视线把景物深度还原成世界里的一点 */
bool byPlayer(float sceneZ) {
  if (uShield.w <= 0.0) return false;
  vec3 occ = uCamPos + (vWorldPos - uCamPos) * (sceneZ / max(vViewZ, 1e-3));
  vec3 d = occ - uShield.xyz;
  float h = clamp(d.y, 0.0, 2.1);
  return length(vec3(d.x, d.y - h, d.z)) < uShield.w;
}
vec4 stroke() {
  float s = vA.x;
  int rc = int(vA.z + 0.5);
  int role = rc & 7;
  bool closed = rc >= 8;
  float seed = vA.w;
  float front = vB.x;
  float drawn = vB.y;
  float land = vB.z;
  float along = vUv.x;
  // 笔芯里 0..1，外面一圈是洇
  float across = abs(vUv.y) * ${HALO.toFixed(2)};
  float tl = vC.x;
  float p = vC.z;
  float inkFrom = vC.w;
  // 起稿：手还没画到这里
  if (s > drawn + 0.004) return vec4(0.0);
  // 一个像素在笔芯里占多宽（抗锯齿）
  float aa = 1.6 / max(vW, 1.0);

  // 颗粒跟着像素大小走：远了不闪
  float k = 1.0 / max(1.0, vPx * 18.0);
  // 炭：顺着笔势拖出来的一丝丝（沿笔长、横向密）
  float streak = tnoise(vec2(along * 2.6 * k + seed * 31.0, vUv.y * 4.2 + seed * 7.0));
  float grain = tnoise(vec2(along * 13.0 * k + seed * 17.0, vUv.y * 2.1 + seed * 3.0));
  float dots = smoothstep(0.25, 0.62, grain * 0.55 + streak * 0.45);
  // 一截一截：炭条、笔肚时轻时重（笔芯的宽也跟着变）
  float press = tnoise(vec2(along * 0.55 + seed * 13.0, 2.3));
  float wcore = 0.8 + 0.25 * press;
  float rag = tnoise(vec2(along * 7.0 * k + seed * 5.0, 7.7)) - 0.5;

  // 墨吃到了没有：inkFrom 之后、前锋之前（s 小的一头）的是墨
  float inked = role == 1 ? 0.0 : (1.0 - smoothstep(front - 0.012, front + 0.004, s)) * smoothstep(inkFrom - 0.004, inkFrom + 0.002, s);
  if (role == 5) inked = 1.0;

  float n = uNight;
  // 夜里：炭是淡淡一层冷灰的粉，墨吃过的地方是实的白粉——两者差得开，才看得出前锋走到哪
  vec3 charC = mix(mix(INK, SILK, 0.36), mix(C_SILVER, PAPER_NIGHT_LIGHT, 0.3), n);
  vec3 inkC = mix(INK, C_WHITE, n);
  if (role == 4) {
    charC = mix(C_CINNABAR_PALE, C_CINNABAR_PALE * 1.08, n);
    inkC = mix(C_CINNABAR, C_CINNABAR_PALE * 1.12, n);
  }

  // —— 炭：淡灰、颗粒、边是擦出来的毛边，外面一层灰（夜里白粉略实）——
  float cEdge = wcore * 0.95 + rag * 0.22;
  float cBody = 1.0 - smoothstep(cEdge - 0.32, cEdge + aa, across);
  float cDust = (1.0 - smoothstep(cEdge, 1.0, across)) * 0.16;
  float heavy = 0.55 + 0.35 * p;
  float aChar = (cBody * (0.2 + 0.8 * dots) + cDust * dots) * (0.55 + 0.45 * press) * heavy * mix(1.0, 0.62, n);
  if (role == 1) aChar *= 0.6;
  // 双钩的炭（墨猪的滚、涨）白天压深一些，不和地上的墨迹一个灰
  if (role == 2) {
    aChar = min(1.0, aChar * 1.35);
    charC = mix(mix(INK, SILK, 0.2), charC, n);
  }
  if (role == 4) aChar = cBody * mix(0.5 + 0.5 * dots, 0.62 + 0.38 * dots, n) * (0.4 + 0.35 * p);

  // —— 墨：实的笔芯，边上细细的毛，外面一圈淡淡洇开；尾巴上几道飞白 ——
  float iEdge = wcore + rag * 0.1;
  float iCore = 1.0 - smoothstep(iEdge - aa, iEdge + aa, across);
  float bleed = (1.0 - smoothstep(iEdge, 1.0, across)) * (0.2 + 0.1 * grain) * (1.0 - n * 0.6);
  float fbBand = smoothstep(0.5, 1.0, tl) * (closed ? 0.3 : 1.0);
  float fb = smoothstep(0.58, 0.8, tnoise(vec2(along * 1.1 + seed * 3.0, vUv.y * 6.0 + seed))) * fbBand;
  // 笔肚里有一点干湿：深处更黑，偶尔透一点纸
  float aInk = iCore * (1.0 - fb * 0.8) * (0.9 + 0.1 * press) + bleed * (1.0 - iCore);
  if (role == 4) aInk = iCore * (0.8 + 0.2 * dots) + bleed * 0.6 * (1.0 - iCore);

  vec3 col = mix(charC, inkC, inked);
  float a = mix(aChar, aInk, inked);
  // “找”的那一道：墨吃过的地方就不要了
  if (role == 1) a *= smoothstep(front - 0.06, front + 0.01, s) * step(inkFrom, s + 0.5);

  // 被景物挡住：淡一些，但不消失（预警永远读得到）。挡住它的是主角自己时不淡：
  // 招就是冲着他来的，人站在线上、镜头在人背后，线压在人身上才读得出（不然版的推撞整条都藏在人身后）
  float sz = sceneViewZ();
  float behind = vViewZ - sz;
  if (behind > 0.4 + vViewZ * 0.025 && !byPlayer(sz)) a *= 0.42;
  // 远了渐淡（预警只和近处的人有关）
  a *= 1.0 - smoothstep(42.0, 70.0, vViewZ);
  // 落墨以后淡去；整体的淡（擦掉、点化的圈收尾）
  if (land >= 0.0) a *= 1.0 - smoothstep(0.3, 1.0, land);
  a *= vB.w;
  return vec4(col, clamp(a, 0.0, 1.0));
}
`

// ───────────────────────────── 画 ─────────────────────────────

/** 一帧最多多少个顶点（同时十来道预警绰绰有余） */
const MAX_VERTS = 16384

class TelegraphPainter {
  private g: Game
  private geo = new THREE.BufferGeometry()
  private mesh: THREE.Mesh
  private mat: THREE.ShaderMaterial
  private pos = new Float32Array(MAX_VERTS * 3)
  private nor = new Float32Array(MAX_VERTS * 3)
  private uv = new Float32Array(MAX_VERTS * 2)
  private aA = new Float32Array(MAX_VERTS * 4)
  private aB = new Float32Array(MAX_VERTS * 4)
  private aC = new Float32Array(MAX_VERTS * 4)
  private idx = new Uint32Array(MAX_VERTS * 3)
  private nv = 0
  private ni = 0
  private uPx = { value: 0.001 }
  /** 主角的身子（脚底、半径）：挡住线的若是它，线不淡（见片元的 byPlayer） */
  private uShield = { value: new THREE.Vector4(0, 0, 0, 0) }
  /** 这一帧画了几条笔（调试） */
  strokes = 0

  constructor(g: Game) {
    this.g = g
    const attr = (a: Float32Array, n: number) => new THREE.BufferAttribute(a, n).setUsage(THREE.DynamicDrawUsage)
    this.geo.setAttribute('position', attr(this.pos, 3))
    this.geo.setAttribute('normal', attr(this.nor, 3))
    this.geo.setAttribute('uv', attr(this.uv, 2))
    this.geo.setAttribute('aA', attr(this.aA, 4))
    this.geo.setAttribute('aB', attr(this.aB, 4))
    this.geo.setAttribute('aC', attr(this.aC, 4))
    this.geo.setIndex(new THREE.BufferAttribute(this.idx, 1).setUsage(THREE.DynamicDrawUsage))
    this.geo.setDrawRange(0, 0)
    this.mat = makeStrokeMaterial({
      name: 'telegraph',
      vertex: TELE_VERT,
      fragment: TELE_FRAG,
      uniforms: { uPx: this.uPx, uShield: this.uShield },
      night: false,
      air: false,
      depthTest: false,
    })
    this.mesh = new THREE.Mesh(this.geo, this.mat)
    this.mesh.name = 'telegraphs'
    this.mesh.frustumCulled = false
    // 笔触里最后画：最上层
    this.mesh.renderOrder = 1000
    g.scene.add(this.mesh)
  }

  begin(): void {
    this.nv = 0
    this.ni = 0
    this.strokes = 0
    // 一个 CSS 像素在 1 米远处有多少米（线宽下限按 CSS 像素，跟内部渲染分辨率无关）
    const cam = this.g.camera
    const h = Math.max(1, this.g.canvas.clientHeight || window.innerHeight)
    this.uPx.value = (2 * Math.tan((cam.fov * Math.PI) / 360)) / h
    // 主角的身子：胶囊半径再放宽到斗笠、伞沿（0.75 米），高 2.1 米（片元里）
    const p = this.g.player?.state.position
    if (p) this.uShield.value.set(p.x, p.y, p.z, 0.75)
    else this.uShield.value.w = 0
  }

  /** B = [前锋, 画到哪, 落墨后, 淡]；p = 这道预警的进度 */
  stroke(st: Stroke, B: readonly [number, number, number, number], p: number, inkFrom = 0): void {
    const n = st.pts.length
    if (n < 2) return
    if (this.nv + n * 2 > MAX_VERTS) return
    this.strokes++
    const base = this.nv
    let L = 0
    for (let i = 1; i < n; i++) L += st.pts[i].distanceTo(st.pts[i - 1])
    let along = 0
    for (let i = 0; i < n; i++) {
      if (i) along += st.pts[i].distanceTo(st.pts[i - 1])
      const i0 = st.closed && i === 0 ? n - 2 : Math.max(0, i - 1)
      const i1 = st.closed && i === n - 1 ? 1 : Math.min(n - 1, i + 1)
      _t.subVectors(st.pts[i1], st.pts[i0])
      if (_t.lengthSq() < 1e-10) _t.set(0, 0, -1)
      _t.normalize()
      const tl = L > 0 ? along / L : 0
      for (let k = 0; k < 2; k++) {
        const v = this.nv++
        const p3 = st.pts[i]
        this.pos[v * 3] = p3.x
        this.pos[v * 3 + 1] = p3.y
        this.pos[v * 3 + 2] = p3.z
        this.nor[v * 3] = _t.x
        this.nor[v * 3 + 1] = _t.y
        this.nor[v * 3 + 2] = _t.z
        this.uv[v * 2] = along
        this.uv[v * 2 + 1] = k === 0 ? -1 : 1
        this.aA[v * 4] = st.s[i]
        this.aA[v * 4 + 1] = st.width
        this.aA[v * 4 + 2] = st.role + (st.closed ? 8 : 0)
        this.aA[v * 4 + 3] = st.seed
        this.aB[v * 4] = B[0]
        this.aB[v * 4 + 1] = B[1]
        this.aB[v * 4 + 2] = B[2]
        this.aB[v * 4 + 3] = B[3]
        this.aC[v * 4] = tl
        this.aC[v * 4 + 1] = along
        this.aC[v * 4 + 2] = p
        this.aC[v * 4 + 3] = inkFrom
      }
    }
    for (let i = 0; i < n - 1; i++) {
      const a = base + i * 2
      this.idx[this.ni++] = a
      this.idx[this.ni++] = a + 1
      this.idx[this.ni++] = a + 3
      this.idx[this.ni++] = a
      this.idx[this.ni++] = a + 3
      this.idx[this.ni++] = a + 2
    }
  }

  end(): void {
    const g = this.geo
    for (const name of ['position', 'normal', 'uv', 'aA', 'aB', 'aC']) {
      const a = g.getAttribute(name) as THREE.BufferAttribute
      a.clearUpdateRanges()
      a.addUpdateRange(0, this.nv * a.itemSize)
      a.needsUpdate = true
    }
    const ix = g.getIndex()!
    ix.clearUpdateRanges()
    ix.addUpdateRange(0, this.ni)
    ix.needsUpdate = true
    g.setDrawRange(0, this.ni)
    this.mesh.visible = this.ni > 0
  }
}

// ───────────────────────────── 一道预警 → 几条笔 ─────────────────────────────

const _anchor = new THREE.Vector3()

/** 这道预警的墨的前锋（按 s，0..1） */
export function inkFront(spec: TelegraphSpec, p: number): number {
  const at = clamp(spec.inkAt ?? 0, 0, 0.999)
  const from = clamp(spec.inkFrom ?? 0, 0, 1)
  if (p < at) return 0
  const k = (p - at) / (1 - at)
  return from + (1 - from) * k
}

/** 把一道预警拼成笔。seed 由 entry 的 id 定（同一道每帧一样） */
function buildStrokes(g: Game, spec: TelegraphSpec, seed: number, ringStart: number): Stroke[] {
  const out: Stroke[] = []
  const kind = spec.kind
  if (spec.rect) {
    const { center, half, yaw } = spec.rect
    const c = Math.cos(yaw)
    const s = Math.sin(yaw)
    const corner = (x: number, z: number) => {
      const wx = center.x + x * c + z * s
      const wz = center.z - x * s + z * c
      return new THREE.Vector3(wx, Math.max(center.y, g.world.heightAt(wx, wz)) + 0.06, wz)
    }
    const [hx, hz] = half
    const loop = [corner(-hx, -hz), corner(hx, -hz), corner(hx, hz), corner(-hx, hz), corner(-hx, -hz)]
    const pts = wobble(resample(loop, 0.2, true, 96), seed, 0.02)
    out.push({ pts, s: fractions(pts), width: spec.width ?? W_SEAL, role: kind === 'seal' ? R_SEAL : R_MAIN, seed, closed: true })
    if (kind === 'seal') {
      // 印的边是两道：外粗内细
      const inner = [corner(-hx * 0.86, -hz * 0.86), corner(hx * 0.86, -hz * 0.86), corner(hx * 0.86, hz * 0.86), corner(-hx * 0.86, hz * 0.86), corner(-hx * 0.86, -hz * 0.86)]
      const ip = wobble(resample(inner, 0.2, true, 96), seed + 7, 0.015)
      out.push({ pts: ip, s: fractions(ip), width: (spec.width ?? W_SEAL) * 0.45, role: R_SEAL, seed: seed + 7, closed: true })
    }
    return out
  }
  if (spec.ring) {
    const { center, radius } = spec.ring
    const r = Math.max(0.2, radius)
    if (kind === 'double') {
      const band = clamp(r * 0.1, 0.35, 0.8)
      for (const [rr, k] of [
        [r, 0],
        [Math.max(0.15, r - band), 1],
      ] as const) {
        const pts = ringPoints(g, center, rr, ringStart, seed + k, 0.008)
        out.push({ pts, s: fractions(pts), width: spec.width ?? W_OUTLINE, role: R_OUTLINE, seed: seed + k, closed: true })
      }
    } else if (kind === 'dashed') {
      const pts = ringPoints(g, center, r, ringStart, seed, 0.01)
      dashes(pts, seed, spec.width ?? W_DASH, out)
    } else {
      const pts = ringPoints(g, center, r, ringStart, seed, 0.012)
      out.push({ pts, s: fractions(pts), width: spec.width ?? (kind === 'seal' ? W_SEAL : W_MAIN), role: kind === 'seal' ? R_SEAL : R_MAIN, seed, closed: true })
    }
    return out
  }
  const src = spec.path
  if (!src || src.length < 2) return out
  const L = pathLength(src)
  if (L < 0.05) return out
  const sharp = spec.sharp ?? maxTurn(src) > 0.6
  const base = resample(src, 0.16, sharp)
  // 两端贴地、中间跨过隆起的地：别钻到地形底下去（半空的线不受影响）
  for (const p of base) p.y = Math.max(p.y, g.world.heightAt(p.x, p.z) + 0.05)
  const amp = Math.min(0.055, 0.008 + L * 0.009)
  if (kind === 'double') {
    const mid = wobble(base, seed, amp * 0.6)
    const off = clamp(0.28 + L * 0.03, 0.32, 0.6)
    for (const sign of [1, -1]) {
      const side = offsetSide(mid, off, sign, 5)
      out.push({ pts: side.pts, s: side.s, width: spec.width ?? W_OUTLINE, role: R_OUTLINE, seed: seed + (sign > 0 ? 1 : 2), closed: false })
    }
    return out
  }
  if (kind === 'dashed') {
    dashes(wobble(base, seed, amp * 0.7), seed, spec.width ?? W_DASH, out)
    return out
  }
  // 单线（朱框给成路径时也按单线画，只是朱色）
  const main = wobble(base, seed, amp)
  out.push({ pts: main, s: fractions(main), width: spec.width ?? (kind === 'seal' ? W_SEAL : W_MAIN), role: kind === 'seal' ? R_SEAL : R_MAIN, seed, closed: false })
  if (kind !== 'seal') {
    // “找”的那一道：横着偏一点、抖得更多、两头画过头
    const over = Math.min(0.22, 0.05 + L * 0.03)
    const search = wobble(base, seed + 101, amp * 1.6, (seed % 2 ? 1 : -1) * Math.min(0.07, 0.025 + L * 0.006), over * 0.4, over)
    // s 对着主笔：探出去的那两截按端点算
    const s = fractions(search).map((x) => clamp((x * (L + over * 1.4) - over * 0.4) / L, 0, 1))
    out.push({ pts: search, s, width: W_SEARCH, role: R_SEARCH, seed: seed + 101, closed: false })
  }
  return out
}

/** 把一条中线切成一截截（虚线） */
function dashes(pts: THREE.Vector3[], seed: number, width: number, out: Stroke[]): void {
  const s = fractions(pts)
  const L = pathLength(pts)
  const D = 0.42
  const G = 0.3
  const rng = mulberry32(seed)
  let pos = rng() * 0.1
  let k = 0
  while (pos < L - 0.05 && k < 80) {
    const len = D * (0.8 + rng() * 0.4)
    const a = pos
    const b = Math.min(L, pos + len)
    const seg: THREE.Vector3[] = []
    const ss: number[] = []
    for (let j = 0; j <= 4; j++) {
      const d = a + ((b - a) * j) / 4
      seg.push(pointAt(pts, s, d / L))
      ss.push(d / L)
    }
    out.push({ pts: seg, s: ss, width, role: R_DASH, seed: seed + k * 3, closed: false })
    pos = b + G * (0.8 + rng() * 0.4)
    k++
  }
}

/** 中线上按比例 f 取一点 */
function pointAt(pts: readonly THREE.Vector3[], s: readonly number[], f: number): THREE.Vector3 {
  if (f <= 0) return pts[0].clone()
  if (f >= 1) return pts[pts.length - 1].clone()
  let i = 1
  while (i < s.length - 1 && s[i] < f) i++
  const k = (f - s[i - 1]) / Math.max(1e-6, s[i] - s[i - 1])
  return new THREE.Vector3().lerpVectors(pts[i - 1], pts[i], k)
}

/** 墨的前锋此刻在世界里的哪一点（划纸声的位置、屏幕边沿那一笔都用） */
function frontPoint(g: Game, spec: TelegraphSpec, front: number, ringStart: number, out: THREE.Vector3): THREE.Vector3 {
  if (spec.path && spec.path.length >= 2) {
    const s = fractions(spec.path)
    return out.copy(pointAt(spec.path, s, front))
  }
  if (spec.ring) {
    const a = ringStart + front * Math.PI * 2
    const c = spec.ring.center
    return out.set(c.x - Math.sin(a) * spec.ring.radius, c.y, c.z - Math.cos(a) * spec.ring.radius)
  }
  return telegraphAnchor(spec, out)
}

// ───────────────────────────── 屏幕边沿的一小笔 ─────────────────────────────

interface EdgeMark {
  owner: string
  /** 屏幕上（CSS 像素）笔根所在的边点 */
  x: number
  y: number
  /** 朝屏幕里面的方向 */
  dx: number
  dy: number
  p: number
  fade: number
  seed: number
}

/** 画面下沿正中留给界面（气的一横、形的一竖、笔）：背后来的招不落在这一段（NDC 的半宽，0.36 = 屏宽 32%–68%） */
const HUD_BAND = 0.36
/** 正背后（镜头空间里左右偏不到这么多）：两旁各甩一笔 */
const DEAD_BEHIND = 0.1
/** 一笔的笔毫根数 */
const BRISTLES = 9

const _ndc = new THREE.Vector3()
const _cam = new THREE.Vector3()

class EdgeStrokes {
  private g: Game
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D | null
  private w = 0
  private h = 0
  private dpr = 1
  private dirty = false
  /** 长卷、暂歇打开时（#ui 上有 lb-overlay）：游戏停了，lateUpdate 不跑，这里自己收起来 */
  private covered = false
  private observer: MutationObserver | null = null
  marks: EdgeMark[] = []

  constructor(g: Game) {
    this.g = g
    const c = document.createElement('canvas')
    c.className = 'lb-telegraph-edge'
    c.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;display:none'
    const ui = document.getElementById('ui')
    if (ui && ui.parentNode) ui.parentNode.insertBefore(c, ui)
    else document.body.appendChild(c)
    this.canvas = c
    this.ctx = c.getContext('2d')
    if (ui && typeof MutationObserver !== 'undefined') {
      const check = () => {
        this.covered = ui.classList.contains('lb-overlay')
        if (this.covered) this.canvas.style.display = 'none'
      }
      this.observer = new MutationObserver(check)
      this.observer.observe(ui, { attributes: true, attributeFilter: ['class'] })
      check()
    }
    this.resize()
  }

  resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2)
    this.w = Math.max(1, window.innerWidth)
    this.h = Math.max(1, window.innerHeight)
    this.canvas.width = Math.round(this.w * this.dpr)
    this.canvas.height = Math.round(this.h * this.dpr)
    this.dirty = true
  }

  /**
   * 出手的疵（世界里的一点）在不在画面里。不在：按 base 往 out 里放边上的笔，返回放了几笔。
   *   · 画面外（前方、两侧、上下）：落在从画面中心朝它的那条线和屏幕边的交点上，笔朝中心。
   *   · 镜头背后：投影是翻过来的，按镜头空间的左右上下；多半落在下沿那一侧（人站在镜头前面）。
   *   · 下沿正中是界面：落进那一段的挪到两旁，笔朝里、朝上斜着甩；正背后的两旁各一笔。
   */
  locate(world: THREE.Vector3, base: EdgeMark, out: EdgeMark[]): number {
    const cam = this.g.camera
    _cam.copy(world).applyMatrix4(cam.matrixWorldInverse)
    const behind = _cam.z > -0.05
    let x: number
    let y: number
    if (!behind) {
      _ndc.copy(_cam).applyMatrix4(cam.projectionMatrix)
      x = _ndc.x
      y = _ndc.y
      // 疵在画面里（哪怕只露出半个身子贴着边）：线和疵都看得见，不画
      if (Math.abs(x) <= 1 && Math.abs(y) <= 1) return 0
    } else {
      x = _cam.x
      y = _cam.y
      const k = 1 / Math.max(Math.abs(x), Math.abs(y), 1e-6)
      x *= k
      y *= k
      if (y > 0) y = -y * 0.35
      if (Math.abs(x) < 1e-3 && Math.abs(y) < 1e-3) y = -1
    }
    const mx = 26 / (this.w / 2)
    const my = 26 / (this.h / 2)
    const k = Math.min((1 - mx) / Math.max(Math.abs(x), 1e-6), (1 - my) / Math.max(Math.abs(y), 1e-6))
    const ex = x * k
    const ey = y * k
    const put = (nx: number, ny: number, dx: number, dy: number) => {
      const l = Math.hypot(dx, dy) || 1
      out.push({ ...base, x: (nx * 0.5 + 0.5) * this.w, y: (-ny * 0.5 + 0.5) * this.h, dx: dx / l, dy: dy / l })
    }
    if (ey <= -(1 - my) + 1e-6 && Math.abs(ex) < HUD_BAND) {
      const lateral = behind ? _cam.x / Math.max(Math.abs(_cam.z), 1e-3) : ex
      const sides = behind && Math.abs(lateral) < DEAD_BEHIND ? [-1, 1] : [ex >= 0 ? 1 : -1]
      for (const s of sides) put(s * (HUD_BAND + 0.04 + 0.1 * Math.min(1, Math.abs(ex) / HUD_BAND)), ey, -s * 0.55, -1)
      return sides.length
    }
    put(ex, ey, -ex * this.w, ey * this.h)
    return 1
  }

  draw(visible: boolean): void {
    const ctx = this.ctx
    if (!ctx) return
    const show = visible && !this.covered && this.marks.length > 0
    this.canvas.style.display = show ? 'block' : 'none'
    if (!show) {
      if (this.dirty) {
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
        this.dirty = false
      }
      return
    }
    this.dirty = true
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.clearRect(0, 0, this.w, this.h)
    const night = clamp(U.uNight.value, 0, 1)
    const day = [30, 26, 24]
    const chalk = [242, 238, 224]
    const rgb = day.map((d, i) => Math.round(d + (chalk[i] - d) * night))
    const scale = clamp(this.h / 800, 0.75, 1.8)
    for (const m of this.marks) this.flick(ctx, m, rgb, scale)
  }

  /**
   * 一小笔：从边上甩进来，笔根按得重、往里出锋（像一笔“丿”）。一束笔毫各画各的：中间叠得浓，
   * 外侧的毫短、收得早，梢上自然露出纸（飞白）。进度越往后越浓：先是一道淡淡的炭影，
   * 墨从笔根往梢上吃（和场景里的线一样），根上一团洇开的墨。
   */
  private flick(ctx: CanvasRenderingContext2D, m: EdgeMark, rgb: number[], scale: number): void {
    const rng = mulberry32(m.seed)
    const len = (64 + 22 * m.p) * scale
    const w0 = (13 + 5 * m.p) * scale
    const nx = -m.dy
    const ny = m.dx
    const bend = (rng() < 0.5 ? -1 : 1) * (0.16 + 0.08 * rng()) * len
    const x0 = m.x
    const y0 = m.y
    const x2 = m.x + m.dx * len
    const y2 = m.y + m.dy * len
    const x1 = (x0 + x2) / 2 + nx * bend
    const y1 = (y0 + y2) / 2 + ny * bend
    const N = 30
    const px: number[] = []
    const py: number[] = []
    const ox: number[] = []
    const oy: number[] = []
    const hw: number[] = []
    for (let i = 0; i <= N; i++) {
      const t = i / N
      const u = 1 - t
      px.push(u * u * x0 + 2 * u * t * x1 + t * t * x2)
      py.push(u * u * y0 + 2 * u * t * y1 + t * t * y2)
      const tx = 2 * u * (x1 - x0) + 2 * t * (x2 - x1)
      const ty = 2 * u * (y1 - y0) + 2 * t * (y2 - y1)
      const tl = Math.hypot(tx, ty) || 1
      ox.push(-ty / tl)
      oy.push(tx / tl)
      // 笔根是圆头（按下去的那一下）、往梢上收尖（半宽）
      hw.push(0.5 * w0 * (t < 0.1 ? Math.sqrt(Math.max(0.04, 1 - ((0.1 - t) / 0.1) ** 2)) : Math.pow(1 - (t - 0.1) / 0.9, 0.8)))
    }
    const col = (a: number) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${clamp(a, 0, 1).toFixed(3)})`
    /** 一根笔毫：中线在 c（-1..1，乘半宽），粗 hb（半宽的比例，往梢上变细），从 t0 画到 t1 */
    const bristle = (c: number, hb: number, t1: number, style: string) => {
      const n = Math.max(1, Math.min(N, Math.round(N * t1)))
      ctx.beginPath()
      for (let i = 0; i <= n; i++) {
        const t = i / N
        const o = hw[i] * (c * 0.82 + hb * (1 - 0.5 * t))
        const xx = px[i] + ox[i] * o
        const yy = py[i] + oy[i] * o
        if (i === 0) ctx.moveTo(xx, yy)
        else ctx.lineTo(xx, yy)
      }
      for (let i = n; i >= 0; i--) {
        const t = i / N
        const o = hw[i] * (c * 0.82 - hb * (1 - 0.5 * t))
        ctx.lineTo(px[i] + ox[i] * o, py[i] + oy[i] * o)
      }
      ctx.closePath()
      ctx.fillStyle = style
      ctx.fill()
    }
    const inkT = clamp(0.12 + 0.88 * m.p, 0, 1)
    const aChar = 0.22 * m.fade
    const aInk = (0.5 + 0.42 * m.p) * m.fade
    for (let j = 0; j < BRISTLES; j++) {
      const c = (j / (BRISTLES - 1)) * 2 - 1 + (rng() - 0.5) * 0.1
      // 外侧的毫短：收成尖；偶尔一根里面的也断得早（飞白）
      const end = 1 - Math.pow(Math.abs(c), 1.6) * (0.22 + 0.3 * rng()) - (rng() < 0.25 ? 0.25 * rng() : 0)
      const tone = 0.78 + 0.22 * rng()
      // 墨的前锋每根毫长短不一，前锋外再洇出一点淡墨：不是一刀齐的边
      const wet = Math.min(end, inkT * (0.88 + 0.2 * rng()))
      bristle(c, 0.2, end, col(aChar * tone))
      bristle(c, 0.2, Math.min(end, wet + 0.1), col(aInk * tone * 0.4))
      bristle(c, 0.2, wet, col(aInk * tone * 0.75))
    }
    // 笔根：按下去的一团墨，边是洇开的
    const rx = x0 + m.dx * w0 * 0.3
    const ry = y0 + m.dy * w0 * 0.3
    const r0 = w0 * 0.62
    const grad = ctx.createRadialGradient(rx, ry, 0, rx, ry, r0)
    const aRoot = (0.3 + 0.5 * m.p) * m.fade
    grad.addColorStop(0, col(aRoot))
    grad.addColorStop(0.55, col(aRoot * 0.7))
    grad.addColorStop(1, col(0))
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.arc(rx, ry, r0, 0, Math.PI * 2)
    ctx.fill()
  }

  dispose(): void {
    this.observer?.disconnect()
    this.canvas.remove()
  }
}

// ───────────────────────────── 点化画圆（不是预警） ─────────────────────────────

let decorSink: ((d: Decor) => void) | null = null

/**
 * 地上一道墨圈：从方位 start 起笔，ms 毫秒画完一圈，再留一会儿、淡去。点化“画圆”用。
 * 系统没起来时什么都不做。
 */
export function inkCircle(center: THREE.Vector3, radius: number, ms = 420, start = 0, seed = 1): void {
  decorSink?.({ center: center.clone(), radius, ms: Math.max(60, ms), age: 0, start, seed, st: null })
}
/** 墨圈画完以后再留多久、淡去用多久（毫秒） */
const DECOR_HOLD_MS = 500
const DECOR_FADE_MS = 700

// ───────────────────────────── 系统 ─────────────────────────────

/** 预警离主角多远以内才在屏幕边沿甩那一笔（米） */
const EDGE_RANGE = 30

export default function createTelegraph(g: Game): System {
  // 成景的画法：读档重建要在疵的模块懒加载之前就能画
  registerPaperScenery()
  registerPolylineScenery()

  let painter: TelegraphPainter | null = null
  let edges: EdgeStrokes | null = null
  const recs = new Map<number, Rec>()
  const decors: Decor[] = []

  decorSink = (d) => decors.push(d)

  /** 圈的起笔方位：朝着主角（主角就在圈心时朝镜头） */
  const ringStartFor = (spec: TelegraphSpec): number => {
    if (typeof spec.ringStart === 'number') return spec.ringStart
    const c = spec.ring?.center ?? spec.rect?.center
    const p = g.player?.state.position
    if (c && p && Math.hypot(p.x - c.x, p.z - c.z) > 0.3) return Math.atan2(-(p.x - c.x), -(p.z - c.z))
    return g.player?.state.yaw ?? 0
  }

  /** 账上的同步到 recs（新的建记录；不在账上的转成“擦掉”） */
  const sync = () => {
    const list = g.combat?.telegraphs ?? []
    for (const r of recs.values()) r.alive = false
    for (const e of list) {
      let r = recs.get(e.id)
      if (!r) {
        r = { e, ringStart: ringStartFor(e.spec), erase: -1, tick: 0, ticks: scratchTicks(e.spec.ms), alive: true, p: 0, strokes: null, sig: 0 }
        recs.set(e.id, r)
      }
      r.alive = true
      if (e.cancelled && r.erase < 0) r.erase = 0
    }
    for (const [id, r] of recs) {
      if (r.alive) continue
      // 落了墨、留够了的：直接拿掉；被取消的：擦一会儿
      if (r.e.cancelled) {
        if (r.erase < 0) r.erase = 0
      } else recs.delete(id)
    }
  }

  const clock = (): number => activeBook?.clock ?? g.pace.pacedNow

  /**
   * 出手的那只此刻在哪（屏幕边沿那一笔指向它）：登记过的参战者取它身子中段（圭角飞着时就是鸟本身），
   * 没登记的（测试、调试起的线）退回线的起笔端往上 0.8 米
   */
  const ownerPoint = (spec: TelegraphSpec, out: THREE.Vector3): THREE.Vector3 => {
    const c = g.combat?.list.find((x) => x.id === spec.owner)
    if (c) return out.copy(c.pos).setY(c.pos.y + Math.min(0.8, c.height * 0.5))
    telegraphAnchor(spec, out)
    out.y += 0.8
    return out
  }

  /** 划纸声：到时候的那几下（按账本的钟；被取消的不再响） */
  const scratch = () => {
    const now = clock()
    for (const r of recs.values()) {
      const e = r.e
      if (e.cancelled || r.erase >= 0) continue
      const d = now - e.t0
      while (r.tick < r.ticks.length && r.ticks[r.tick] <= d + TIME_EPS) {
        const t = r.ticks[r.tick]
        const spec = e.spec
        const p = e.spec.ms > 0 ? t / e.spec.ms : 1
        g.events.emit('telegraph:scratch', {
          owner: e.spec.owner,
          kind: e.spec.kind,
          pos: frontPoint(g, spec, inkFront(spec, p), r.ringStart, new THREE.Vector3()),
          n: r.tick,
          density: p,
        })
        r.tick++
      }
    }
  }

  const visibleUi = () => !g.flags.noUi && !g.paused && !g.interact?.busy

  const api = {
    /** 调试：此刻画了些什么 */
    state() {
      return {
        strokes: painter?.strokes ?? 0,
        recs: [...recs.values()].map((r) => ({ id: r.e.id, owner: r.e.spec.owner, kind: r.e.spec.kind, p: r.e.progress, front: inkFront(r.e.spec, r.e.progress), erase: r.erase, ticks: r.tick })),
        edges: (edges?.marks ?? []).map((m) => ({ owner: m.owner, x: Math.round(m.x), y: Math.round(m.y), dx: +m.dx.toFixed(3), dy: +m.dy.toFixed(3), p: +m.p.toFixed(3) })),
        decors: decors.length,
        minPx: MIN_PX,
      }
    },
  }
  debugExt('telegraphs', () => api.state())
  debugExt('scratchTicks', (ms: number) => scratchTicks(ms))
  /**
   * lb.telegraph({ owner, kind, ms, path: [[x,y,z]…] | ring: { center: [x,y,z], radius } | rect: { center, half, yaw }, …TelegraphSpec })
   * 起一道预警（看样子、测试用），返回它在账上的 id
   */
  debugExt('telegraph', (o: Record<string, unknown>) => {
    if (!g.combat) return -1
    const v = (a: unknown) => new THREE.Vector3(...((a as number[]) ?? [0, 0, 0]))
    const spec: TelegraphSpec = { ...(o as object), owner: String(o.owner ?? 'probe'), kind: (o.kind as TelegraphKind) ?? 'line', ms: Number(o.ms ?? 800) }
    if (Array.isArray(o.path)) spec.path = (o.path as unknown[]).map(v)
    const ring = o.ring as { center: unknown; radius: number } | undefined
    if (ring) spec.ring = { center: v(ring.center), radius: ring.radius }
    const rect = o.rect as { center: unknown; half: [number, number]; yaw?: number } | undefined
    if (rect) spec.rect = { center: v(rect.center), half: rect.half, yaw: rect.yaw ?? 0 }
    const h = g.combat.telegraph(spec)
    return (h as TelegraphEntry).id
  })
  /** lb.inkCircle(x, y, z, r, ms)：点化画圆的那一笔墨圈 */
  debugExt('inkCircle', (x: number, y: number, z: number, r = 1, ms = 420) => inkCircle(new THREE.Vector3(x, y, z), r, ms))

  return {
    name: 'telegraph',
    paced: true,
    init() {
      painter = new TelegraphPainter(g)
      if (typeof document !== 'undefined') edges = new EdgeStrokes(g)
    },
    fixedUpdate() {
      if (!g.combat) return
      sync()
      scratch()
    },
    lateUpdate(dt) {
      if (!painter) return
      const ms = dt * 1000
      sync()
      painter.begin()
      const now = clock()
      if (edges) edges.marks.length = 0
      const ppos = g.player?.state.position
      for (const [id, r] of recs) {
        const e = r.e
        const spec = e.spec
        let p = e.progress
        let fade = 1
        if (r.erase >= 0) {
          r.erase += ms
          if (r.erase >= ERASE_MS) {
            recs.delete(id)
            continue
          }
          fade = 1 - r.erase / ERASE_MS
          fade *= fade
        }
        r.p = p
        const front = r.erase >= 0 ? Math.min(inkFront(spec, p), 0) : inkFront(spec, p)
        const age = now - e.t0
        const drawMs = clamp(spec.ms * 0.22, DRAW_MIN_MS, DRAW_MAX_MS)
        const drawn = r.erase >= 0 ? 1 : clamp(age / drawMs, 0, 1)
        const land = !e.cancelled && p >= 1 ? clamp((age - spec.ms) / LINGER_MS, 0, 1) : -1
        const seed = (e.id * 7919) % 9973
        const sig = specSig(spec)
        if (!r.strokes || sig !== r.sig) {
          r.strokes = buildStrokes(g, spec, seed, r.ringStart)
          r.sig = sig
        }
        const strokes = r.strokes
        const B: [number, number, number, number] = [front, drawn * 1.02, land, fade]
        const from = clamp(spec.inkFrom ?? 0, 0, 1)
        for (const st of strokes) painter.stroke(st, B, p, from)
        // 屏幕边沿：近处的、还没落墨的、出手的疵自己在画面外的（看得见它就不画：线和疵都在眼前）
        if (edges && ppos && r.erase < 0 && land < 0) {
          ownerPoint(spec, _anchor)
          if (Math.hypot(_anchor.x - ppos.x, _anchor.z - ppos.z) < EDGE_RANGE) {
            edges.locate(_anchor, { owner: spec.owner, x: 0, y: 0, dx: 0, dy: 0, p, fade: Math.min(1, drawn * 1.5), seed }, edges.marks)
          }
        }
      }
      // 点化的墨圈
      for (let i = decors.length - 1; i >= 0; i--) {
        const d = decors[i]
        d.age += ms
        const total = d.ms + DECOR_HOLD_MS + DECOR_FADE_MS
        if (d.age >= total) {
          decors.splice(i, 1)
          continue
        }
        const drawn = clamp(d.age / d.ms, 0, 1)
        const k = 1 - (1 - drawn) * (1 - drawn)
        const fade = 1 - clamp((d.age - d.ms - DECOR_HOLD_MS) / DECOR_FADE_MS, 0, 1)
        if (!d.st) {
          const pts = ringPoints(g, d.center, d.radius, d.start, d.seed, 0.02)
          d.st = { pts, s: fractions(pts), width: W_DECOR, role: R_DECOR, seed: d.seed, closed: false }
        }
        painter.stroke(d.st, [1, k * 1.01, -1, fade], 1)
      }
      painter.end()
      edges?.draw(visibleUi())
    },
    resize() {
      edges?.resize()
    },
  }
}
