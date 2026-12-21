// 五处颜料矿点：游戏里最要紧的五样东西。
//
// 每处是一小块露出地面的矿：孔雀石（一串带同心纹的绿瘤）、赭石（红褐的土层）、蓝铜矿（一片深蓝的晶簇）、
// 辰砂（白石里嵌着朱红的晶粒）、金（白石英里一道金脉和碎金点）；旁边一块研石、一枚研杵，旅人跪在研石前研色。
// 矿总是本色（不吃铺色进度）：黑白世界里它就是那一点颜色，远远就能看见。
// 矿上一缕细细的、带颜色的“粉尘”往上飘（几条透明笔触），像颜料的细末被风带起来，不是光柱。
// 颜料被取走以后，粉尘慢慢散尽，矿也不再闪，研石上留下一抹研过的颜色。

import * as THREE from 'three'
import { mulberry32 } from '../core/math'
import { PIGMENT_ORDER, PIGMENTS, type Game, type PigmentId } from '../core/types'
import { makePaintMaterial, makeStrokeMaterial } from '../render/materials'
import { Builder, lathe } from './geom'
import { rockGeometry, STONE_GLSL, type RockShape } from './rocks'
import { PROPS_FRAG } from './shade'

/** 每处矿点的摆法：矿在“背后”（贴着岩壁、土坎），研石在中间，跪的地方在前面 */
export interface SiteSpot {
  id: PigmentId
  /** 矿的中心（地面上） */
  ore: THREE.Vector3
  /** 研石中心（石面上） */
  stone: THREE.Vector3
  /** 跪下研色的位置（地面）与朝向（yaw，面朝研石和矿） */
  kneel: THREE.Vector3
  kneelYaw: number
}

/** init 之后可用：五处矿点的位置（流程、界面、声音可以读） */
export const SITE_SPOTS: Partial<Record<PigmentId, SiteSpot>> = {}

/** 矿在研石的哪一边（yaw，forward(yaw) 指向矿）。按地势定：靠着岩壁、土坎，背对开阔处 */
const BACK_YAW: Record<PigmentId, number> = {
  green: Math.PI / 2, // 苔岸：石窝的西壁，面朝湖
  ochre: -Math.PI / 2 + 0.3, // 赭坡：东边的土坎，面朝湖
  blue: Math.PI / 4, // 青崖：西北的崖壁
  red: 0.15, // 丹岩：北边的崖壁
  gold: 0, // 峰顶：矿在北，研石在南沿（面朝整个山谷的那一边）
}

/** 粉尘升多高（米） */
const WISP_H: Record<PigmentId, number> = { green: 22, ochre: 40, blue: 60, red: 44, gold: 34 }

const dirOf = (yaw: number) => new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw))
const UP = new THREE.Vector3(0, 1, 0)

// 部件号
const P_MALACHITE = 1
const P_OCHRE = 2
const P_AZURITE = 3
const P_CINNABAR = 4
const P_QUARTZ = 5 // 白石英（金脉在着色器里画）
const P_SLAB = 6 // 研石
const P_MULLER = 7 // 研杵
const P_XTAL = 9 // 白石英上的小白晶
const P_MATRIX = 10 // 矿的母岩：墨色重的深色石头，把矿物的颜色托出来

/** 往 Builder 里加一块几何体，顶点色 b 写成矿点序号（着色器按它取“取走了没有”） */
function addGeo(b: Builder, geo: THREE.BufferGeometry, m: THREE.Matrix4, part: number, site: number, g = 0): void {
  b.add(geo, m, [part / 10, g, site / 10 + 0.05])
  geo.dispose()
}

/** 宿主石头：放进矿点的 Builder 里（用石头的画法），返回它的世界空间顶点，供在石面上“长”矿 */
function hostRock(
  b: Builder,
  col: Builder,
  seed: number,
  shape: RockShape,
  m: THREE.Matrix4,
  part: number,
  site: number,
): { p: THREE.Vector3; n: THREE.Vector3 }[] {
  const r = rockGeometry(seed, shape, part)
  for (let i = 0; i < r.count; i++) r.col[i * 3 + 2] = site / 10 + 0.05
  const before = b.count
  b.append(r, m)
  col.append(rockGeometry(seed, { ...shape, detail: 2 }, part), m)
  const out: { p: THREE.Vector3; n: THREE.Vector3 }[] = []
  for (let i = before; i < b.count; i++) {
    out.push({
      p: new THREE.Vector3(b.pos[i * 3], b.pos[i * 3 + 1], b.pos[i * 3 + 2]),
      n: new THREE.Vector3(b.nor[i * 3], b.nor[i * 3 + 1], b.nor[i * 3 + 2]),
    })
  }
  return out
}

/** 在石面上挑几个朝向合适（朝前 front、朝上）的点 */
function pickSurface(
  verts: { p: THREE.Vector3; n: THREE.Vector3 }[],
  front: THREE.Vector3,
  count: number,
  rng: () => number,
  minUp = -0.2,
  minFront = 0.1,
  minY = -Infinity,
): { p: THREE.Vector3; n: THREE.Vector3 }[] {
  const ok = verts.filter((v) => v.n.y > minUp && v.n.dot(front) > minFront && v.p.y > minY)
  const out: { p: THREE.Vector3; n: THREE.Vector3 }[] = []
  for (let k = 0; k < count && ok.length; k++) {
    const i = Math.floor(rng() * ok.length)
    // 挑过的点附近不再挑（散开一些）
    const c = ok[i]
    out.push(c)
    for (let j = ok.length - 1; j >= 0; j--) if (ok[j].p.distanceToSquared(c.p) < 0.05) ok.splice(j, 1)
  }
  return out
}

/** 朝向 n 的旋转（把 +Y 转到 n） */
function alignY(n: THREE.Vector3, spin: number): THREE.Quaternion {
  return new THREE.Quaternion().setFromUnitVectors(UP, n.clone().normalize()).multiply(new THREE.Quaternion().setFromAxisAngle(UP, spin))
}

/** 在石面一点 s 上，按它的法线取一对切向（簇里的东西沿石面散开） */
function tangents(n: THREE.Vector3): [THREE.Vector3, THREE.Vector3] {
  const t1 = new THREE.Vector3().crossVectors(n, UP)
  if (t1.lengthSq() < 0.01) t1.set(1, 0, 0)
  t1.normalize()
  return [t1, new THREE.Vector3().crossVectors(n, t1).normalize()]
}

/**
 * 一簇矿瘤：在石面点 s 附近挤着 k 颗半埋的圆瘤（只露出顶上一截），大小不一，彼此压着，
 * 像矿石从深色的母岩里“长”出来。geo(r) 给每颗瘤的几何体（单位大小）。
 */
function nodules(
  b: Builder,
  s: { p: THREE.Vector3; n: THREE.Vector3 },
  k: number,
  spread: number,
  rMin: number,
  rMax: number,
  flat: number,
  geo: () => THREE.BufferGeometry,
  part: number,
  si: number,
  rng: () => number,
): void {
  const [t1, t2] = tangents(s.n)
  for (let j = 0; j < k; j++) {
    // 簇心大，四周小（一圈圈往外长）
    const d = j === 0 ? 0 : Math.sqrt((j + rng() * 0.6) / k) * spread
    const r = (rMin + (rMax - rMin) * rng() * rng()) * (j === 0 ? 1.35 : 1.15 - 0.5 * (d / spread))
    const a = j * 2.39996 + rng() * 0.8
    const n = s.n.clone().addScaledVector(t1, (rng() - 0.5) * 0.5).addScaledVector(t2, (rng() - 0.5) * 0.5).normalize()
    // 埋进去一半多：只露顶上一截
    const p = s.p.clone().addScaledVector(t1, Math.cos(a) * d).addScaledVector(t2, Math.sin(a) * d).addScaledVector(n, -r * 0.45)
    addGeo(b, geo(), new THREE.Matrix4().compose(p, alignY(n, rng() * 6), new THREE.Vector3(r, r * flat, r * (0.85 + rng() * 0.3))), part, si, rng())
  }
}

function buildOre(id: PigmentId, si: number, b: Builder, col: Builder, ore: THREE.Vector3, back: number, ground: (x: number, z: number) => number): void {
  const rng = mulberry32(777 + si * 131)
  const front = dirOf(back).negate()
  const m4 = (p: THREE.Vector3, q: THREE.Quaternion, s: THREE.Vector3) => new THREE.Matrix4().compose(p, q, s)
  const ball = () => new THREE.SphereGeometry(1, 14, 10)
  const gem = () => new THREE.IcosahedronGeometry(1, 1)
  switch (id) {
    case 'green': {
      // 一块卧着的深色母岩，前脸和顶上结着一层层葡萄状的孔雀石皮壳（半埋的绿瘤挤成一片），脚下滚落几块碎矿
      const host = hostRock(b, col, 501, { cuts: 6, cutDepth: [0.5, 0.8], squash: 0.7, flatBottom: -0.35, bump: 0.2, detail: 3 },
        m4(ore, new THREE.Quaternion().setFromAxisAngle(UP, back), new THREE.Vector3(1.5, 1.2, 1.2)), P_MATRIX, si)
      for (const s of pickSurface(host, front, 7, rng, -0.1, 0.1, ore.y + 0.1)) {
        nodules(b, s, 9 + Math.floor(rng() * 7), 0.22 + rng() * 0.12, 0.05, 0.2, 0.62, ball, P_MALACHITE, si, rng)
      }
      for (let k = 0; k < 4; k++) {
        const a = back + Math.PI + (rng() - 0.5) * 2.2
        const p = ore.clone().addScaledVector(dirOf(a), 1.5 + rng() * 0.6)
        p.y = ground(p.x, p.z)
        const r = rockGeometry(530 + k, { cuts: 5, cutDepth: [0.5, 0.8], squash: 0.6, flatBottom: -0.3, bump: 0.3, detail: 1 }, P_MALACHITE)
        for (let i = 0; i < r.count; i++) r.col[i * 3 + 2] = si / 10 + 0.05
        const sc = 0.12 + rng() * 0.1
        b.append(r, m4(p, new THREE.Quaternion().setFromAxisAngle(UP, rng() * 6), new THREE.Vector3(sc, sc, sc)))
      }
      break
    }
    case 'ochre': {
      // 土坎里掰下来的一大块赭土：两三块圆墩墩、松软的土疙瘩挤在一起，身上有裂、有土粒，色是一团团的（不是一条条的岩层）
      const lumps: [number, number, number, number][] = [
        [0, 0, 1.5, 0.9],
        [0.9, -0.5, 1.0, 0.7],
        [-1.0, -0.3, 1.1, 0.6],
      ]
      const side = new THREE.Vector3(Math.cos(back), 0, -Math.sin(back))
      for (let k = 0; k < lumps.length; k++) {
        const [sx, fz, sc, sy] = lumps[k]
        const p = ore.clone().addScaledVector(side, sx).addScaledVector(front, fz)
        p.y = ground(p.x, p.z)
        const shape: RockShape = { cuts: 5, cutDepth: [0.6, 0.85], squash: 0.75, flatBottom: -0.3, bump: 0.32, detail: 3 }
        p.y -= sc * sy * 0.25
        hostRock(b, col, 611 + k, shape, m4(p, new THREE.Quaternion().setFromAxisAngle(UP, back + (rng() - 0.5) * 0.8), new THREE.Vector3(sc, sc * sy * 1.5, sc * 0.9)), P_OCHRE, si)
      }
      for (let k = 0; k < 9; k++) {
        const a = back + Math.PI + (rng() - 0.5) * 2.4
        const p = ore.clone().addScaledVector(dirOf(a), 1.3 + rng() * 1.0)
        const s = 0.08 + rng() * rng() * 0.2
        p.y = ground(p.x, p.z)
        const r = rockGeometry(620 + k, { cuts: 4, cutDepth: [0.5, 0.8], squash: 0.6, flatBottom: -0.3, bump: 0.35, detail: 1 }, P_OCHRE)
        for (let i = 0; i < r.count; i++) r.col[i * 3 + 2] = si / 10 + 0.05
        b.append(r, m4(p, new THREE.Quaternion().setFromAxisAngle(UP, rng() * 6), new THREE.Vector3(s, s, s)))
      }
      break
    }
    case 'blue': {
      // 一块立着的深色母岩，朝外的一面嵌着几窝蓝铜矿的结核：一颗颗圆的、表面细细起晶的深蓝疙瘩，个别窝里冒出几粒小晶
      const host = hostRock(b, col, 701, { cuts: 7, cutDepth: [0.45, 0.75], squash: 1.1, flatBottom: -0.4, bump: 0.18, detail: 3 },
        m4(ore, new THREE.Quaternion().setFromAxisAngle(UP, back), new THREE.Vector3(1.4, 1.3, 1.2)), P_MATRIX, si)
      for (const s of pickSurface(host, front, 6, rng, -0.3, 0.2, ore.y + 0.15)) {
        nodules(b, s, 4 + Math.floor(rng() * 5), 0.18 + rng() * 0.1, 0.06, 0.22, 0.8, gem, P_AZURITE, si, rng)
        if (rng() < 0.5) {
          const [t1, t2] = tangents(s.n)
          for (let j = 0; j < 4; j++) {
            const len = 0.05 + rng() * 0.07
            const n = s.n.clone().addScaledVector(t1, (rng() - 0.5) * 1.2).addScaledVector(t2, (rng() - 0.5) * 1.2).normalize()
            const p = s.p.clone().addScaledVector(t1, (rng() - 0.5) * 0.3).addScaledVector(t2, (rng() - 0.5) * 0.3).addScaledVector(n, len * 0.3)
            addGeo(b, new THREE.OctahedronGeometry(1, 0), m4(p, alignY(n, rng() * 6), new THREE.Vector3(len * 0.45, len, len * 0.35)), P_AZURITE, si, 1)
          }
        }
      }
      break
    }
    case 'red': {
      // 一块黑沉沉的母岩，一道斜的白色石缝（矿脉）里挤着一粒粒朱红的菱面小晶，缝外零星几粒；脉边的石面染了一层朱砂粉
      const host = hostRock(b, col, 801, { cuts: 8, cutDepth: [0.42, 0.7], squash: 0.8, flatBottom: -0.4, bump: 0.15, detail: 3 },
        m4(ore, new THREE.Quaternion().setFromAxisAngle(UP, back), new THREE.Vector3(1.3, 1.1, 1.1)), P_MATRIX, si)
      const vn = new THREE.Vector3(0.5, 0.75, 0.3).normalize()
      const veinPts = host.filter((v) => v.n.dot(front) > -0.1 && v.n.y > -0.3 && v.p.y > ore.y + 0.05 && Math.abs(v.p.clone().sub(ore).dot(vn) - 0.35) < 0.14)
      for (let k = 0; k < 90 && veinPts.length; k++) {
        const s = veinPts[Math.floor(rng() * veinPts.length)]
        const big = rng() < 0.15
        const sz = big ? 0.07 + rng() * 0.05 : 0.025 + rng() * rng() * 0.05
        const p = s.p.clone().addScaledVector(s.n, sz * 0.1).add(new THREE.Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).multiplyScalar(0.05))
        // 菱面体：压扁、斜着的八面体（像朱砂那种厚板状的菱形晶）
        const q = alignY(s.n.clone().add(new THREE.Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5)).normalize(), rng() * 6)
        addGeo(b, new THREE.OctahedronGeometry(1, 0), m4(p, q, new THREE.Vector3(sz, sz * (0.6 + rng() * 0.4), sz * (0.7 + rng() * 0.3))), P_CINNABAR, si, rng())
      }
      for (const s of pickSurface(host, front, 10, rng, -0.3, 0.05, ore.y + 0.05)) {
        const sz = 0.02 + rng() * 0.03
        addGeo(b, new THREE.OctahedronGeometry(1, 0), m4(s.p.clone().addScaledVector(s.n, sz * 0.1), alignY(s.n, rng() * 6), new THREE.Vector3(sz, sz * 0.7, sz)), P_CINNABAR, si, rng())
      }
      break
    }
    case 'gold': {
      // 一块深色的母岩，前脸和顶上包着几团乳白的石英（石英里星星点点的金箔、一两道细金丝），一侧一小簇白晶
      const host = hostRock(b, col, 901, { cuts: 8, cutDepth: [0.4, 0.7], squash: 0.9, flatBottom: -0.4, bump: 0.12, detail: 4 },
        m4(ore, new THREE.Quaternion().setFromAxisAngle(UP, back + 0.4), new THREE.Vector3(1.4, 1.2, 1.2)), P_MATRIX, si)
      const sideV = new THREE.Vector3(Math.cos(back), 0, -Math.sin(back))
      const qs = pickSurface(host, front, 7, rng, -0.1, 0.15, ore.y + 0.15)
      for (let k = 0; k < qs.length; k++) {
        const s = qs[k]
        const sc = k === 0 ? 0.34 : 0.14 + rng() * 0.12
        const r = rockGeometry(910 + k, { cuts: 6, cutDepth: [0.45, 0.75], squash: 0.75, flatBottom: -1, bump: 0.22, detail: 2 }, P_QUARTZ)
        for (let i = 0; i < r.count; i++) r.col[i * 3 + 2] = si / 10 + 0.05
        b.append(r, m4(s.p.clone().addScaledVector(s.n, -sc * 0.42), alignY(s.n, rng() * 6), new THREE.Vector3(sc, sc * 0.6, sc * 0.9)))
      }
      for (const s of pickSurface(host, sideV.clone().add(front).normalize(), 1, rng, 0.0, 0.4, ore.y + 0.2)) {
        for (let j = 0; j < 6; j++) {
          const len = 0.08 + rng() * 0.16
          const tilt = s.n.clone().add(new THREE.Vector3(rng() - 0.5, rng() * 0.4, rng() - 0.5).multiplyScalar(0.9)).normalize()
          const p = s.p.clone().add(new THREE.Vector3(rng() - 0.5, 0, rng() - 0.5).multiplyScalar(0.18)).addScaledVector(tilt, len * 0.25)
          addGeo(b, new THREE.OctahedronGeometry(1, 0), m4(p, alignY(tilt, rng() * 6), new THREE.Vector3(len * 0.28, len, len * 0.28)), P_XTAL, si, 0.5 + rng() * 0.5)
        }
      }
      break
    }
  }
}

/** 研石与研杵 */
function buildGrinder(b: Builder, col: Builder, si: number, stone: THREE.Vector3, yaw: number, ground: number): void {
  // 一块扁平的石板，略高出地面，面是平的（研色的地方）
  const slab = rockGeometry(1300 + si, { cuts: 9, cutDepth: [0.3, 0.55], squash: 0.32, flatBottom: -0.2, bump: 0.08, detail: 3 }, P_SLAB)
  for (let i = 0; i < slab.count; i++) slab.col[i * 3 + 2] = si / 10 + 0.05
  const m = new THREE.Matrix4().compose(new THREE.Vector3(stone.x, ground, stone.z), new THREE.Quaternion().setFromAxisAngle(UP, yaw + 0.15), new THREE.Vector3(0.62, 0.7, 0.46))
  b.append(slab, m)
  col.append(rockGeometry(1300 + si, { cuts: 9, cutDepth: [0.3, 0.55], squash: 0.32, flatBottom: -0.2, bump: 0.08, detail: 1 }, P_SLAB), m)
  // 石面的高度：取石板顶点里最高的那一圈
  let top = -Infinity
  const v = new THREE.Vector3()
  for (let i = 0; i < slab.count; i++) {
    v.set(slab.pos[i * 3], slab.pos[i * 3 + 1], slab.pos[i * 3 + 2]).applyMatrix4(m)
    top = Math.max(top, v.y)
  }
  stone.y = top
  // 研杵：一个圆墩墩的石轴，斜放在石板一角
  const side = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw))
  const mp = stone.clone().addScaledVector(side, 0.28).add(new THREE.Vector3(0, -0.02, 0))
  const q = new THREE.Quaternion().setFromAxisAngle(side, 0.0).multiply(new THREE.Quaternion().setFromAxisAngle(UP, yaw))
  lathe(
    b,
    [
      [0.0, 0.0],
      [0.07, 0.0],
      [0.078, 0.015],
      [0.07, 0.04],
      [0.045, 0.075],
      [0.03, 0.11],
      [0.028, 0.15],
      [0.0, 0.16],
    ],
    12,
    new THREE.Matrix4().compose(mp, q, new THREE.Vector3(1, 1, 1)),
    P_MULLER,
    [0, si / 10 + 0.05],
  )
}

const ORE_FRAG = /* glsl */ `
${PROPS_FRAG}
${STONE_GLSL}
uniform float uTaken[5];
uniform float uKneelSmear[5];
uniform vec3 uOreC[5];
uniform vec3 uStoneC[5];

/** 闪：矿面上几粒细光，慢慢一明一灭（取走以后不再闪） */
float glint(vec3 wp, vec3 N, float rate) {
  vec3 c = floor(wp * 14.0);
  float h = hash13(c);
  float ph = fract(h * 7.3 + uTime * rate * (0.5 + h));
  float tw = smoothstep(0.0, 0.15, ph) * (1.0 - smoothstep(0.15, 0.5, ph));
  float face = pow(max(dot(N, normalize(uCamPos - wp)), 0.0), 2.0);
  return tw * step(0.72, h) * face;
}

void paint(inout vec3 col, inout float line, vec3 N) {
  int part = partId();
  int si = int(vColor.b * 10.0);
  float taken = uTaken[si];
  float live = 1.0 - taken;
  vec3 wp = vWorldPos;
  float lit = paintLit(N);
  float t = washRamp(lit);
  float breathe = 0.5 + 0.5 * sin(uTime * 1.1 + float(si) * 1.7);
  float g = 0.0;
  if (part == ${P_MATRIX}) {
    // 母岩：墨重的深色石头，皴笔密，只在受光的棱上透一点绢色。矿物的颜色就靠它托出来。
    // 夜里（墨 → 金）整块石头会变成一团暗金，所以夜里把它提到中灰：只留皴笔出金线
    float dist = distance(wp, uCamPos);
    float wob = surfNoise(wp * 2.5, 1.2) - 0.5;
    float v = mix(0.2, 0.56, smoothstep(0.25, 0.85, lit + wob * 0.25));
    v = mix(v, max(v, 0.66), uNight);
    col = inkWash(v);
    float side = smoothstep(0.2, 0.75, 1.0 - abs(N.y));
    vec4 cs = cunInk(wp * 2.6, N, dist * 2.6, vec3(0.6 * side, 0.85 * side, 0.15 * smoothstep(0.5, 0.9, N.y)));
    col = mix(col, INK, max(cs.r, cs.g) * mix(0.75, 0.45, uNight));
    // 一点点赭，石头不至于是死黑
    col = layPigment(col, mix(col, C_OCHRE_DEEP, 0.35), 0.4, PIG_OCHRE, wp);
    if (si == ${PIGMENT_ORDER.indexOf('red')}) {
      // 辰砂：一道斜的白石缝（矿脉），缝边染一层朱砂粉
      vec3 lp = wp - uOreC[si];
      float d = dot(lp, normalize(vec3(0.5, 0.75, 0.3))) - 0.35 + (surfNoise(lp * 5.0, 0.6) - 0.5) * 0.12;
      float vein = 1.0 - smoothstep(0.035, 0.07, abs(d));
      float dust = (1.0 - smoothstep(0.05, 0.3, abs(d))) * smoothstep(0.35, 0.7, surfNoise(lp * 9.0, 0.5) + 0.15);
      col = mix(col, mix(SILK_LIGHT, C_WHITE, 0.4) * mix(0.8, 1.0, t), vein * 0.9);
      col = mix(col, mix(C_CINNABAR * 0.7, C_CINNABAR, t), dust * 0.75 * (1.0 - vein));
    }
    return;
  }
  if (part == ${P_SLAB}) {
    // 研石：只有墨和一点点暖灰，不吃铺色
    float lw;
    vec3 base = inkWash(mix(0.42, 0.8, t));
    vec4 cs = cunInk(wp * 3.0, N, distance(wp, uCamPos) * 3.0, vec3(0.3, 0.5, 0.0) * smoothstep(0.2, 0.8, 1.0 - abs(N.y)));
    col = mix(base, INK, max(cs.r, cs.g) * 0.7);
    // 研过的地方：石面中间一抹颜料
    vec3 pc = pigColor(si);
    float face = smoothstep(0.85, 0.97, N.y) * smoothstep(0.32, 0.12, length(wp.xz - uStoneC[si].xz));
    float smear = face * uKneelSmear[si] * smoothstep(0.35, 0.65, surfNoise(wp * 6.0, 0.4) + 0.2);
    col = mix(col, pc, smear * 0.85);
    return;
  }
  if (part == ${P_MULLER}) {
    col = inkWash(mix(0.35, 0.7, t));
    col = mix(col, pigColor(si) * 0.8, 0.5 * uKneelSmear[si] * smoothstep(0.06, 0.0, wp.y - uStoneC[si].y));
    return;
  }
  // 矿瘤贴着母岩的那一圈：墨压一下（瘤是从石头里长出来的，不是粘上去的）
  float root = 1.0 - smoothstep(0.42, 0.62, vUv.y);
  if (part == ${P_MALACHITE}) {
    // 孔雀石：深绿的皮壳，一层层浓淡相间的纹顺着整片皮壳流（纹是在世界空间里的，跨过几颗瘤是连着的，像剖开的孔雀石），
    // 瘤顶受光处淡、背光处沉；纹里夹一两道近白的细线
    vec3 lp = wp - uOreC[si];
    float flow = dot(lp, vec3(0.55, 0.8, 0.25)) * 7.0 + (surfNoise(lp * 2.2, 1.0) - 0.5) * 3.0 + (surfNoise(lp * 7.0, 0.5) - 0.5) * 0.8;
    float band = fract(flow);
    float shade = smoothstep(0.15, 0.85, lit);
    vec3 c = mix(C_MALACHITE_DEEP * 0.62, mix(C_MALACHITE, C_MALACHITE_DEEP, 0.25), shade);
    c = mix(c, C_MALACHITE_DEEP * 0.45, smoothstep(0.55, 0.72, band) * (1.0 - smoothstep(0.82, 0.95, band)) * 0.7);
    c = mix(c, C_MALACHITE_PALE, (1.0 - smoothstep(0.02, 0.08, abs(band - 0.3))) * 0.6 * (0.4 + 0.6 * shade));
    c = mix(c, INK, aaLine(abs(band - 0.36), 0.012) * 0.3);
    c = mix(c, INK, root * 0.55);
    col = c;
    g = glint(wp, N, 0.45) * 0.6;
  } else if (part == ${P_OCHRE}) {
    // 赭土：一团团的土黄与红褐（不是一条条的岩层），越往下越红、越暗；表面是土粒，几道干裂的墨缝
    float dist = distance(wp, uCamPos);
    float m1 = surfNoise(wp * 1.4, 1.0);
    float m2 = surfNoise(wp * 4.5 + 3.0, 0.6);
    float ly = wp.y * 3.0 + (m1 - 0.5) * 2.2;
    vec3 red = mix(C_OCHRE_DEEP, C_CINNABAR * 0.7, 0.25);
    // 先按受光分浓淡（土块的体积），再按噪声一团团地偏黄、偏红
    float form = smoothstep(0.25, 0.9, lit + (m1 - 0.5) * 0.3);
    vec3 c = mix(C_OCHRE_DEEP * 0.7, mix(C_OCHRE, C_OCHRE_PALE, 0.2), form);
    // 一团团偏红的土，和几层淡淡的土层（横的，断断续续）
    c = mix(c, mix(red * 0.85, mix(red, C_OCHRE, 0.4), form), smoothstep(0.4, 0.75, m1 * 0.6 + m2 * 0.4) * 0.75);
    float strata = smoothstep(0.75, 0.95, fract(ly)) * smoothstep(0.4, 0.6, m2);
    c = mix(c, C_OCHRE_DEEP * 0.75, strata * 0.5);
    // 土色不是颜料色：掺一层墨灰，饱和度落下来
    c = mix(c, inkWash(mix(0.35, 0.85, form)), 0.25);
    float grit = smoothstep(0.62, 0.82, surfNoise(wp * 34.0, 0.4));
    c = mix(c, c * 0.62, grit * 0.6);
    // 干裂：噪声等值线上的细墨缝，一段一段断开（不是封闭的圈），只在近处
    float crackOn = smoothstep(0.55, 0.7, surfNoise(wp * 3.1 + 2.0, 0.8));
    float crack = aaLine(abs(surfNoise(wp * 1.9 + 9.0, 1.0) - 0.5), 0.006) * crackOn * (1.0 - smoothstep(8.0, 20.0, dist));
    vec4 cs = cunInk(wp * 2.5, N, dist * 2.5, vec3(0.35, 0.0, 0.0) * smoothstep(0.2, 0.7, 1.0 - abs(N.y)));
    col = mix(c, INK_WARM, max(cs.r * 0.45, crack * 0.75));
    g = glint(wp, N, 0.3) * 0.3;
  } else if (part == ${P_AZURITE}) {
    // 蓝铜矿结核：深蓝的疙瘩，表面一粒粒细晶（小面的明暗），向光处浮一层淡蓝，背光沉到近墨；冒出的小晶是纯的石青
    vec3 lp = wp - uOreC[si];
    float fac = hash13(floor(lp * 46.0 + N * 2.0));
    float f = clamp(lit + (fac - 0.5) * 0.35, 0.0, 1.0);
    vec3 c = mix(C_AZURITE_DEEP * 0.55, C_AZURITE, smoothstep(0.3, 0.8, f));
    c = mix(c, C_AZURITE_PALE, smoothstep(0.78, 0.95, f) * 0.55);
    // 皮上零星几点孔雀石的绿（两种矿常长在一起）
    c = mix(c, C_MALACHITE, smoothstep(0.7, 0.85, surfNoise(lp * 6.0, 0.5)) * 0.35 * (1.0 - vColor.g));
    c = mix(c, INK, root * 0.6 * (1.0 - step(0.99, vColor.g)));
    col = c;
    g = glint(wp, N, 0.6) * 1.1;
    line = 0.6;
  } else if (part == ${P_CINNABAR}) {
    // 辰砂：朱红的菱面小晶，晶面一面亮一面暗，晶棱勾墨
    float f = dot(N, normalize(vec3(0.3, 0.8, 0.5))) * 0.5 + 0.5;
    col = mix(C_CINNABAR * 0.55, C_CINNABAR, smoothstep(0.2, 0.75, f));
    col = mix(col, C_CINNABAR_PALE, smoothstep(0.86, 1.0, f) * 0.5);
    g = glint(wp, N, 0.55);
    line = 0.8;
  } else if (part == ${P_XTAL}) {
    float f = dot(N, normalize(vec3(0.3, 0.8, 0.5))) * 0.5 + 0.5;
    col = mix(inkWash(0.7), C_WHITE, smoothstep(0.3, 0.9, f));
    g = glint(wp, N, 0.5) * 0.6;
    line = 0.6;
  } else if (part == ${P_QUARTZ}) {
    // 乳白的石英团：糖粒似的白，背光处一层淡墨；里面星星点点的金箔（一片片不规则的小金片）和一两道细金丝
    vec3 lp = wp - uOreC[si];
    float dist = distance(wp, uCamPos);
    vec3 q = mix(inkWash(0.58), mix(C_WHITE, SILK_LIGHT, 0.3), smoothstep(0.15, 0.8, lit));
    q = mix(q, inkWash(0.72), smoothstep(0.55, 0.8, surfNoise(lp * 5.0, 0.6)) * 0.35);
    // 金箔：一格 11 厘米，三四成的格子里有一片碎边的小金片（三四厘米）
    vec3 cell = floor(lp * 9.0);
    vec3 fp = fract(lp * 9.0) - 0.5 + (vec3(hash13(cell + 1.7), hash13(cell + 3.1), hash13(cell + 5.3)) - 0.5) * 0.4;
    float hc = hash13(cell);
    float flake = step(0.62, hc) * (1.0 - smoothstep(0.17, 0.24, length(fp) * (0.8 + 0.4 * hc) + (surfNoise(lp * 40.0, 0.3) - 0.5) * 0.22));
    // 金丝：噪声等值线，一段段的
    float wire = aaLine(abs(surfNoise(lp * 1.6 + 4.0, 1.0) - 0.5), 0.016) * smoothstep(0.45, 0.6, surfNoise(lp * 3.0, 0.8)) * (1.0 - smoothstep(10.0, 25.0, dist));
    // 金团：石英里一小团一小团枝杈状的金（噪声高处，边被细噪声咬碎）
    float clump = smoothstep(0.71, 0.74, surfNoise(lp * 4.5 + 1.0, 0.8) + (surfNoise(lp * 26.0, 0.3) - 0.5) * 0.18);
    float gold = max(max(flake, wire), clump);
    col = mix(q, mix(C_GOLD, C_GOLD_BRIGHT, 0.3 + 0.7 * t), gold);
    col = mix(col, INK, root * 0.5);
    g = glint(wp, N, 0.5) * (0.2 + gold * 1.6);
  }
  // 活着的矿：轻轻地“呼吸”，几粒细光；取走以后安静下来、略暗
  col *= mix(0.86, 1.0 + 0.06 * breathe, live);
  col = mix(col, mix(C_GOLD_BRIGHT, C_WHITE, 0.4), clamp(g * live, 0.0, 1.0) * 0.8);
  lbGlow = live * (0.45 + 0.2 * breathe) + 0.12;
}
`

/**
 * 粉尘：几条透明的、带颜色的笔触，从矿上螺旋着、被风带着慢慢往上飘，越往上越散越淡。
 * 远了（一百多米外）再在矿上点一“点”颜色：一小团竖着的、边上积色的水色，像画师在绢上先点下的一笔色稿——
 * 墨稿里唯一的一点颜色，就是指路的东西。找到以后它和粉尘一起散掉。
 *
 * 顶点色：r = 矿点序号 / 10，g = 每条的随机数，b = 0 粉尘笔触 / 1 那一点颜色（四个顶点的面片，始终朝镜头）。
 */
const WISP_VERT = /* glsl */ `
uniform vec3 uOrePos[5];
uniform float uWispH[5];
uniform float uWispDrift[5];
vec3 wispCenter(int si, float h, float seed) {
  float H = uWispH[si];
  float y = h * H;
  float ang = seed * 6.2831 + h * 3.2 + uTime * (0.12 + seed * 0.08);
  float rad = 0.2 + h * (3.5 + seed * 3.0) + h * h * 4.0 + sin(h * (7.0 + seed * 5.0) + uTime * 0.4 + seed * 6.0) * h * 1.5;
  vec3 c = uOrePos[si] + vec3(cos(ang) * rad, y, sin(ang) * rad);
  // 风把上面的粉尘吹开，一阵一阵的（低处的矿，粉尘贴着地顺风拖得更远）
  float drift = h * h * H * (0.18 + 0.25 * uWind.z) * (0.75 + 0.25 * sin(uWind.w * 0.7 + seed * 5.0)) * uWispDrift[si];
  c.xz += uWind.xy * drift;
  c.x += sin(uTime * 0.31 + h * 5.0 + seed * 9.0) * h * 4.0;
  c.z += cos(uTime * 0.27 + h * 4.0 + seed * 7.0) * h * 4.0;
  return c;
}
out float vH;
out float vSide;
out float vSite;
out float vSeed;
out float vKind;
out float vDist;
out float vBend;
void vertWorld(inout vec3 wp, inout vec3 wn) {
  int si = int(color.r * 10.0);
  float seed = color.g;
  vSite = float(si);
  vSeed = seed;
  vKind = color.b;
  vH = uv.y;
  vSide = uv.x;
  vBend = 0.0;
  if (color.b > 0.5) {
    // 远处的一缕色烟：矿上一张正对镜头的面片，按画面上的大小定（远了不缩成一个像素）；烟的形状在片元里画
    vec3 o = uOrePos[si];
    float dist = distance(o, uCamPos);
    vDist = dist;
    float px = dist * uLodScale * 0.0011;
    float Wd = max(6.0, px * 46.0);
    float Hd = max(8.0, px * 72.0);
    vec3 V = normalize(o - uCamPos);
    vec3 R = normalize(cross(V, vec3(0.0, 1.0, 0.0)));
    vec3 Up = normalize(cross(R, V));
    // 往镜头这边挪一点：别让矿石本身把它吃掉（地形挡着照样挡）
    vec3 c = o - V * min(dist * 0.02, 6.0);
    // 底边略低过矿：矿多在坡顶、崖边，远处的一道山脊常把下半截挡掉，烟的根要露出来
    wp = c + R * (uv.x - 0.5) * Wd + Up * (uv.y - 0.06) * Hd;
    // 风在画面上往哪边吹（烟顶往那边歪）
    vBend = clamp(dot(vec3(uWind.x, 0.0, uWind.y), R) * (0.5 + uWind.z), -1.0, 1.0);
    return;
  }
  float h = uv.y;
  vec3 c = wispCenter(si, h, seed);
  vec3 c2 = wispCenter(si, min(h + 0.02, 1.0), seed);
  vec3 c1 = wispCenter(si, max(h - 0.02, 0.0), seed);
  vec3 T = normalize(c2 - c1 + vec3(0.0, 1e-4, 0.0));
  vec3 V = normalize(c - uCamPos);
  vec3 S = normalize(cross(T, V));
  float w = 0.06 + h * (0.7 + seed * 0.6) + h * h * 1.4;
  // 离远了笔触不能细过四五个像素（1080 线）：再细就只剩一闪一闪的一根丝，看不出颜色
  float dist = distance(c, uCamPos);
  vDist = dist;
  float px = dist * uLodScale * 0.0011;
  w = max(w, px * mix(1.6, 4.2, smoothstep(25.0, 90.0, dist)));
  wp = c + S * (uv.x - 0.5) * w;
}
`

const WISP_FRAG = /* glsl */ `
uniform float uWispFade[5];
in float vH;
in float vSide;
in float vSite;
in float vSeed;
in float vKind;
in float vDist;
in float vBend;
/** 颜料的淡色（夜里用：青纸上深的矿色看不见，换成淡的那一档，像气力那一笔夜里反过来一样） */
vec3 pigPale(int i) {
  return i == PIG_GREEN ? C_MALACHITE_PALE : i == PIG_OCHRE ? C_OCHRE_PALE : i == PIG_BLUE ? C_AZURITE_PALE : i == PIG_RED ? C_CINNABAR_PALE : C_GOLD_BRIGHT;
}
vec3 pigDeep(int i) {
  return i == PIG_GREEN ? C_MALACHITE_DEEP : i == PIG_OCHRE ? C_OCHRE_DEEP : i == PIG_BLUE ? C_AZURITE_DEEP : i == PIG_RED ? mix(C_CINNABAR, INK, 0.25) : C_GOLD;
}
vec4 stroke() {
  int si = int(vSite + 0.5);
  float fade = uWispFade[si];
  if (fade <= 0.0) return vec4(0.0);
  vec3 air = lbAir(vWorldPos, uCamPos);
  float airK = (1.0 - air.z * 0.7) * (1.0 - air.y * 0.45);
  if (vKind > 0.5) {
    // ── 远处的一缕色烟：矿上起一股淡淡的颜色，像山水里的一缕炊烟、一缕云气——
    //    根上一小团晕开的色（矿的位置），往上一股细烟，越升越宽、越淡，顶上顺风横着化开。
    //    不是火苗（没有尖、没有亮心、不分叉），不是光柱（不直、不硬） ──
    float far = smoothstep(110.0, 190.0, vDist);
    if (far <= 0.0) return vec4(0.0);
    float y = vH;
    float x = (vSide - 0.5) * 2.0;
    float sd = vSeed * 9.0 + float(si) * 3.1;
    // 烟的中线：往上顺风弯过去，慢慢摆
    float sway = sin(uTime * 0.23 + sd) * 0.06 + (tnoise(vec2(y * 1.4 - uTime * 0.03, sd)) - 0.5) * 0.25 * y;
    float bend = (0.45 + 0.55 * abs(vBend)) * sign(vBend + 1e-3);
    float xc = bend * 1.1 * y * y + sway * y;
    // 宽：根上细，往上散开，顶上横着摊
    float wy = 0.16 + 0.24 * y + 0.4 * smoothstep(0.5, 1.0, y);
    // 烟里一团团往上走的浓淡
    float puff = tnoise(vec2((x - xc) * 2.2 + sd, y * 3.2 - uTime * 0.09));
    float puff2 = tnoise(vec2((x - xc) * 5.5 - sd, y * 7.0 - uTime * 0.15));
    float u = (x - xc) / wy + (puff - 0.5) * 0.6 + (puff2 - 0.5) * 0.3;
    float col_ = 1.0 - smoothstep(0.35, 1.05, abs(u));
    float prof = smoothstep(0.02, 0.12, y) * (1.0 - smoothstep(0.55, 1.0, y));
    float plume = col_ * prof * mix(1.0, 0.55, smoothstep(0.15, 0.8, y)) * mix(0.8, 1.0, smoothstep(0.3, 0.65, puff));
    // 根上一团晕开的色：矿在那里
    vec2 e = vec2(x / 0.4, (y - 0.08) / 0.08);
    float halo = (1.0 - smoothstep(0.4, 1.0, length(e) + (puff2 - 0.5) * 0.5));
    float body = max(plume, halo * 0.8);
    float grain = mix(0.85, 1.0, smoothstep(0.3, 0.7, tnoise(vec2(x * 11.0, y * 23.0) + vSeed * 31.0)));
    float breathe = 0.92 + 0.08 * sin(uTime * 0.9 + float(si) * 1.7);
    // 赭石、泥金本就近绢色，同样的浓淡下最不显：给它们厚一点
    float a = body * (si == PIG_OCHRE || si == PIG_GOLD ? 0.95 : 0.82) * grain * far * fade * airK * breathe;
    vec3 c = mix(pigDeep(si), pigColor(si), smoothstep(0.05, 0.25, y) * 0.7 + 0.3);
    c = mix(c, mix(pigColor(si), SILK_LIGHT, 0.25), smoothstep(0.45, 0.95, y));
    // 隔着几百米的空气和绢色，薄薄一层颜色的色相会被吃掉：烟的颜色比颜料本色再浓一档（尤其赭石、泥金，本就近绢色）
    c = clamp(mix(vec3(dot(c, vec3(0.299, 0.587, 0.114))), c, si == PIG_OCHRE || si == PIG_GOLD ? 1.5 : 1.25), 0.0, 1.0);
    // 夜里换淡的一档，再提一点亮（青纸上深色的石青、石绿几乎看不见）
    c = mix(mix(c, pigPale(si), uNight * 0.75), C_WHITE, uNight * (si == PIG_BLUE || si == PIG_GREEN ? 0.3 : 0.12));
    a *= 1.0 + uNight * 0.3;
    return vec4(c, clamp(a, 0.0, 0.9));
  }
  float edge = 1.0 - abs(vSide - 0.5) * 2.0;
  edge = smoothstep(0.0, 0.7, edge);
  // 一段段的细末：沿着笔往上走的颗粒（时间里慢慢往上挪）。只调一半的浓淡，不把笔挖成一个个洞
  float grain = tnoise(vec2(vSide * 3.0 + vSeed * 17.0, vH * 26.0 - uTime * 0.55 + vSeed * 5.0));
  float grain2 = tnoise(vec2(vSide * 7.0 - vSeed * 9.0, vH * 61.0 - uTime * 0.9));
  float dust = smoothstep(0.35, 0.75, grain * 0.7 + grain2 * 0.3);
  float rise = smoothstep(0.0, 0.12, vH) * (1.0 - smoothstep(0.3, 1.0, vH));
  float a = edge * mix(0.5, 1.0, dust) * rise * fade * mix(0.42, 0.22, vH);
  // 远处浓一些（不然几百米外就看不见了），但仍是一缕线
  // 远处（一百多米外）换成上面那一缕色烟：笔触收淡，只剩烟里几丝细末，不然一束细线向上岔开像一簇火苗
  float far = smoothstep(60.0, 400.0, vDist);
  a *= (1.0 + far * 0.9) * airK * mix(1.0, 0.3, smoothstep(110.0, 190.0, vDist));
  vec3 c = pigColor(si);
  c = mix(c, mix(c, SILK_LIGHT, 0.5), vH * 0.6);
  c = mix(mix(c, pigPale(si), uNight * 0.75), C_WHITE, uNight * (si == PIG_BLUE || si == PIG_GREEN ? 0.3 : 0.12));
  return vec4(c, clamp(a, 0.0, 0.85));
}
`

export interface SitesHandle {
  update(dt: number): void
}

export function buildSites(g: Game): SitesHandle {
  const world = g.world
  const layout = world.layout
  const b = new Builder()
  const col = new Builder()
  const orePos = PIGMENT_ORDER.map(() => new THREE.Vector3())
  const oreC = PIGMENT_ORDER.map(() => new THREE.Vector3())
  const stoneC = PIGMENT_ORDER.map(() => new THREE.Vector3())
  const wispH = [0, 0, 0, 0, 0]
  const wispDrift = [1, 1, 1, 1, 1]

  for (const site of layout.pigments) {
    const si = PIGMENTS[site.id].index
    const back = BACK_YAW[site.id]
    const fwd = dirOf(back)
    const p = site.pos
    const ore = p.clone().addScaledVector(fwd, site.id === 'ochre' ? 2.4 : 1.9)
    ore.y = world.heightAt(ore.x, ore.z)
    const stone = p.clone().addScaledVector(fwd, 0.15)
    const kneel = p.clone().addScaledVector(fwd, -0.75)
    kneel.y = world.heightAt(kneel.x, kneel.z)
    buildOre(site.id, si, b, col, ore, back, (x, z) => world.heightAt(x, z))
    buildGrinder(b, col, si, stone, back, world.heightAt(stone.x, stone.z))
    SITE_SPOTS[site.id] = { id: site.id, ore: ore.clone(), stone: stone.clone(), kneel, kneelYaw: back }
    orePos[si].copy(ore).add(new THREE.Vector3(0, 0.9, 0))
    oreC[si].copy(ore)
    stoneC[si].copy(stone)
    // 出生点望过去，苔岸（低）和青崖（高）几乎在同一个方向：苔岸的粉尘矮、顺风贴地拖开，青崖的高高升起
    wispH[si] = WISP_H[site.id]
    wispDrift[si] = site.id === 'green' ? 2.2 : 1
  }

  const taken = [0, 0, 0, 0, 0]
  const smear = [0, 0, 0, 0, 0]
  const mat = makePaintMaterial({
    name: 'pigment-sites',
    id: 60,
    vertexColors: true,
    uniforms: { uTaken: { value: taken }, uKneelSmear: { value: smear }, uOreC: { value: oreC }, uStoneC: { value: stoneC } },
    fragment: ORE_FRAG,
  })
  const mesh = new THREE.Mesh(b.build(), mat)
  mesh.name = 'pigment-sites'
  mesh.userData.spots = SITE_SPOTS
  g.scene.add(mesh)
  world.addCollider(col.buildPositions())

  // ── 粉尘 ──
  const wb = new Builder()
  const SEG = 40
  for (let si = 0; si < 5; si++) {
    const ribbons = 5
    for (let r = 0; r < ribbons; r++) {
      const seed = (r + 0.5) / ribbons + (si * 0.137) % 0.1
      const base = wb.count
      for (let i = 0; i <= SEG; i++) {
        for (let s = 0; s < 2; s++) wb.vertex(new THREE.Vector3(0, i / SEG, 0), UP, s, i / SEG, [si / 10 + 0.01, seed, 0])
      }
      for (let i = 0; i < SEG; i++) wb.quad(base + i * 2, base + i * 2 + 1, base + i * 2 + 3, base + i * 2 + 2)
    }
    // 那一点颜色（远处才有）
    const hb = wb.count
    const hs = 0.31 + si * 0.17
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) wb.vertex(new THREE.Vector3(0, v, 0), UP, u, v, [si / 10 + 0.01, hs, 1])
    wb.quad(hb, hb + 1, hb + 2, hb + 3)
  }
  const fade = [1, 1, 1, 1, 1]
  const wispMat = makeStrokeMaterial({
    name: 'pigment-wisps',
    vertexColors: true,
    uniforms: { uOrePos: { value: orePos }, uWispH: { value: wispH }, uWispDrift: { value: wispDrift }, uWispFade: { value: fade } },
    vertex: WISP_VERT,
    fragment: WISP_FRAG,
    night: false,
    air: false,
  })
  const wisps = new THREE.Mesh(wb.build(), wispMat)
  wisps.frustumCulled = false
  wisps.name = 'pigment-wisps'
  g.scene.add(wisps)

  // 刚开局就已经有的颜料（读档、调试）：直接是取走以后的样子；游戏里找到的：慢慢安静下来
  let first = true
  return {
    update(dt: number) {
      for (const id of PIGMENT_ORDER) {
        const i = PIGMENTS[id].index
        const has = g.pigments?.has(id) ?? false
        const target = has ? 1 : 0
        if (first) {
          taken[i] = target
          smear[i] = target
          fade[i] = 1 - target
          continue
        }
        // 研色约 2.5 秒：粉尘先散（四五秒），矿慢慢暗下去，研石上的颜色在研的过程中出现
        taken[i] += Math.sign(target - taken[i]) * Math.min(Math.abs(target - taken[i]), dt / 6)
        smear[i] += Math.sign(target - smear[i]) * Math.min(Math.abs(target - smear[i]), dt / 2.5)
        fade[i] += Math.sign(1 - target - fade[i]) * Math.min(Math.abs(1 - target - fade[i]), dt / 4.5)
      }
      first = false
    },
  }
}
