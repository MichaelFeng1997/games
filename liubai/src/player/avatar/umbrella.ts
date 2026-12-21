// 油纸伞。收着的时候是斜背在身后的一根；滑翔时在头顶撑开——伞骨一根根甩出去，纸面绷紧。
//
// 整把伞是一个网格、一次绘制：伞面、撑骨的位置都由顶点着色器按“张开程度”算出来，
// 所以开合不需要任何骨骼。没找到朱砂之前是素油纸加墨线，之后是全画面唯一的一大块朱红。
//
// 接、挡、扇时伞握在左手、在身前撑开（UmbrellaHold）。招式叠加层（pose-combat.ts）登记一个 hold 函数；
// avatar.ts 每帧摆好背着 / 滑翔的伞之后，这里按 hold 的权重把伞从那个位置挪到左手掌心、转到给定的朝向、开合。

import * as THREE from 'three'
import { makePaintMaterial } from '../../render/materials'
import { GROUP, ID_BASE } from './consts'
import { setBasis } from './skeleton'

/** 伞的尺寸（伞自身的坐标：柄底在原点，伞杆沿 +Y） */
export const UMB = {
  /** 伞顶（伞骨的铰点）高度 */
  hub: 1.0,
  /** 伞骨长 */
  rib: 0.86,
  ribs: 20,
  /** 手握的位置 */
  grip: 0.1,
} as const

const TAU = Math.PI * 2

const VERT = /* glsl */ `
in vec4 aU;
uniform float uOpen;
uniform float uBillow;
out vec4 vU;
out float vFold;

const float HUB = ${UMB.hub.toFixed(3)};
const float RIB = ${UMB.rib.toFixed(3)};
const float NRIB = ${UMB.ribs.toFixed(1)};

// 伞骨上 s 处离伞杆的距离与比伞顶低多少
vec2 ribRZ(float s, float open) {
  // 伞骨与伞杆（朝下）的夹角：收拢时贴着伞杆，张开后根部近乎水平、梢部略垂，成一个浅浅的穹
  float a0 = mix(0.046, 1.30, open);
  float c = max(0.27 * open + 0.08 * uBillow * open, 1.0e-3);
  float a1 = a0 - c * s;
  return RIB * vec2(cos(a1) - cos(a0), sin(a0) - sin(a1)) / c + vec2(0.015, 0.0);
}

vec3 canopy(float phi, float s, float open) {
  vec2 rz = ribRZ(s, open);
  float k = fract(phi * NRIB / 6.2831853);
  float mid = sin(k * 3.14159265);
  mid *= mid;
  float fold = 1.0 - smoothstep(0.0, 0.85, open);
  // 收拢时两根伞骨之间的纸向里折；张开后檐口在两骨之间略略内收
  float r = rz.x * (1.0 - mid * (0.4 * fold + 0.022 * s * s * (1.0 - fold)));
  // 兜风：纸面在两骨之间微微鼓起
  float y = HUB - rz.y + mid * uBillow * 0.028 * s * (1.0 - fold);
  return vec3(cos(phi) * r, y, sin(phi) * r);
}

void vertLocal(inout vec3 p, inout vec3 n) {
  vU = aU;
  float open = uOpen;
  vFold = 1.0 - smoothstep(0.0, 0.85, open);
  int kind = int(aU.x + 0.5);
  if (kind == 1) {
    float phi = aU.y;
    float s = aU.z;
    vec3 c = canopy(phi, s, open);
    float e = 0.012;
    vec3 ds = canopy(phi, s + e, open) - canopy(phi, s - e, open);
    vec3 dp = canopy(phi + e, s, open) - canopy(phi - e, s, open);
    vec3 nn = normalize(cross(dp, ds));
    // 收拢时一道道褶子的法线乱跳，会被勾成一团线；让它趋向光滑的圆筒
    vec3 smoothN = normalize(vec3(cos(phi), 0.25, sin(phi)));
    n = normalize(mix(nn, smoothN, vFold * 0.9));
    p = c;
  } else if (kind == 2) {
    // 撑骨：一头在伞骨上，一头在伞杆的滑套上
    float phi = aU.y;
    float t = aU.z;
    vec2 rz = ribRZ(0.42, open);
    float yA = HUB - rz.y - 0.006;
    float LS = 0.4;
    float yB = yA - sqrt(max(LS * LS - rz.x * rz.x, 0.0));
    vec3 A = vec3(cos(phi) * rz.x, yA, sin(phi) * rz.x);
    vec3 B = vec3(cos(phi) * 0.016, yB, sin(phi) * 0.016);
    vec3 tang = vec3(-sin(phi), 0.0, cos(phi));
    p = mix(A, B, t) + tang * p.x + vec3(0.0, p.y, 0.0);
    n = normalize(vec3(cos(phi) * 0.4, -1.0, sin(phi) * 0.4));
  } else if (kind == 3) {
    // 滑套
    vec2 rz = ribRZ(0.42, open);
    float yA = HUB - rz.y - 0.006;
    float yB = yA - sqrt(max(0.4 * 0.4 - rz.x * rz.x, 0.0));
    p.y += yB;
  }
}
`

const FRAG = /* glsl */ `
in vec4 vU;
in float vFold;
uniform float uOpen;
uniform vec4 uAvatarFx;

void paint(inout vec3 col, inout float line, vec3 N) {
  int kind = int(vU.x + 0.5);
  float light = softLight(N);
  vec3 wp = vWorldPos;
  vec3 wood = layPigment(inkWash(0.34), C_OCHRE_DEEP, 0.85, PIG_OCHRE, wp);
  if (kind == 1) {
    float under = gl_FrontFacing ? 0.0 : 1.0;
    float s = vU.z;
    float k = fract(vU.y * ${UMB.ribs.toFixed(1)} / 6.2831853);
    float ribD = min(k, 1.0 - k) * 6.2831853 / ${UMB.ribs.toFixed(1)} * max(s, 0.04) * ${UMB.rib.toFixed(2)};
    // 素油纸：比绢略亮略暖的一片
    vec3 paper = mix(SILK_LIGHT, C_WHITE, 0.35);
    paper = layPigment(paper, C_OCHRE_PALE, 0.35, PIG_OCHRE, wp);
    vec3 red = mix(C_CINNABAR, C_CINNABAR_PALE, under * 0.5);
    // 朱砂略带矿物颗粒
    red *= 0.94 + 0.1 * vnoise(vec2(vU.y * 23.0, s * 60.0));
    vec3 base = layPigment(paper, red, 0.97, PIG_RED, wp);
    float haveRed = pigCov(PIG_RED, wp);
    vec3 ink = mix(INK_WARM, mix(INK, C_CINNABAR, 0.35), haveRed);
    // 伞骨：纸面上隐约透出的一道道墨线，从底下看更清楚
    float ribW = mix(0.0035, 0.0055, under);
    float rib = smoothstep(ribW * 1.6, ribW * 0.5, ribD) * mix(0.42, 0.85, under);
    // 伞面的圈线：顶上一圈深色的伞帽，近檐一道压边
    float cap = smoothstep(0.085, 0.07, s);
    float band = smoothstep(0.012, 0.006, abs(s - 0.955)) * 0.8;
    // 底下的满穿线：撑骨之间几圈细线
    float threads = 0.0;
    for (int i = 0; i < 4; i++) {
      threads = max(threads, smoothstep(0.006, 0.002, abs(s - (0.26 + float(i) * 0.045))));
    }
    threads *= under * 0.55;
    float far = smoothstep(60.0, 14.0, vViewZ);
    float marks = max(max(rib * far, band), max(cap, threads * far));
    // 收拢时只留几道褶线，腰上一道扎伞的绳
    marks = mix(marks, max(cap, smoothstep(0.3, 0.05, abs(k - 0.5)) * 0.4), vFold);
    col = mix(base, ink, clamp(marks, 0.0, 1.0));
    float tie = smoothstep(0.02, 0.012, abs(s - 0.7)) * smoothstep(0.5, 0.95, vFold);
    col = mix(col, wood * 0.8, tie);
    // 明暗：面光一侧亮，底面整体暗一档
    float shade = (1.0 - smoothstep(0.25, 0.75, light)) * 0.26 + under * 0.14;
    col *= 1.0 - shade;
    // 泥金：檐口一线
    float gold = smoothstep(0.985, 0.994, s) * (1.0 - under) * (1.0 - vFold);
    col = layPigment(col, C_GOLD, gold, PIG_GOLD, wp);
    // 夜里伞面像透着月光的油纸：提一点亮，在磁青底上远看仍是清楚的一块
    col = mix(col, mix(col, C_WHITE, 0.45), uNight * (1.0 - 0.5 * under) * (1.0 - vFold));
    line = 1.0;
  } else {
    // 竹木：伞杆、伞柄、撑骨、滑套
    col = wood;
    if (kind == 0) {
      // 竹柄上两道竹节；柄底一粒朱砂的坠子
      float h = vLocalPos.y;
      float node = max(smoothstep(0.005, 0.002, abs(h - 0.052)), smoothstep(0.005, 0.002, abs(h - 0.105)));
      col = mix(col, col * 0.6, node * step(h, 0.14));
      float bead = step(h, 0.012);
      col = mix(col, layPigment(INK, C_CINNABAR, 0.95, PIG_RED, wp), bead);
      float tip = smoothstep(${(UMB.hub + 0.03).toFixed(3)}, ${(UMB.hub + 0.04).toFixed(3)}, h);
      col = layPigment(col, C_GOLD, tip, PIG_GOLD, wp);
    }
    col *= mix(0.78, 1.0, smoothstep(0.25, 0.75, light));
    line = kind == 2 ? 0.0 : 1.0;
  }
  // 落白（uAvatarFx.x）时和身子一起一块块化进纸里，同 avatar/material.ts 的算法
  // （按伞自己的坐标取噪声：伞开着、收着、背着，化开的样子都跟着伞走）。原来是化到一半时把伞收掉
  float fade = uAvatarFx.x;
  if (fade > 0.001) {
    vec3 paperC = mix(C_WHITE, SILK, 0.55);
    float n = vnoise(vLocalPos.xy * 6.0 + vLocalPos.z * 3.0) * 0.7 + vnoise(vLocalPos.xy * 19.0 - vLocalPos.z * 5.0) * 0.3;
    float th = fade * 1.15 - 0.05;
    if (n < th) discard;
    float edge = smoothstep(th + 0.16, th, n);
    col = mix(col, paperC, max(edge, fade * 0.6));
    line *= 1.0 - max(edge, fade * 0.7);
  }
}
`

function buildGeometry(): THREE.BufferGeometry {
  const pos: number[] = []
  const nrm: number[] = []
  const aU: number[] = []
  const idx: number[] = []
  const vert = (x: number, y: number, z: number, nx: number, ny: number, nz: number, kind: number, a = 0, b = 0, c = 0) => {
    pos.push(x, y, z)
    nrm.push(nx, ny, nz)
    aU.push(kind, a, b, c)
    return pos.length / 3 - 1
  }
  /** 沿 Y 的旋转体（刚性部件用） */
  const lathe = (profile: [number, number][], seg: number, kind: number) => {
    const base = pos.length / 3
    const n = profile.length
    for (let j = 0; j < n; j++) {
      const [r, y] = profile[j]
      const p0 = profile[Math.max(j - 1, 0)]
      const p1 = profile[Math.min(j + 1, n - 1)]
      // 轮廓的法向（r,y 平面内）
      let nr = p1[1] - p0[1]
      let ny = -(p1[0] - p0[0])
      const l = Math.hypot(nr, ny) || 1
      nr /= l
      ny /= l
      if (nr < 0 && r > 1e-4) {
        nr = -nr
        ny = -ny
      }
      for (let i = 0; i < seg; i++) {
        const th = (i / seg) * TAU
        vert(Math.cos(th) * r, y, Math.sin(th) * r, Math.cos(th) * nr, ny, Math.sin(th) * nr, kind)
      }
    }
    for (let j = 0; j < n - 1; j++) {
      for (let i = 0; i < seg; i++) {
        const a = base + j * seg + i
        const b = base + j * seg + ((i + 1) % seg)
        const c = base + (j + 1) * seg + i
        const d = base + (j + 1) * seg + ((i + 1) % seg)
        idx.push(a, c, b, b, c, d)
      }
    }
  }

  // 伞杆与伞柄：柄底一粒坠子，柄略粗，往上是细杆，顶上一个小伞帽
  lathe(
    [
      [0, -0.012],
      [0.013, -0.006],
      [0.015, 0.004],
      [0.011, 0.012],
      [0.0145, 0.02],
      [0.014, 0.128],
      [0.0105, 0.145],
      [0.0105, UMB.hub],
      [0.031, UMB.hub + 0.004],
      [0.03, UMB.hub + 0.016],
      [0.013, UMB.hub + 0.03],
      [0.009, UMB.hub + 0.058],
      [0, UMB.hub + 0.064],
    ],
    8,
    0,
  )

  // 滑套（位置在着色器里随开合上下移动）
  {
    const base = pos.length / 3
    const prof: [number, number][] = [
      [0.012, -0.022],
      [0.021, -0.018],
      [0.021, 0.014],
      [0.012, 0.02],
    ]
    for (let j = 0; j < prof.length; j++) {
      for (let i = 0; i < 8; i++) {
        const th = (i / 8) * TAU
        vert(Math.cos(th) * prof[j][0], prof[j][1], Math.sin(th) * prof[j][0], Math.cos(th), 0, Math.sin(th), 3)
      }
    }
    for (let j = 0; j < prof.length - 1; j++) {
      for (let i = 0; i < 8; i++) {
        const a = base + j * 8 + i
        const b = base + j * 8 + ((i + 1) % 8)
        const c = base + (j + 1) * 8 + i
        const d = base + (j + 1) * 8 + ((i + 1) % 8)
        idx.push(a, c, b, b, c, d)
      }
    }
  }

  // 伞面：每两根伞骨之间 3 格，沿伞骨 10 格。位置由着色器算，这里只放参数。
  {
    const sub = 3
    const cols = UMB.ribs * sub
    const rows = 10
    const base = pos.length / 3
    for (let j = 0; j <= rows; j++) {
      // 檐口和伞顶取样密一点
      const s = j / rows
      for (let i = 0; i < cols; i++) {
        const phi = (i / cols) * TAU
        vert(0, 0, 0, 0, 1, 0, 1, phi, s)
      }
    }
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const a = base + j * cols + i
        const b = base + j * cols + ((i + 1) % cols)
        const c = base + (j + 1) * cols + i
        const d = base + (j + 1) * cols + ((i + 1) % cols)
        // 正面朝上（朝外）
        idx.push(a, b, c, b, d, c)
      }
    }
  }

  // 撑骨：每根伞骨一条细细的三棱
  for (let r = 0; r < UMB.ribs; r++) {
    const phi = (r / UMB.ribs) * TAU
    const base = pos.length / 3
    const w = 0.0045
    for (let t = 0; t <= 1; t++) {
      vert(-w, 0, 0, 0, -1, 0, 2, phi, t)
      vert(w, 0, 0, 0, -1, 0, 2, phi, t)
      vert(0, -w * 1.6, 0, 0, -1, 0, 2, phi, t)
    }
    for (let i = 0; i < 3; i++) {
      const a = base + i
      const b = base + ((i + 1) % 3)
      idx.push(a, a + 3, b, b, a + 3, b + 3)
    }
  }

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3))
  g.setAttribute('aU', new THREE.Float32BufferAttribute(aU, 4))
  g.setIndex(idx)
  return g
}

/** 撑开后比收着时大一圈（与 avatar.ts 的 OPEN_SCALE 相同） */
const OPEN_SCALE = 1.17

/** 握在左手里的伞（模型空间）：叠加层每帧给出 */
export interface UmbrellaHold {
  /** 0 = 照 avatar.ts 摆的（背着 / 滑翔），1 = 完全在左手里 */
  weight: number
  /** 张开程度 0..1.12 */
  open: number
  /** 掌心（握点） */
  grip: THREE.Vector3
  /** 手握在伞杆的哪儿（离柄底多远，米）：平常握柄（UMB.grip）；挡、接时握高些，伞面贴近身前 */
  at?: number
  /** 伞杆的指向：柄 → 伞顶（单位向量） */
  dir: THREE.Vector3
}

const _hp = new THREE.Vector3()
const _hq = new THREE.Quaternion()
const _hs = new THREE.Vector3()
const _bp = new THREE.Vector3()
const _bq = new THREE.Quaternion()
const _bs = new THREE.Vector3()
const _front = new THREE.Vector3(0, 0, -1)

export class Umbrella {
  readonly mesh: THREE.Mesh
  /** 招式要伞时登记（pose-combat.ts）；返回 null 或权重 0 = 不管 */
  hold: (() => UmbrellaHold | null) | null = null
  private uOpen = { value: 0 }
  private uBillow = { value: 0 }

  constructor() {
    const mat = makePaintMaterial({
      name: 'avatar-umbrella',
      id: ID_BASE + GROUP.UMBRELLA,
      side: THREE.DoubleSide,
      vertex: VERT,
      fragment: FRAG,
      uniforms: { uOpen: this.uOpen, uBillow: this.uBillow },
    })
    this.mesh = new THREE.Mesh(buildGeometry(), mat)
    this.mesh.frustumCulled = false
    this.mesh.matrixAutoUpdate = false
    this.mesh.name = 'avatar-umbrella'
    this.mesh.userData.umbrella = this
  }

  /** 张开程度：0 收拢，1 全开（可以略超过 1，做“绷”的一下） */
  set open(v: number) {
    this.uOpen.value = Math.max(0, Math.min(1.12, v))
  }
  get open(): number {
    return this.uOpen.value
  }

  /**
   * 兜风的程度 0..1。
   * avatar.ts 每帧摆伞时最后写的就是它（伞的矩阵、开合都已经写好、骨架是这一帧的最终姿势），
   * 所以握在手里的伞在这里接手：按 hold 的权重把伞挪过去。
   */
  set billow(v: number) {
    this.uBillow.value = Math.max(0, Math.min(1.5, v))
    this.applyHold()
  }

  private applyHold(): void {
    const h = this.hold?.()
    if (!h || !(h.weight > 0.001)) return
    const w = Math.min(1, h.weight)
    const open = Math.max(0, Math.min(1.12, Number.isFinite(h.open) ? h.open : 0))
    // 握在手里的那一份
    const scale = 1 + (OPEN_SCALE - 1) * smooth(0.1, 1, open)
    setBasis(_hq, h.dir, _front)
    const off = (h.at !== undefined && Number.isFinite(h.at) ? h.at : UMB.grip) * scale
    _hp.copy(h.grip).addScaledVector(h.dir, -off)
    _hs.set(scale, scale, scale)
    const m = this.mesh.matrix
    if (w < 0.999) {
      // 从背上（或滑翔的位置）过来：握点走一条从肩上翻过来的弧
      m.decompose(_bp, _bq, _bs)
      const k = w * w * (3 - 2 * w)
      _bp.lerp(_hp, k)
      _bp.y += Math.sin(Math.PI * k) * 0.22
      _bq.slerp(_hq, k)
      _bs.lerp(_hs, k)
      m.compose(_bp, _bq, _bs)
      this.uOpen.value = this.uOpen.value + (open - this.uOpen.value) * k
    } else {
      m.compose(_hp, _hq, _hs)
      this.uOpen.value = open
    }
    this.mesh.matrixWorldNeedsUpdate = true
  }
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
