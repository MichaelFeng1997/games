// 版的纸片模型，勾线分组号 241；点化以后的成景 'stone'、'pine'。
//
// 版是“本该是圆的东西被画扁了”：一块扁石、一棵扁松，像从雕版上拓下来的一张纸——
// 正面是一整块焦墨，里面刻出几道等粗的死线（外沿一道、几笔机械的皴、一个圆眼），背面是白纸透出一点反字，
// 纸边是一线白。远看是实心的墨剪影，近看是“刻”出来的、没有一点笔意的线：它的病就是等粗死线。
// 墨被划淡了，正面露出飞白；墨尽褪成炭稿：墨块退掉，只剩淡灰的轮廓和一点亮的眼——落笔处。
//
// 几何：一个轮廓（Shape）挤出 3.5 厘米厚，原点在底边中点，正面朝 -Z（rotation.y = yaw 就朝 yaw）。
// 顶点色 r = 部件（0 正面，1 背面，2 纸边），uv = 轮廓里的归一化坐标（取刻线图）。
// 刻线图是启动时用 canvas 画的一张小图（r = 刻线，g = 眼），只有浓淡，没有颜色。
//
// 点化：被“画圆”，成一块有皴的卧石（与山里的石头同一支笔）或一棵小松（同一种松）。两样都登记在 scenery 里。

import * as THREE from 'three'
import { mulberry32 } from '../../core/math'
import { OUTLINE_GROUP, type Game } from '../../core/types'
import { makePaintMaterial } from '../../render/materials'
import { buildPine, type PineSpec } from '../../props/pine'
import { rockGeometry, makeStoneMaterial, type RockShape } from '../../props/rocks'
import { makePineMaterial } from '../../props/treeMats'
import { registerSceneryKind } from '../scenery'

export type PaperVariant = 'stone' | 'pine'

/** 纸的厚（米） */
export const PAPER_T = 0.035

interface Outline {
  /** 轮廓点（本地 xy，米；逆时针） */
  pts: THREE.Vector2[]
  w: number
  h: number
  minX: number
}

/** 扁石：一块立着的石片，几刀劈出来的棱角（像碑，又不规整），底边平 */
function stoneOutline(seed: number): Outline {
  const rng = mulberry32(seed)
  // 逆时针：右下 → 右边 → 顶 → 左边 → 左下；每个点抖一点，不是正多边形
  const base: [number, number][] = [
    [0.52, 0],
    [0.58, 0.3],
    [0.47, 0.62],
    [0.55, 0.9],
    [0.4, 1.22],
    [0.18, 1.5],
    [-0.08, 1.6],
    [-0.3, 1.44],
    [-0.38, 1.2],
    [-0.52, 0.98],
    [-0.46, 0.64],
    [-0.58, 0.34],
    [-0.5, 0],
  ]
  const pts = base.map(([x, y]) => new THREE.Vector2(x + (y > 0 ? (rng() - 0.5) * 0.04 : 0), y > 0 ? y + (rng() - 0.5) * 0.04 : 0))
  return finish(pts)
}

/** 扁松：一根直干三层平平的松针团，左右对称，像一枚印出来的松 */
function pineOutline(): Outline {
  const pts: THREE.Vector2[] = []
  const add = (x: number, y: number) => pts.push(new THREE.Vector2(x, y))
  const right: [number, number][] = [
    [0.075, 0],
    [0.075, 0.42],
    // 第一层：下沿往外、尖、上沿收回
    [0.3, 0.46],
    [0.62, 0.58],
    [0.48, 0.72],
    [0.2, 0.8],
    // 第二层
    [0.4, 0.84],
    [0.48, 0.96],
    [0.34, 1.08],
    [0.14, 1.14],
    // 第三层
    [0.27, 1.19],
    [0.32, 1.32],
    [0.16, 1.5],
    [0, 1.74],
  ]
  for (const [x, y] of right) add(x, y)
  for (let i = right.length - 2; i >= 0; i--) add(-right[i][0], right[i][1])
  return finish(pts)
}

function finish(pts: THREE.Vector2[]): Outline {
  let minX = Infinity
  let maxX = -Infinity
  let maxY = 0
  for (const p of pts) {
    minX = Math.min(minX, p.x)
    maxX = Math.max(maxX, p.x)
    maxY = Math.max(maxY, p.y)
  }
  return { pts, w: maxX - minX, h: maxY, minX }
}

/** 轮廓 → 挤出的纸片 */
function paperGeometry(o: Outline): THREE.BufferGeometry {
  const shape = new THREE.Shape(o.pts)
  const geo = new THREE.ExtrudeGeometry(shape, { depth: PAPER_T, bevelEnabled: false, curveSegments: 4 })
  geo.translate(0, 0, -PAPER_T / 2)
  const P = geo.getAttribute('position')
  const N = geo.getAttribute('normal')
  const uv = new Float32Array(P.count * 2)
  const col = new Float32Array(P.count * 3)
  for (let i = 0; i < P.count; i++) {
    uv[i * 2] = (P.getX(i) - o.minX) / o.w
    uv[i * 2 + 1] = P.getY(i) / o.h
    const nz = N.getZ(i)
    const part = nz < -0.7 ? 0 : nz > 0.7 ? 1 : 2
    col[i * 3] = part / 10
    col[i * 3 + 1] = P.getY(i) / o.h
    col[i * 3 + 2] = 0
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
  geo.computeBoundingSphere()
  return geo
}

/** 刻线图：r = 刻掉的线（亮），g = 眼。等粗、机械：这就是版的病 */
function printTexture(variant: PaperVariant, o: Outline): THREE.Texture {
  const W = 256
  const H = Math.round((W * o.h) / o.w)
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const ctx = c.getContext('2d')!
  const X = (x: number) => ((x - o.minX) / o.w) * W
  const Y = (y: number) => H - (y / o.h) * H
  const k = W / o.w
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, W, H)
  const outline = () => {
    ctx.beginPath()
    o.pts.forEach((p, i) => (i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y))))
    ctx.closePath()
  }
  ctx.save()
  outline()
  ctx.clip()
  ctx.strokeStyle = 'rgb(255,0,0)'
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'miter'
  // 外沿往里一道等粗的线（刻刀沿边走一圈）
  const lw = 0.028 * k
  ctx.lineWidth = lw
  ctx.save()
  ctx.translate(W / 2, H / 2)
  ctx.scale(0.86, 0.9)
  ctx.translate(-W / 2, -H / 2)
  outline()
  ctx.restore()
  ctx.stroke()
  if (variant === 'stone') {
    // 几笔斜的“皴”：等距、等长、等粗——像拿尺子刻的
    for (let i = 0; i < 4; i++) {
      const y0 = 0.32 + i * 0.22
      ctx.beginPath()
      ctx.moveTo(X(-0.34), Y(y0))
      ctx.lineTo(X(0.12), Y(y0 + 0.16))
      ctx.stroke()
    }
    for (let i = 0; i < 2; i++) {
      const y0 = 0.5 + i * 0.3
      ctx.beginPath()
      ctx.moveTo(X(0.18), Y(y0))
      ctx.lineTo(X(0.36), Y(y0 - 0.12))
      ctx.stroke()
    }
    // 一道劈面的棱：折一下
    ctx.beginPath()
    ctx.moveTo(X(0.16), Y(1.46))
    ctx.lineTo(X(0.24), Y(1.08))
    ctx.lineTo(X(0.14), Y(0.82))
    ctx.stroke()
  } else {
    // 干：两道竖线
    for (const x of [-0.03, 0.03]) {
      ctx.beginPath()
      ctx.moveTo(X(x), Y(0.05))
      ctx.lineTo(X(x), Y(0.44))
      ctx.stroke()
    }
    // 松针：每一层一排等距的横线
    const tiers: [number, number, number][] = [
      [0.52, 0.74, 0.46],
      [0.88, 1.08, 0.34],
      [1.22, 1.42, 0.2],
    ]
    for (const [y0, y1, hw] of tiers) {
      for (let y = y0; y <= y1 + 1e-6; y += 0.055) {
        ctx.beginPath()
        ctx.moveTo(X(-hw), Y(y))
        ctx.lineTo(X(hw), Y(y))
        ctx.stroke()
      }
    }
  }
  ctx.restore()
  // 眼：一个刻出来的圆（g 通道另记一份，褪成炭稿时它亮）
  const eye = variant === 'stone' ? new THREE.Vector2(-0.02, 1.3) : new THREE.Vector2(0, 1.6)
  ctx.beginPath()
  ctx.arc(X(eye.x), Y(eye.y), 0.055 * k, 0, Math.PI * 2)
  ctx.lineWidth = lw
  ctx.strokeStyle = 'rgb(255,255,0)'
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(X(eye.x), Y(eye.y), 0.02 * k, 0, Math.PI * 2)
  ctx.fillStyle = 'rgb(255,255,0)'
  ctx.fill()
  const tex = new THREE.CanvasTexture(c)
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 4
  return tex
}

const PAPER_VERT = /* glsl */ `
uniform float uBend;
uniform float uH;
void vertLocal(inout vec3 p, inout vec3 n) {
  // 纸上沿往前后弯一点（起手时往后仰、扑出去时往前扣；平时随风轻轻抖）
  float k = clamp(p.y / uH, 0.0, 1.0);
  p.z += uBend * k * k * uH;
}
`

const PAPER_FRAG = /* glsl */ `
uniform sampler2D uPrint;
uniform float uBreak;
uniform float uWear;
uniform float uEye;
uniform float uFade;
int partId() { return int(vColor.r * 10.0 + 0.5); }
void paint(inout vec3 col, inout float line, vec3 N) {
  int part = partId();
  vec2 uv = vUv;
  if (part == 1) uv.x = 1.0 - uv.x;
  vec2 pr = texture(uPrint, uv).rg;
  float carve = pr.r;
  float eye = pr.g;
  // 点化 / 淡去：纸一点点化开
  if (uFade > 0.0) {
    float h = tnoise(vLocalPos.xy * 9.0 + 3.1) * 0.6 + tnoise(vLocalPos.xy * 2.3) * 0.4;
    if (h < uFade * 1.15 - 0.05) discard;
  }
  float lit = softLight(N);
  // 正面：一整块焦墨，刻线是一道道等粗的淡灰
  vec3 block = inkWash(0.06 + 0.07 * lit);
  // 墨被划淡了：块上露出飞白（顺着纸横着擦过的几道）
  float fb = smoothstep(0.62, 0.7, tnoise(vec2(vLocalPos.x * 2.2, vLocalPos.y * 26.0) + 4.7) + uWear * 0.5 - 0.3);
  block = mix(block, mix(SILK_LIGHT, inkWash(0.7), 0.4), fb * smoothstep(0.0, 0.3, uWear));
  vec3 carved = mix(INK, SILK_LIGHT, 0.74);
  vec3 face = mix(block, carved, carve);
  // 背面：白纸，透出一点反字
  vec3 back = mix(SILK_LIGHT, inkWash(0.55), (1.0 - carve) * 0.16 * (1.0 - uBreak));
  // 纸边：一线白
  vec3 edge = mix(C_WHITE, SILK_LIGHT, 0.4);
  col = part == 0 ? face : (part == 1 ? back : edge);
  // 褪成炭稿：墨块退成纸，刻线变成淡灰的炭；眼亮一点
  if (uBreak > 0.0) {
    vec3 sketch = mix(SILK_LIGHT, mix(INK, SILK, 0.5), carve * (0.5 + 0.5 * tnoise(vLocalPos.xy * 22.0)));
    col = mix(col, part == 2 ? edge : sketch, uBreak);
    line = mix(1.0, 0.55, uBreak);
  }
  float e = eye * uEye;
  col = mix(col, mix(C_WHITE, C_SILVER, 0.3), e);
  lbGlow = e * 0.8;
  // 等粗死线：不让轮廓随法线勾出折线，只勾外轮廓
  lbLineN = part == 2 ? N : vec3(0.0, 0.0, part == 0 ? -1.0 : 1.0);
}
`

export interface PaperBody {
  /** 整个纸片（原点在底边中点；转 yaw、翻倒都在这个节点上做） */
  readonly root: THREE.Group
  readonly mesh: THREE.Mesh
  readonly height: number
  readonly width: number
  /** 纸上沿的弯（米，正 = 往后仰） */
  bend: number
  /** 0 墨满 … 1 褪成炭稿 */
  brk: number
  /** 0..1 墨被划掉多少（飞白） */
  wear: number
  /** 0..1 眼亮 */
  eye: number
  /** 0..1 化开（点化、淡去） */
  fade: number
  /** 把上面几样写进材质 */
  sync(): void
  dispose(): void
}

const outlines = new Map<string, Outline>()
const textures = new Map<string, THREE.Texture>()
const geometries = new Map<string, THREE.BufferGeometry>()

function outlineOf(variant: PaperVariant): Outline {
  let o = outlines.get(variant)
  if (!o) {
    o = variant === 'pine' ? pineOutline() : stoneOutline(4111)
    outlines.set(variant, o)
  }
  return o
}

/** 造一张版（每只自己一份材质：炭稿、飞白、眼都是各自的） */
export function makePaper(variant: PaperVariant): PaperBody {
  const o = outlineOf(variant)
  let geo = geometries.get(variant)
  if (!geo) {
    geo = paperGeometry(o)
    geometries.set(variant, geo)
  }
  let tex = textures.get(variant)
  if (!tex) {
    tex = printTexture(variant, o)
    textures.set(variant, tex)
  }
  const uni = {
    uPrint: { value: tex },
    uBend: { value: 0 },
    uH: { value: o.h },
    uBreak: { value: 0 },
    uWear: { value: 0 },
    uEye: { value: 0 },
    uFade: { value: 0 },
  }
  const mat = makePaintMaterial({
    name: `ban-${variant}`,
    id: OUTLINE_GROUP.ban,
    vertexColors: true,
    side: THREE.FrontSide,
    vertex: PAPER_VERT,
    fragment: PAPER_FRAG,
    uniforms: uni,
  })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.name = `ban-paper-${variant}`
  const root = new THREE.Group()
  root.add(mesh)
  const body: PaperBody = {
    root,
    mesh,
    height: o.h,
    width: o.w,
    bend: 0,
    brk: 0,
    wear: 0,
    eye: 0,
    fade: 0,
    sync() {
      uni.uBend.value = body.bend / o.h
      uni.uBreak.value = body.brk
      uni.uWear.value = body.wear
      uni.uEye.value = body.eye
      uni.uFade.value = body.fade
    },
    dispose() {
      mat.dispose()
    },
  }
  return body
}

// ───────────────────────────── 成景：石、松 ─────────────────────────────

/** 卧石：矮而宽（成景以后没有碰撞体：运行时加不进 BVH，所以不做高） */
const STONE_SHAPE: RockShape = { cuts: 6, cutDepth: [0.5, 0.8], squash: 0.62, flatBottom: -0.3, bump: 0.2, detail: 3 }
/** 成景石的大小（米，半径） */
export const STONE_SCALE = 0.72

let stoneMat: THREE.ShaderMaterial | null = null
let pineMat: THREE.ShaderMaterial | null = null
const stoneGeos = new Map<number, THREE.BufferGeometry>()
const pineGeos = new Map<number, THREE.BufferGeometry>()

/** 一棵小松：成景的松比山里的矮（版本来只有一人多高），干细、三层 */
export const PINE_SPEC: PineSpec = {
  height: 3.6,
  trunkR: 0.1,
  lean: 0.12,
  leanDir: 0.6,
  kink: 0.7,
  branchFrom: 0.38,
  branches: 4,
  branchLen: 0.3,
  padR: 0.95,
  padTh: 0.4,
  detail: 'hi',
  crown: 1,
}

function stoneGeo(seed: number): THREE.BufferGeometry {
  const k = seed % 4
  let geo = stoneGeos.get(k)
  if (!geo) {
    geo = rockGeometry(613 + k * 29, STONE_SHAPE).build()
    stoneGeos.set(k, geo)
  }
  return geo
}

function pineGeo(seed: number): THREE.BufferGeometry {
  const k = seed % 3
  let geo = pineGeos.get(k)
  if (!geo) {
    geo = buildPine({ ...PINE_SPEC, leanDir: PINE_SPEC.leanDir + k * 2.1 }, 7301 + k * 13).build()
    pineGeos.set(k, geo)
  }
  return geo
}

/** 成景的石（scenery 'stone'）：与山里的散石同一支笔 */
export function buildStoneScenery(_g: Game, pos: THREE.Vector3, yaw: number, seed: number): THREE.Object3D {
  stoneMat ??= makeStoneMaterial()
  // 每处一份几何（removeScenery 会 dispose 它）
  const mesh = new THREE.Mesh(stoneGeo(seed).clone(), stoneMat)
  mesh.name = 'scenery-stone'
  mesh.position.copy(pos)
  mesh.rotation.y = yaw
  mesh.scale.setScalar(STONE_SCALE)
  mesh.updateMatrixWorld()
  return mesh
}

/** 成景的松（scenery 'pine'）：同山里的松 */
export function buildPineScenery(_g: Game, pos: THREE.Vector3, yaw: number, seed: number): THREE.Object3D {
  pineMat ??= makePineMaterial()
  const mesh = new THREE.Mesh(pineGeo(seed).clone(), pineMat)
  mesh.name = 'scenery-pine'
  mesh.position.copy(pos)
  mesh.position.y -= 0.05
  mesh.rotation.y = yaw
  mesh.updateMatrixWorld()
  return mesh
}

let registered = false
/** 登记 'stone'、'pine' 两种成景的画法（幂等） */
export function registerPaperScenery(): void {
  if (registered) return
  registered = true
  registerSceneryKind('stone', buildStoneScenery)
  registerSceneryKind('pine', buildPineScenery)
}
registerPaperScenery()
