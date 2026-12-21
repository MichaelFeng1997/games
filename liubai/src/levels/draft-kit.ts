// 稿院的造法：一套攒几何的小工具（墨的网格、炭稿的线、碰撞盒，三样按“段”对齐），和两种材质。
//
// 一段 = 一次上墨的最小单位：它的墨色、炭线、碰撞盒同进同出。段号全稿院统一编（一张上墨时刻的小纹理）。
// 纹理是两个通道：R = 这一段上墨的游戏时刻（NOT_INKED = 还没有），G = 这一段“褪成灰痕”的时刻（一处一稿：
// 落了另一稿的那一稿）。墨的材质按 R 一笔甩出来、湿了再干；炭稿的材质按 R 消失、按 G 淡成一道灰痕。
//
// 画法跟着 props/buildings.ts（界画的规矩）：木作墨线 + 赭石，屋面淡墨的瓦、檐口一道石青，粉墙是淡赭的泥，
// 石作与山石同一支笔；上墨的时序跟着 props/sketch.ts 的栈道（湿黑一笔甩出 → 漫开 → 干成木色 → 罩色）。
// 颜色只取 render/glsl.ts 的调色盘；颜料没研到的，layPigment 自己不上。

import * as THREE from 'three'
import { makePaintMaterial, makeStrokeMaterial } from '../render/materials'
import { STONE_GLSL } from '../props/rocks'
import { PROPS_FRAG } from '../props/shade'
import { CharcoalBuilder, InkBuilder, NOT_INKED, type SegBox } from '../props/sketch'

// 部件号（vColor.r × 10）
export const D_TIMBER = 0
export const D_POST = 1
export const D_TILE = 2
export const D_UNDER = 3
export const D_STONE = 4
export const D_WALL = 5
export const D_DARK = 6
export const D_PLANK = 7
export const D_PAPER = 8
export const D_BAMBOO = 9

// vColor.b 的记号
/** 纸：画案上的起稿（山形 + 三点色标） */
export const F_SKETCH = 0.2
/** 纸：晒着的画（几笔淡墨山水） */
export const F_SCROLL = 0.4
/** 纸、粉墙：一行行字（题签、题壁） */
export const F_GLYPH = 0.6
/** 暗处：格子门窗 */
export const F_LATTICE = 0.8
/** 瓦：檐口那一道釉 */
export const F_EAVE = 0.95

export const UP = new THREE.Vector3(0, 1, 0)

/** 一个水平的本地坐标系：原点、前方 f、右手 r（同 buildings.ts：yaw 0 朝 −z） */
export class Frame {
  readonly o: THREE.Vector3
  readonly f: THREE.Vector3
  readonly r: THREE.Vector3
  constructor(x: number, z: number, fx: number, fz: number) {
    this.o = new THREE.Vector3(x, 0, z)
    this.f = new THREE.Vector3(fx, 0, fz).normalize()
    this.r = new THREE.Vector3(-this.f.z, 0, this.f.x)
  }
  static yaw(x: number, z: number, yaw: number): Frame {
    return new Frame(x, z, -Math.sin(yaw), -Math.cos(yaw))
  }
  /** 本地 (x 右, y 世界高度, z 前) → 世界 */
  at(x: number, y: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(this.o).addScaledVector(this.r, x).addScaledVector(this.f, z).setY(y)
  }
  /** 盒子的三根轴（右手系）：r、上、−f */
  get axes(): [THREE.Vector3, THREE.Vector3, THREE.Vector3] {
    return [this.r, UP, this.f.clone().negate()]
  }
}

export type ColKind = 'solid' | 'rail' | 'none'

export interface PartOpts {
  col?: ColKind
  /** vColor.b 记号 */
  flag?: number
  /** 横向进度（上墨那一笔从哪头到哪头），沿盒子的 x 轴 */
  across?: [number, number]
  /** 炭稿：'edges' 十二条边，'outline' 只画竖边和顶边，'none' 不画 */
  sketch?: 'edges' | 'outline' | 'none'
  /** 炭线的宽、浓淡 */
  sw?: number
  sk?: number
}

interface ColBox {
  c: THREE.Vector3
  ax: THREE.Vector3
  ay: THREE.Vector3
  az: THREE.Vector3
  h: THREE.Vector3
  rail: boolean
}

/** 一段的账：碰撞盒、中心（上墨的先后按离起笔处多远） */
export interface KitSeg {
  index: number
  boxes: ColBox[]
  center: THREE.Vector3
  n: number
}

/**
 * 攒几何：墨（InkBuilder）、炭稿（CharcoalBuilder）、碰撞（先按段记着，build 时一段一段连续写进去，
 * 好让每段在合并后的碰撞缓冲里是一截连续的顶点）。
 */
export class Kit {
  readonly ink = new InkBuilder()
  readonly ch = new CharcoalBuilder()
  readonly segs: KitSeg[] = []
  private cur: KitSeg | null = null
  private seed = 9157

  rand(): number {
    this.seed = (this.seed * 16807) % 2147483647
    return (this.seed - 1) / 2147483646
  }

  /** 开一段新的，返回段号 */
  seg(): number {
    const s: KitSeg = { index: this.segs.length, boxes: [], center: new THREE.Vector3(), n: 0 }
    this.segs.push(s)
    this.cur = s
    return s.index
  }

  use(index: number): void {
    this.cur = this.segs[index]
  }

  get current(): number {
    return this.cur ? this.cur.index : -1
  }

  /** 一个有朝向的盒子 */
  box(c: THREE.Vector3, ax: THREE.Vector3, ay: THREE.Vector3, az: THREE.Vector3, hx: number, hy: number, hz: number, part: number, o: PartOpts = {}): void {
    const sg = this.cur!
    const before = this.ink.count
    this.ink.boxPart(c, ax, ay, az, hx, hy, hz, part, sg.index, o.across ?? [0, 1])
    if (o.flag !== undefined) for (let i = before; i < this.ink.count; i++) this.ink.col[i * 3 + 2] = o.flag
    const col = o.col ?? 'solid'
    if (col !== 'none') sg.boxes.push({ c: c.clone(), ax: ax.clone(), ay: ay.clone(), az: az.clone(), h: new THREE.Vector3(hx, hy, hz), rail: col === 'rail' })
    sg.center.multiplyScalar(sg.n).add(c).multiplyScalar(1 / (sg.n + 1))
    sg.n++
    const sk = o.sketch ?? 'edges'
    if (sk !== 'none') this.boxLines(c, ax, ay, az, hx, hy, hz, sk, o.sw ?? 0.04, o.sk ?? 0.9)
  }

  /** 在坐标系里摆一个正的盒子：中心 (x, y, z)（y 是世界高度），半尺寸沿 r、上、f */
  fbox(fr: Frame, x: number, y: number, z: number, hx: number, hy: number, hz: number, part: number, o: PartOpts = {}): void {
    const [ax, ay, az] = fr.axes
    this.box(fr.at(x, y, z), ax, ay, az, hx, hy, hz, part, o)
  }

  /** 竖的柱子：底 p、高 h、半宽 w；上墨从上往下一点 */
  post(p: THREE.Vector3, h: number, w: number, part: number, fr: Frame, o: PartOpts = {}): void {
    // 盒子的 x 轴朝上：横向进度就是高度（across 1→0：从上往下）
    const ax = UP
    const ay = fr.f.clone()
    const az = new THREE.Vector3().crossVectors(ax, ay)
    this.box(p.clone().addScaledVector(UP, h / 2), ax, ay, az, h / 2, w, w, part, { across: [1, 0], sketch: 'outline', ...o })
  }

  /** 两点之间一根方木（截面 w × h，竖向的截面朝上） */
  beam(a: THREE.Vector3, e: THREE.Vector3, w: number, h: number, part: number, o: PartOpts = {}): void {
    const d = e.clone().sub(a)
    const len = d.length()
    if (len < 1e-4) return
    const ax = d.multiplyScalar(1 / len)
    let az = new THREE.Vector3().crossVectors(ax, UP)
    if (az.lengthSq() < 1e-6) az = new THREE.Vector3(1, 0, 0)
    az.normalize()
    const ay = new THREE.Vector3().crossVectors(az, ax).normalize()
    this.box(a.clone().add(e).multiplyScalar(0.5), ax, ay, az, len / 2, h / 2, w / 2, part, o)
  }

  /**
   * 一片斜的板（屋面、坡道）：沿 edge 方向（单位）长 2·half，从 p0（上沿中点）斜到 p1（下沿中点），厚 t。
   * 碰撞盒同形（屋面能走）。
   */
  slab(p0: THREE.Vector3, p1: THREE.Vector3, edge: THREE.Vector3, half: number, t: number, part: number, o: PartOpts = {}): void {
    const down = p1.clone().sub(p0)
    const len = down.length()
    const az = down.multiplyScalar(1 / len)
    const ax = edge.clone().normalize()
    let ay = new THREE.Vector3().crossVectors(az, ax)
    let azz = az
    if (ay.y < 0) {
      ay = ay.negate()
      azz = az.clone().negate()
    }
    const c = p0.clone().add(p1).multiplyScalar(0.5).addScaledVector(ay, -t / 2)
    this.box(c, ax, ay, azz, half, t / 2, len / 2, part, o)
  }

  /** 一块三角（山墙）：三个顶点、法线朝 n；不进碰撞 */
  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, n: THREE.Vector3, part: number, flag = 0): void {
    const k = this.ink
    const base = k.count
    const sg = this.cur!.index
    for (const p of [a, b, c]) {
      k.pos.push(p.x, p.y, p.z)
      k.nor.push(n.x, n.y, n.z)
      k.uv.push(p.x * n.z - p.z * n.x, p.y)
      k.col.push(part / 10, (p.y - Math.min(a.y, b.y, c.y)) / Math.max(0.01, Math.max(a.y, b.y, c.y) - Math.min(a.y, b.y, c.y)), flag)
      k.seg.push(sg)
      k.box.push(0, 0, 0)
      k.half.push(0, 0, 0)
    }
    const e1 = b.clone().sub(a)
    const e2 = c.clone().sub(a)
    if (e1.cross(e2).dot(n) >= 0) k.idx.push(base, base + 1, base + 2)
    else k.idx.push(base, base + 2, base + 1)
    this.line([a, b, c, a])
  }

  /** 一道炭线（折线），属于当前段 */
  line(pts: THREE.Vector3[], w = 0.03, k = 0.8): void {
    this.ch.line(pts, this.cur!.index, w, k, this.rand() * 40)
  }

  /** 盒子的炭稿：边往外多出一点（起稿的线不收在角上），略抖 */
  private boxLines(c: THREE.Vector3, ax: THREE.Vector3, ay: THREE.Vector3, az: THREE.Vector3, hx: number, hy: number, hz: number, mode: 'edges' | 'outline', w: number, k: number): void {
    const P = (sx: number, sy: number, sz: number) => c.clone().addScaledVector(ax, sx * hx).addScaledVector(ay, sy * hy).addScaledVector(az, sz * hz)
    const edge = (a: THREE.Vector3, b: THREE.Vector3) => {
      const d = b.clone().sub(a)
      const len = d.length()
      if (len < 0.05) return
      const over = Math.min(0.25, len * 0.06) * (0.5 + this.rand())
      const j = () => (this.rand() - 0.5) * 0.04
      const a2 = a.clone().addScaledVector(d, -over / len).add(new THREE.Vector3(j(), j(), j()))
      const b2 = b.clone().addScaledVector(d, over / len).add(new THREE.Vector3(j(), j(), j()))
      // 长线中间断一下（炭条提起来再落）
      if (len > 3 && this.rand() < 0.6) {
        const m = 0.35 + this.rand() * 0.3
        const g = Math.min(0.35, len * 0.04)
        const m0 = a2.clone().lerp(b2, m - g / len / 2)
        const m1 = a2.clone().lerp(b2, m + g / len / 2)
        this.line([a2, m0], w, k)
        this.line([m1, b2], w, k)
      } else this.line([a2, b2], w, k)
    }
    const s = [-1, 1]
    // 竖边
    for (const x of s) for (const z of s) edge(P(x, -1, z), P(x, 1, z))
    // 顶边
    for (const x of s) edge(P(x, 1, -1), P(x, 1, 1))
    for (const z of s) edge(P(-1, 1, z), P(1, 1, z))
    if (mode === 'outline') return
    for (const x of s) edge(P(x, -1, -1), P(x, -1, 1))
    for (const z of s) edge(P(-1, -1, z), P(1, -1, z))
  }

  /** 碰撞几何：一段一段连续写，记下每段的顶点范围与栏杆的范围 */
  buildCollider(): { geo: THREE.BufferGeometry; ranges: [number, number][]; rails: [number, number][][]; boxes: SegBox[][] } {
    const pos: number[] = []
    const idx: number[] = []
    const ranges: [number, number][] = []
    const rails: [number, number][][] = []
    const boxes: SegBox[][] = []
    const q = [
      [0, 1, 3, 2],
      [4, 6, 7, 5],
      [0, 4, 5, 1],
      [2, 3, 7, 6],
      [0, 2, 6, 4],
      [1, 5, 7, 3],
    ]
    for (const sg of this.segs) {
      const start = pos.length / 3
      const rl: [number, number][] = []
      const bx: SegBox[] = []
      for (const b of sg.boxes) {
        const base = pos.length / 3
        for (let i = 0; i < 8; i++) {
          const sx = i & 1 ? 1 : -1
          const sy = i & 2 ? 1 : -1
          const sz = i & 4 ? 1 : -1
          pos.push(
            b.c.x + b.ax.x * sx * b.h.x + b.ay.x * sy * b.h.y + b.az.x * sz * b.h.z,
            b.c.y + b.ax.y * sx * b.h.x + b.ay.y * sy * b.h.y + b.az.y * sz * b.h.z,
            b.c.z + b.ax.z * sx * b.h.x + b.ay.z * sy * b.h.y + b.az.z * sz * b.h.z,
          )
        }
        for (const [a, bb, c2, d] of q) idx.push(base + a, base + c2, base + bb, base + a, base + d, base + c2)
        if (b.rail) rl.push([base, base + 8])
        else bx.push({ c: b.c, ax: b.ax, ay: b.ay, az: b.az, h: b.h })
      }
      ranges.push([start, pos.length / 3])
      rails.push(rl)
      boxes.push(bx)
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    geo.setIndex(new THREE.Uint32BufferAttribute(idx, 1))
    return { geo, ranges, rails, boxes }
  }
}

/** 上墨、褪痕时刻的小纹理：一行，每段一个像素，RG */
export function makeDraftTimes(count: number): { tex: THREE.DataTexture; data: Float32Array } {
  const w = Math.max(1, count)
  const data = new Float32Array(w * 2)
  for (let i = 0; i < w; i++) {
    data[i * 2] = NOT_INKED
    data[i * 2 + 1] = NOT_INKED
  }
  const tex = new THREE.DataTexture(data, w, 1, THREE.RGFormat, THREE.FloatType)
  tex.minFilter = THREE.NearestFilter
  tex.magFilter = THREE.NearestFilter
  tex.needsUpdate = true
  return { tex, data }
}

// ───────────────────────────── 墨 ─────────────────────────────

const INK_VERT = /* glsl */ `
in float aSeg;
in vec3 aBox;
in vec3 aHalf;
out float vSeg;
out vec3 vBox;
out vec3 vHalf;
void vertLocal(inout vec3 p, inout vec3 n) {
  vSeg = aSeg;
  vBox = aBox;
  vHalf = aHalf;
}
`

const INK_FRAG = /* glsl */ `
${PROPS_FRAG}
${STONE_GLSL}
in float vSeg;
in vec3 vBox;
in vec3 vHalf;
uniform sampler2D uInkT;

float faceEdge() {
  vec3 e = (1.0 - abs(vBox)) * vHalf;
  return e.x + e.y + e.z - min(e.x, min(e.y, e.z)) - max(e.x, max(e.y, e.z));
}

vec3 timber(vec3 N, float lit, float grainScale) {
  vec3 wp = vWorldPos;
  float t = washRamp(lit + (tnoise(vUv * vec2(0.6, 4.0) + vSeg * 0.37) - 0.5) * 0.12);
  vec3 col = inkWash(mix(0.46, 0.84, t));
  col = layPigment(col, mix(C_OCHRE_DEEP, C_OCHRE, 0.3 + 0.6 * t), 0.55, PIG_OCHRE, wp);
  float grain = smoothstep(0.62, 0.8, tnoise(vec2(vUv.x * 0.8 + vSeg, vUv.y * 18.0 * grainScale)));
  float near = 1.0 - smoothstep(0.02, 0.06, pixelSize());
  return mix(col, INK_WARM, grain * near * 0.32);
}

/** 一格里的一个“字”：几笔横、竖、撇（随机），f 是格内 0..1 */
float glyph(vec2 id, vec2 f) {
  f = (f - 0.5) * 1.25 + 0.5;
  float gl = 0.0;
  for (int k = 0; k < 5; k++) {
    vec3 h = vec3(hash13(vec3(id, float(k) * 7.1 + 3.0)), hash13(vec3(id, float(k) * 7.1 + 41.0)), hash13(vec3(id, float(k) * 7.1 + 83.0)));
    float on = step(float(k), 1.0 + h.z * 4.0);
    if (h.x < 0.4) {
      float y = 0.12 + 0.76 * h.y;
      gl = max(gl, on * aaLine(abs(f.y - y), 0.055) * step(0.1 + 0.3 * h.z, f.x) * step(f.x, 0.55 + 0.35 * fract(h.z * 7.0)));
    } else if (h.x < 0.75) {
      float x = 0.15 + 0.7 * h.y;
      gl = max(gl, on * aaLine(abs(f.x - x), 0.06) * step(0.05 + 0.35 * h.z, f.y) * step(f.y, 0.6 + 0.35 * fract(h.z * 5.0)));
    } else {
      float sg = h.y < 0.5 ? 1.0 : -1.0;
      vec2 c0 = vec2(0.5 + (h.z - 0.5) * 0.4, 0.45);
      vec2 dir = normalize(vec2(sg * 0.7, -1.0));
      vec2 r = f - c0;
      float al = dot(r, dir);
      float ac = abs(dot(r, vec2(-dir.y, dir.x)));
      gl = max(gl, on * aaLine(ac, 0.05 + 0.02 * smoothstep(-0.3, 0.35, al)) * step(-0.32, al) * step(al, 0.38));
    }
  }
  return gl * step(0.12, hash12(id + 5.0)) * step(abs(f.x - 0.5), 0.5) * step(abs(f.y - 0.5), 0.5);
}

/** 竖排的几行字：q 是面上的米，cell 字格大小，返回墨的浓度 */
float writing(vec2 q, vec2 cell, vec2 box) {
  vec2 id = floor(q / cell);
  vec2 f = fract(q / cell);
  float inside = step(abs(q.x), box.x) * step(abs(q.y), box.y);
  float near = 1.0 - smoothstep(0.012, 0.03, pixelSize());
  return max(glyph(id, f) * inside * near, inside * (1.0 - near) * 0.22);
}

vec3 dryColor(int part, vec3 N, float lit, out float line) {
  vec3 wp = vWorldPos;
  float t = washRamp(lit);
  float flag = vColor.b;
  vec3 col;
  line = 1.0;
  if (part == ${D_TIMBER}) {
    col = timber(N, lit, 1.0);
  } else if (part == ${D_POST}) {
    col = timber(N, lit, 0.5);
    col = layPigment(col, mix(C_CINNABAR * 0.7, C_CINNABAR, t), 0.8, PIG_RED, wp);
  } else if (part == ${D_TILE}) {
    float row = vUv.x / 0.26;
    float d = abs(fract(row) - 0.5);
    float far = smoothstep(0.03, 0.065, pixelSize());
    float ridge = aaLine(d, 0.09) * (1.0 - far);
    float eave = step(0.9, flag) * smoothstep(0.55, 0.95, vBox.z * sign(N.y + 0.001) * 0.5 + 0.5);
    col = inkWash(mix(0.48, 0.78, t) - far * 0.05 - ridge * 0.14);
    col = layPigment(col, mix(C_AZURITE_DEEP, C_AZURITE, t), 0.07 + eave * 0.7, PIG_BLUE, wp);
    col = mix(col, INK, ridge * 0.4);
    lbLineN = N;
  } else if (part == ${D_UNDER}) {
    float rafter = aaLine(abs(fract(vUv.x / 0.3) - 0.5), 0.16);
    col = inkWash(0.3 + 0.12 * rafter);
    col = layPigment(col, C_OCHRE_DEEP, 0.4, PIG_OCHRE, wp);
    line = 0.8;
  } else if (part == ${D_STONE}) {
    float lw;
    col = stonePaint(N, 0.3, 0.3 + vSeg * 0.01, 0.15, 2.0, lw);
    col = mix(col, inkWash(0.84), 0.3);
    // 条石：在这一面自己的平面上砌缝（一层 0.5 米，竖缝隔层错开）
    vec3 q3 = vBox * vHalf;
    vec3 ab = abs(vBox);
    vec2 q = ab.x > max(ab.y, ab.z) - 1e-3 ? q3.zy : (ab.z > ab.y ? q3.xy : q3.xz);
    float row = floor(q.y / 0.5);
    float dh = abs(fract(q.y / 0.5) - 0.5) * 0.5;
    float dv = abs(fract(q.x / 1.1 + 0.5 * mod(row, 2.0)) - 0.5) * 1.1;
    float seam = max(aaLine(0.25 - dh, 0.02), aaLine(dv, 0.022));
    col = mix(col, INK_WARM, seam * 0.4 * (1.0 - smoothstep(0.02, 0.05, pixelSize())));
  } else if (part == ${D_WALL}) {
    // 粉墙：蛤粉刷过的泥墙，抹得不匀，墙脚一溜泥色
    float n = tnoise(wp.xz * 1.7 + wp.y * 2.3);
    col = inkWash(mix(0.8, 0.95, t) - (n - 0.5) * 0.05);
    col = layPigment(col, C_OCHRE_PALE, 0.22, PIG_OCHRE, wp);
    float foot = 1.0 - smoothstep(0.0, 0.5, vBox.y * vHalf.y + vHalf.y);
    col = mix(col, inkWash(0.58), foot * 0.5);
    if (flag > 0.5 && flag < 0.7) {
      // 题壁：面上一块竖排的字
      vec2 q = vec2(vBox.x * vHalf.x, vBox.y * vHalf.y);
      col = mix(col, INK, writing(q - vec2(0.0, 0.1), vec2(0.2, 0.19), vec2(1.25, 0.8)) * 0.85);
    }
  } else if (part == ${D_DARK}) {
    col = inkWash(0.2);
    if (flag > 0.7 && flag < 0.9) {
      vec2 g2 = fract(vec2(vBox.x * vHalf.x, vBox.y * vHalf.y) * vec2(4.0, 3.0));
      float bars = max(aaLine(abs(g2.x - 0.5), 0.07), aaLine(abs(g2.y - 0.5), 0.07));
      col = mix(inkWash(0.24), timber(N, lit, 1.0), bars);
    }
    line = 0.6;
  } else if (part == ${D_PLANK}) {
    float seam = aaLine(abs(fract(vUv.x / 0.32) - 0.5), 0.05);
    col = timber(N, lit, 1.0);
    col = mix(col, INK_WARM, seam * 0.5 * (1.0 - smoothstep(0.02, 0.05, pixelSize())));
    lbLineN = N;
  } else if (part == ${D_PAPER}) {
    // 纸：比绢亮一点
    col = mix(SILK_LIGHT, C_WHITE, 0.4);
    vec2 q = vec2(vBox.x * vHalf.x, vBox.y * vHalf.y);
    float near = 1.0 - smoothstep(0.01, 0.03, pixelSize());
    if (flag > 0.1 && flag < 0.3) {
      // 起稿：两三道山的轮廓（炭）+ 三点色标：石绿（山脚）、赭石（坡）、石青（远山）
      float hills = 0.0;
      for (int k = 0; k < 3; k++) {
        float fk = float(k);
        float y = -0.12 + fk * 0.09 + 0.07 * sin(q.x * (6.0 + fk * 3.0) + fk * 2.1) + 0.03 * sin(q.x * 17.0 + fk);
        hills = max(hills, aaLine(abs(q.y - y), 0.006) * (0.55 - fk * 0.12));
      }
      col = mix(col, mix(INK, SILK, 0.35), hills * near);
      float d1 = length(q - vec2(-0.12, -0.14));
      float d2 = length(q - vec2(0.08, -0.02));
      float d3 = length(q - vec2(0.17, 0.12));
      col = mix(col, C_MALACHITE, (1.0 - smoothstep(0.012, 0.018, d1)));
      col = mix(col, C_OCHRE, (1.0 - smoothstep(0.012, 0.018, d2)));
      col = mix(col, C_AZURITE, (1.0 - smoothstep(0.012, 0.018, d3)));
    } else if (flag > 0.3 && flag < 0.5) {
      // 晒着的画：几笔淡墨的远山、一道水平线
      float y = 0.25 * sin(q.x * 1.7 + vSeg) + 0.1 * sin(q.x * 4.3 + vSeg * 2.0);
      float m = smoothstep(0.02, -0.03, q.y - y + 0.2) * smoothstep(-0.9, -0.2, q.y);
      col = mix(col, inkWash(0.62), m * 0.45);
      col = mix(col, inkWash(0.4), aaLine(abs(q.y - y + 0.2), 0.012) * 0.6 * near);
    } else if (flag > 0.5 && flag < 0.7) {
      col = mix(col, INK, writing(q, vec2(0.11, 0.1), vec2(0.06, 0.42)) * 0.9);
    }
    line = 0.7;
  } else {
    // 竹：青竹，节一道墨
    float node = aaLine(abs(fract(vUv.y / 0.42) - 0.5), 0.04);
    col = inkWash(mix(0.5, 0.78, t));
    col = layPigment(col, mix(C_MALACHITE_DEEP, C_MALACHITE, t), 0.5, PIG_GREEN, wp);
    col = mix(col, INK, node * 0.5);
  }
  return col;
}

void paint(inout vec3 col, inout float line, vec3 N) {
  float t0 = texelFetch(uInkT, ivec2(int(vSeg + 0.5), 0), 0).r;
  float age = uTime - t0;
  if (age < 0.0) discard;
  int part = partId();
  float across = vColor.g;
  // 长的部件，那一笔也拖得久一点
  float dur = clamp(0.14 + vHalf.x * 0.06, 0.14, 0.7);
  float delay = part == ${D_TILE} ? 0.12 : part == ${D_POST} ? 0.04 : part == ${D_PAPER} ? 0.2 : 0.0;
  float a = age - delay;
  if (a < 0.0) discard;
  float head = smoothstep(0.0, dur, a) * 1.1 - 0.04;
  float rag = (tnoise(vec2(vUv.y * 9.0 + vSeg, vSeg * 3.1)) - 0.5) * 0.08;
  if (across > head + rag) discard;

  float lit = paintLit(N);
  float lineK;
  vec3 dry = dryColor(part, N, lit, lineK);
  float tip = 1.0 - smoothstep(0.0, 0.18, head - across);
  float fresh = 1.0 - smoothstep(0.08, 0.6, a);
  float wet = 1.0 - smoothstep(0.45, 2.2, a);
  float e = faceEdge();
  float hasBox = step(0.001, vHalf.x);
  float rimW = mix(0.018, 0.05, wet);
  float rim = hasBox * (1.0 - smoothstep(rimW * 0.4, rimW, e));
  vec3 wetCol = mix(inkWash(0.32), INK_WARM, 0.25);
  col = mix(dry, wetCol, wet * 0.8);
  col = mix(col, INK, rim * mix(0.22, 0.75, wet));
  col = mix(col, INK, max(fresh, tip * (1.0 - smoothstep(0.1, 0.4, a))) * 0.92);
  col = granulate(col, vWorldPos, distance(vWorldPos, uCamPos));
  line = lineK;
  if (part != ${D_TILE} && part != ${D_PLANK}) lbLineN = N;
}
`

export function makeDraftInkMaterial(name: string, tex: THREE.Texture, id: number): THREE.ShaderMaterial {
  return makePaintMaterial({ name, id, vertexColors: true, vertex: INK_VERT, fragment: INK_FRAG, uniforms: { uInkT: { value: tex } } })
}

// ───────────────────────────── 炭稿 ─────────────────────────────

const CHAR_VERT = /* glsl */ `
in float aSide;
in float aSeg;
in vec2 aWid;
out float vSeg;
out float vWeight;
out float vPx;
uniform float uPx;
uniform float uSketchPulse;
void vertWorld(inout vec3 wp, inout vec3 wn) {
  vec3 t = normalize(wn);
  vec3 vdir = normalize(wp - uCamPos);
  vec3 sd = cross(t, vdir);
  float l = length(sd);
  sd = l > 1e-4 ? sd / l : vec3(0.0, 1.0, 0.0);
  float dist = distance(wp, uCamPos);
  float px = dist * uPx;
  float w = max(aWid.x, px * (1.7 + uSketchPulse * 1.6)) * (1.0 + uSketchPulse * 0.6);
  wp += sd * aSide * w * 0.5;
  vSeg = aSeg;
  vWeight = aWid.y;
  vPx = px;
}
`

/**
 * 炭稿（同 props/sketch.ts 的柳炭线）。多一个“灰痕”：一处一稿里没落成的那一稿，线淡到两成，
 * 颗粒更散，像用手背抹过一遍。uSketchPulse：整座稿院亮一下（一稿落成时，另一稿褪掉的那一刻）。
 */
const CHAR_FRAG = /* glsl */ `
in float vSeg;
in float vWeight;
in float vPx;
uniform sampler2D uInkT;
uniform float uSketchPulse;
uniform vec4 uCamFade;

vec4 stroke() {
  vec2 tt = texelFetch(uInkT, ivec2(int(vSeg + 0.5), 0), 0).rg;
  float inked = smoothstep(0.02, 0.35, uTime - tt.r);
  if (inked >= 1.0) return vec4(0.0);
  float faded = smoothstep(0.0, 1.4, uTime - tt.g);
  if (vViewZ - sceneViewZ() > 0.12 + vViewZ * 0.004) return vec4(0.0);
  float u = vUv.x;
  float across = abs(vUv.y - 0.5) * 2.0;
  float k = 1.0 / max(1.0, vPx * 14.0);
  float grain = tnoise(vec2(u * 11.0 * k, vSeg * 0.13 + vUv.y * 1.7));
  float dots = smoothstep(0.28 + faded * 0.25, 0.62 + faded * 0.2, grain);
  float press = 0.55 + 0.45 * smoothstep(0.25, 0.75, tnoise(vec2(u * 0.9 + 3.1, vSeg * 0.07)));
  float edge = 1.0 - smoothstep(0.35, 1.0, across);
  float n = uNight;
  float shimmer = 0.85 + 0.15 * sin(u * 0.35 - uTime * 0.6 + vSeg * 0.01);
  float a = vWeight * edge * press * mix(0.38 + 0.62 * dots, 0.5 + 0.5 * dots, n);
  a *= mix(0.5, 0.8 * shimmer, n);
  vec3 day = mix(INK, SILK, 0.26);
  vec3 col = mix(day, C_SILVER, n);
  col = mix(col, mix(C_WHITE, C_SILVER, n), uSketchPulse);
  a = mix(a, min(1.0, vWeight * edge * (0.75 + 0.25 * dots) * 1.2), uSketchPulse * (1.0 - faded));
  a *= (1.0 - inked) * mix(1.0, 0.2, faded);
  // 贴着镜头的炭线淡掉（线宽按世界宽度算，两米以内在画面上成了一大道灰条），
  // 挡在镜头和人之间那一段的也淡到两成（uCamFade.xyz 是人的胸口，镜头每帧写）
  a *= smoothstep(1.1, 2.6, vViewZ);
  vec3 cab = uCamFade.xyz - uCamPos;
  float cL = max(length(cab), 1e-3);
  vec3 cdir = cab / cL;
  vec3 cap = vWorldPos - uCamPos;
  float ct = dot(cap, cdir);
  float cIn = (1.0 - smoothstep(0.7, 1.3, length(cap - cdir * ct))) * smoothstep(0.2, 0.6, ct) * (1.0 - smoothstep(cL - 0.6, cL - 0.2, ct));
  a *= 1.0 - 0.8 * cIn;
  return vec4(col, a);
}
`

export function makeDraftCharcoalMaterial(name: string, tex: THREE.Texture, pulse: { value: number }, px: { value: number }): THREE.ShaderMaterial {
  return makeStrokeMaterial({
    name,
    vertex: CHAR_VERT,
    fragment: CHAR_FRAG,
    uniforms: { uInkT: { value: tex }, uSketchPulse: pulse, uPx: px },
    night: false,
    depthTest: false,
  })
}

/** 点 p 到有朝向的盒子的距离（盒内为 0） */
export function distBox(p: THREE.Vector3, b: SegBox): number {
  const dx = p.x - b.c.x
  const dy = p.y - b.c.y
  const dz = p.z - b.c.z
  const lx = Math.max(0, Math.abs(dx * b.ax.x + dy * b.ax.y + dz * b.ax.z) - b.h.x)
  const ly = Math.max(0, Math.abs(dx * b.ay.x + dy * b.ay.y + dz * b.ay.z) - b.h.y)
  const lz = Math.max(0, Math.abs(dx * b.az.x + dy * b.az.y + dz * b.az.z) - b.h.z)
  return Math.sqrt(lx * lx + ly * ly + lz * lz)
}
