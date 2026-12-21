// 补笔：画师只用柳炭起了稿、没来得及落墨的几样东西。旅人用那样东西本来的走法走一遍——
// 栈道是爬出来的，飞梁是撑着伞飞出来的——它就落成墨，成了真的路，以后一直在。
//
// 规矩只有一条：先行后画。炭稿踩不住；走过的那一截上了墨才踩得住。
//   · 拿着笔才落得了墨（笔在卷首，开场之后第一件能按 E 的事就是提笔）。
//   · 爬（或飞）着经过的那几块，离脚不到 1.3 米就上墨；没走到的留成飞白，回头还能补（续笔）。
//   · 一段补到八成五、人到了这一段的尽头，剩下的自己收笔补齐。全画完了：镜头拉开看一眼，题一句。
//
// 上了墨才算数的“踩得住”不重建碰撞 BVH：所有板的碰撞体一开始就登记进去（带 tag），
// 控制器的查询按每个顶点一个字节的屏蔽表（Queries.mask）把没上墨的段当作不存在。
// 刚上墨的段要等人不再和它重叠才变实，免得一块板凭空长在人身上把人挤出去。
//
// 存档 save.strokes[id]：十六进制串，每个字符管 4 段，第 i 段是第 ⌊i/4⌋ 个字符的第 (i mod 4) 位（1 = 上了墨）。
// 段的编号见各结构的数据（栈道自下而上一块板一段）。缺的字符当 0。
//
// 事件：'stroke:ink' {id, seg}（每段上墨时）、'stroke:done' {id}（一处全画完时，一次）。

import * as THREE from 'three'
import { clamp, smoothstep } from '../core/math'
import type { Game, Interactable, System } from '../core/types'
import { Queries } from '../player/controller'
import { brushOverlay, BrushPose, SASH_BRUSH } from '../player/avatar/pose-brush'
import { J } from '../player/avatar/consts'
import {
  buildBlot,
  buildBrushOnly,
  buildBrushRest,
  buildPlankRoad,
  fitClimbLegs,
  makeBlotMaterial,
  makeBrushMaterial,
  makeCharcoalMaterial,
  makeInkMaterial,
  makeInkTimes,
  NOT_INKED,
  type ClimbLegDef,
  type SegBox,
  type StructureGeometry,
} from '../props/sketch'
import { isUiExt, type UiExt } from '../ui/index'
import { setMapStrokes } from '../ui/map'
import { Cues, type Scene } from './scene'
import { view, type View } from './shots'

// ───────────────────────────── 数据 ─────────────────────────────

/**
 * 栈道：一线瀑的潭边起笔，沿瀑布后面的崖壁上去，折到丹岩的西壁、上丹岩台，再在瀑布东边的南壁上
 * 之字折上去，收在潭（悬湖）的东沿。y 是踏板面的高度；x、z 只定走向，板贴着量出来的崖面摆。
 * 每个转角：下一跑先走外道（外挑一个板宽，与下面那一跑的平台并排），升高够了再贴回崖上。
 */
const ZHANDAO: ClimbLegDef[] = [
  // 一：潭西岸起笔，沿瀑布后面的北壁往东上（崖线在这里由东北转向正东）
  {
    pts: [
      // 头两块平铺在岸上，与起笔处一样高：从岸上一抬脚就上了板
      [27.0, 4.5, -177.5],
      [27.6, 4.5, -178.3],
      [31.4, 10.4, -182.0],
      [40.2, 19.6, -184.4],
      [41.8, 19.6, -183.6, { open: 'o' }],
    ],
  },
  // 二：拐角上折向东南，沿丹岩的西壁上到丹岩台
  {
    pts: [
      [41.8, 19.6, -183.4],
      [46.6, 26.1, -176.8],
    ],
  },
  // 三：丹岩台东南角起，沿南壁往东上
  {
    pts: [
      [51.3, 26.1, -176.2],
      [52.6, 26.1, -175.7],
      [54.2, 27.4, -174.8],
      [65.6, 37.1, -176.6],
      [67.4, 37.1, -176.6, { open: 'o', end: true }],
    ],
  },
  // 四：外道起，往西上
  {
    pts: [
      [67.4, 37.1, -176.6, { out: 1.4 }],
      [65.6, 37.1, -176.6, { out: 1.4, open: 'i', end: false }],
      [64.6, 38.0, -176.8, { out: 1.4 }],
      [63.6, 38.9, -177.0, { out: 0 }],
      [54.4, 47.6, -180.6],
      [52.6, 47.6, -180.6, { open: 'o', end: true }],
    ],
  },
  // 五：外道起，往东上
  {
    pts: [
      [52.6, 47.6, -180.6, { out: 1.4 }],
      [54.4, 47.6, -180.6, { out: 1.4, open: 'i' }],
      [55.4, 48.5, -180.8, { out: 1.4 }],
      [56.4, 49.4, -181.0, { out: 0 }],
      [65.6, 57.9, -182.8],
      [67.4, 57.9, -182.8, { open: 'o', end: true }],
    ],
  },
  // 六：外道起，往西上，收在悬湖东沿
  {
    pts: [
      [67.4, 57.9, -182.8, { out: 1.4 }],
      [65.6, 57.9, -182.8, { out: 1.4, open: 'i' }],
      [64.6, 58.8, -183.0, { out: 1.4 }],
      [63.6, 59.7, -183.2, { out: 0 }],
      [53.0, 67.0, -186.6],
      [51.6, 67.0, -187.8],
    ],
  },
]

interface StrokeDef {
  id: string
  kind: 'climb' | 'glide'
  /** 地名（画完时的地名卡）与那一句 */
  place: string
  line: string
  /** 起笔：那一团炭（米） */
  blot: { pos: THREE.Vector3; r: number; yaw: number }
  /** 画完时拉开看的那一眼 */
  view: View
  /** 出现在长卷上：画完以后刷新 */
}

const DEFS: Record<string, StrokeDef> = {
  zhandao: {
    id: 'zhandao',
    kind: 'climb',
    place: '栈道',
    line: '人先到了，路才跟上来。',
    blot: { pos: new THREE.Vector3(26.6, 0, -176.8), r: 0.75, yaw: 0.7 },
    // 观瀑那一带往北望：瀑布在左，之字栈道在正中，悬湖的沿在上
    view: view([42, 14, -124], [48, 40, -180], 40),
  },
}

/** 离脚这么近的板上墨（米） */
const INK_REACH = 1.3
/** 顺着走向再带上这么远的邻板（米）：一下子落一小截，不是一块一块蹦 */
const INK_ALONG = 0.75
/** 一段补到这个比例、人到了尽头，剩下的自己收笔 */
const SHOUBI_FRAC = 0.85
/** 收笔时一块接一块的间隔（秒） */
const SHOUBI_STEP = 0.03

/** 卷首的笔：笔山摆在出生处右前方，笔横在上面 */
const BRUSH_AT = new THREE.Vector3(2.9, 0, 203.5)
const BRUSH_YAW = 0.5
const BRUSH_REACH = 2.4
/** 提笔之后镜头升起来望的那一幕：隔湖望瀑布、栈道（正中）和左边石林后面的飞梁 */
const LIGHTBOX_VIEW = view([-6, 24, 214], [-28, 44, -170], 44)

// ───────────────────────────── 一处结构 ─────────────────────────────

interface Seg {
  leg: number
  /** 踏板面上从内沿到外沿的那一道（量“离脚多远”用） */
  a: THREE.Vector3
  b: THREE.Vector3
  /** 沿这一段的弧长（米） */
  s: number
  boxes: SegBox[]
  range: [number, number]
  /** 其中栏杆的顶点范围（实了以后屏蔽值是 2：只拦身子） */
  rails: [number, number][]
  /** 朝外（离崖）的方向、贴崖的那一点 */
  o: THREE.Vector3
  wall: THREE.Vector3
  /** 板面中线离贴崖处多远（外道的板远一个板宽） */
  mid: number
}

class Stroke {
  readonly def: StrokeDef
  readonly segs: Seg[] = []
  /** 每一段（leg）有哪些 seg，自下而上 */
  readonly legs: number[][] = []
  readonly inkT: Float32Array
  readonly tex: THREE.DataTexture
  readonly solid: Uint8Array
  /** 是收笔自己补上的（不是人爬到的）——只给调试、测试看 */
  readonly byShoubi: Uint8Array
  readonly tag: string
  /** 合并后碰撞缓冲里这处结构的起点（顶点编号）；还没拿到 = -1 */
  base = -1
  /** 上了墨、还没变实的段 */
  pending: number[] = []
  /** 收笔：排着队等上墨的段与时刻 */
  queue: { seg: number; at: number }[] = []
  done = false
  /** 画完了，还没演那一眼 */
  showPending = false
  inkedCount = 0
  ink!: THREE.Mesh
  charcoal!: THREE.Mesh
  blot!: THREE.Mesh
  blotMat!: THREE.ShaderMaterial
  yMin = Infinity
  yMax = -Infinity

  constructor(def: StrokeDef, geo: StructureGeometry, segs: Seg[], legs: number[][]) {
    this.def = def
    this.segs = segs
    this.legs = legs
    this.tag = `stroke:${def.id}`
    const { tex, data } = makeInkTimes(segs.length)
    this.tex = tex
    this.inkT = data
    this.solid = new Uint8Array(segs.length)
    this.byShoubi = new Uint8Array(segs.length)
    for (const s of segs) {
      this.yMin = Math.min(this.yMin, s.a.y)
      this.yMax = Math.max(this.yMax, s.a.y)
    }
    void geo
  }

  isInked(i: number): boolean {
    return this.inkT[i] < NOT_INKED
  }

  legFrac(l: number): number {
    const ids = this.legs[l]
    let n = 0
    for (const i of ids) if (this.isInked(i)) n++
    return ids.length ? n / ids.length : 1
  }

  encode(): string {
    let out = ''
    for (let c = 0; c < Math.ceil(this.segs.length / 4); c++) {
      let v = 0
      for (let j = 0; j < 4; j++) {
        const i = c * 4 + j
        if (i < this.segs.length && this.isInked(i)) v |= 1 << j
      }
      out += v.toString(16)
    }
    return out
  }

  decode(str: string | undefined): number[] {
    const out: number[] = []
    if (!str) return out
    for (let i = 0; i < this.segs.length; i++) {
      const ch = str[i >> 2]
      if (ch === undefined) break
      const v = parseInt(ch, 16)
      if (Number.isFinite(v) && v & (1 << (i & 3))) out.push(i)
    }
    return out
  }
}

/** 点 p 到线段 ab 的距离 */
function distSeg(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const abz = b.z - a.z
  const l2 = abx * abx + aby * aby + abz * abz
  let t = l2 > 0 ? ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / l2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const dx = a.x + abx * t - p.x
  const dy = a.y + aby * t - p.y
  const dz = a.z + abz * t - p.z
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

/** 水平方向上点到线段的距离 */
function distSegXZ(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  const abx = b.x - a.x
  const abz = b.z - a.z
  const l2 = abx * abx + abz * abz
  let t = l2 > 0 ? ((p.x - a.x) * abx + (p.z - a.z) * abz) / l2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return Math.hypot(a.x + abx * t - p.x, a.z + abz * t - p.z)
}

/** 点到有朝向的盒子的距离（盒子里面为 0） */
function distBox(p: THREE.Vector3, b: SegBox): number {
  const dx = p.x - b.c.x
  const dy = p.y - b.c.y
  const dz = p.z - b.c.z
  const lx = Math.abs(dx * b.ax.x + dy * b.ax.y + dz * b.ax.z) - b.h.x
  const ly = Math.abs(dx * b.ay.x + dy * b.ay.y + dz * b.ay.z) - b.h.y
  const lz = Math.abs(dx * b.az.x + dy * b.az.y + dz * b.az.z) - b.h.z
  const ox = lx > 0 ? lx : 0
  const oy = ly > 0 ? ly : 0
  const oz = lz > 0 ? lz : 0
  return Math.sqrt(ox * ox + oy * oy + oz * oz)
}

// ───────────────────────────── 系统 ─────────────────────────────

export interface StrokesDebug {
  brush(): boolean
  /** 炭稿此刻亮着几分（提笔时的那一下，0..1） */
  glow(): number
  giveBrush(on?: boolean): void
  info(id?: string): { id: string; segs: number; inked: number; solid: number; done: boolean; legs: { n: number; frac: number; shoubi: number; first: number[]; last: number[] }[] }[]
  /** 第 i 段的踏板中心（世界坐标）与它是否上了墨、是否实；verts：它在合并碰撞缓冲里的顶点范围（屏蔽表的下标） */
  seg(id: string, i: number): { pos: [number, number, number]; inked: boolean; solid: boolean; leg: number; verts: [number, number] } | null
  /** 只开关碰撞（不动墨色），查是哪几块拦着人用 */
  collide(id: string, from: number, to: number, on: boolean): void
  /** 上墨：how = 'shoubi'（湿的、会响）或 'load'（早就干了，像读档）；quiet = 画完了也不演那一眼 */
  ink(id: string, from?: number, to?: number, how?: 'shoubi' | 'load', quiet?: boolean): void
  /** 每块板：[量距那一道的中点 x, y, z, 朝外 x, z, 贴崖点 x, z, 段, 上了墨, 实, 板面中线离崖多远] */
  planks(id: string): number[][]
  reset(id?: string): void
  pulse(v: number): void
  scene(): string
  /** 演过的戏（场名）与说过的悄悄话，按先后 */
  played: string[]
  events: { name: string; id: string; seg?: number; t: number }[]
}

export default function createStrokes(g: Game): System {
  const strokes: Stroke[] = []
  const byId = new Map<string, Stroke>()
  let ui: UiExt | null = null
  const pulse = { value: 0 }
  const px = { value: 0.001 }
  let brush = false
  let whispered = false
  let maskReady = false
  /** 上墨的计数：每 5 块一声泛音 */
  let inkCount = 0
  let sceneName = ''
  /** 演过的戏、说过的悄悄话（调试、测试看“只演一次”） */
  const played: string[] = []
  let loaded = false
  const tmp = new THREE.Vector3()
  const tmp2 = new THREE.Vector3()
  const dbgEvents: StrokesDebug['events'] = []

  // —— 卷首的笔 ——
  let brushRest: THREE.Mesh | null = null
  let brushSash: THREE.Mesh | null = null
  const sashHolder = new THREE.Group()
  sashHolder.name = 'brush-carried-holder'
  const brushPose = new BrushPose()
  const restPos = new THREE.Vector3()
  const restBrushWorld = new THREE.Matrix4()
  const jointM = new THREE.Matrix4()
  const sashLocal = new THREE.Matrix4()
  let dropBlot: THREE.ShaderMaterial | null = null

  const save = () => g.save.data

  function persist(st: Stroke): void {
    const d = save()
    if (!d.strokes) d.strokes = {}
    d.strokes[st.def.id] = st.encode()
  }

  // ───────────── 建 ─────────────

  function buildZhandao(): Stroke {
    const def = DEFS.zhandao
    const legs = fitClimbLegs(ZHANDAO, (x, z) => g.world.heightAt(x, z))
    let seed = 7781
    const rand = () => {
      seed = (seed * 16807) % 2147483647
      return (seed - 1) / 2147483646
    }
    const geo = buildPlankRoad(legs, rand, (x, z) => g.world.heightAt(x, z))
    const segs: Seg[] = []
    const legIds: number[][] = []
    legs.forEach((leg, li) => {
      const ids: number[] = []
      for (const p of leg) {
        // 量“离脚多远”的那一道：从贴崖处量起（外道的板也算在崖边爬过的人够得着的）
        const a = p.wall.clone().addScaledVector(p.O, 0.1).setY(p.y)
        const b = p.wall.clone().addScaledVector(p.O, p.out + p.width - 0.1).setY(p.y)
        segs[p.seg] = { leg: li, a, b, s: p.s, boxes: geo.boxes[p.seg] ?? [], range: geo.ranges[p.seg] ?? [0, 0], rails: geo.rails[p.seg] ?? [], o: p.O.clone(), wall: p.wall.clone().setY(p.y), mid: p.out + p.width / 2 }
        ids.push(p.seg)
      }
      legIds.push(ids)
    })
    const st = new Stroke(def, geo, segs, legIds)
    const inkMat = makeInkMaterial('stroke-ink:zhandao', st.tex, 141)
    st.ink = new THREE.Mesh(geo.ink, inkMat)
    st.ink.name = 'stroke-ink:zhandao'
    g.scene.add(st.ink)
    const chMat = makeCharcoalMaterial('stroke-charcoal:zhandao', st.tex, pulse, px)
    st.charcoal = new THREE.Mesh(geo.charcoal, chMat)
    st.charcoal.name = 'stroke-charcoal:zhandao'
    st.charcoal.frustumCulled = false
    g.scene.add(st.charcoal)
    const bp = def.blot.pos.clone()
    bp.y = g.world.heightAt(bp.x, bp.z)
    def.blot.pos.copy(bp)
    st.blotMat = makeBlotMaterial('stroke-blot:zhandao', pulse)
    st.blot = new THREE.Mesh(buildBlot((x, z) => g.world.heightAt(x, z), bp, def.blot.r, def.blot.yaw), st.blotMat)
    st.blot.name = 'stroke-blot:zhandao'
    g.scene.add(st.blot)
    g.world.addCollider(geo.collider, undefined, st.tag)
    return st
  }

  function buildBrush(): void {
    restPos.copy(BRUSH_AT)
    restPos.y = g.world.heightAt(restPos.x, restPos.z)
    const { geo, brushAt } = buildBrushRest()
    const mat = makeBrushMaterial('brush-rest')
    // 笔山（连同笔）一个网格；提起来以后换成只有笔山的那一份
    brushRest = new THREE.Mesh(geo, mat)
    brushRest.name = 'brush-rest'
    brushRest.position.copy(restPos)
    brushRest.rotation.y = BRUSH_YAW
    // 地面略斜：顺着坡放平一点，别悬空
    brushRest.position.y -= 0.01
    g.scene.add(brushRest)
    brushRest.updateMatrixWorld(true)
    restBrushWorld.multiplyMatrices(brushRest.matrixWorld, brushAt)
    // 腰上（或手里）的那一支：每帧在画之前按关节摆好
    brushSash = new THREE.Mesh(buildBrushOnly(), mat)
    brushSash.name = 'brush-carried'
    brushSash.frustumCulled = false
    brushSash.matrixAutoUpdate = false
    brushSash.matrixWorldAutoUpdate = false
    brushSash.visible = false
    brushSash.onBeforeRender = () => placeCarried()
    // 笔拿在手里（state.brushDrawn）时腰间这支藏起来——挂在一个空节点下，藏的是节点，不碰它自己的 visible
    sashHolder.add(brushSash)
    g.scene.add(sashHolder)
    sashLocal.compose(SASH_BRUSH.pos, SASH_BRUSH.quat, new THREE.Vector3(1, 1, 1))
    // 一滴墨落在地上（提笔时）
    dropBlot = makeBlotMaterial('brush-drop', { value: 0 })
    dropBlot.uniforms.uSketchFade.value = 0
    const dp = restPos.clone().add(new THREE.Vector3(Math.cos(BRUSH_YAW) * 0.16, 0, -Math.sin(BRUSH_YAW) * 0.16))
    const drop = new THREE.Mesh(buildBlot((x, z) => g.world.heightAt(x, z), dp, 0.05, BRUSH_YAW), dropBlot)
    drop.name = 'brush-drop'
    g.scene.add(drop)
  }

  /** 拿着的笔：腰上，或者提笔时在手里 */
  function placeCarried(): void {
    if (!brushSash) return
    const w = brushPose.hand
    g.player.joint(J.HIPS, jointM)
    const m = brushSash.matrixWorld
    m.multiplyMatrices(jointM, sashLocal)
    if (w > 0) {
      // 手里：笔顺着手的方向；从地上到手、从手到腰，各混一下
      g.player.joint(J.HAND_R, tmpM)
      tmpM.multiply(handLocal)
      blendMatrix(brushPose.fromGround > 0 ? restBrushWorld : m, tmpM, w, m)
    }
  }
  const tmpM = new THREE.Matrix4()
  const handLocal = new THREE.Matrix4().compose(new THREE.Vector3(0, -0.03, 0), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -Math.PI / 2)), new THREE.Vector3(1, 1, 1))
  const _pa = new THREE.Vector3()
  const _pb = new THREE.Vector3()
  const _qa = new THREE.Quaternion()
  const _qb = new THREE.Quaternion()
  const _s = new THREE.Vector3()
  function blendMatrix(a: THREE.Matrix4, b: THREE.Matrix4, t: number, out: THREE.Matrix4): void {
    a.decompose(_pa, _qa, _s)
    b.decompose(_pb, _qb, _s)
    _pa.lerp(_pb, t)
    _qa.slerp(_qb, t)
    out.compose(_pa, _qa, _s.set(1, 1, 1))
  }

  function setBrush(on: boolean): void {
    brush = on
    if (brushSash) brushSash.visible = on || brushPose.hand > 0
    if (brushRest) setRestBrushVisible(!on)
  }
  let restHasBrush = true
  function setRestBrushVisible(v: boolean): void {
    if (!brushRest || restHasBrush === v) return
    restHasBrush = v
    if (!v) {
      // 换成只有笔山的那一份（笔的顶点在后面，截掉）
      const geo = brushRest.geometry as THREE.BufferGeometry
      const restOnly = (geo.userData.restIndexCount as number | undefined) ?? geo.index!.count
      geo.setDrawRange(0, restOnly)
    } else (brushRest.geometry as THREE.BufferGeometry).setDrawRange(0, Infinity)
  }

  // ───────────── 碰撞屏蔽 ─────────────

  function ensureMask(): boolean {
    if (maskReady) return true
    const bvh = g.world.collider
    if (!bvh || !g.world.colliderRange) return false
    const total = bvh.geometry.getAttribute('position').count
    if (!Queries.mask || Queries.mask.length < total) {
      const m = new Uint8Array(total)
      if (Queries.mask) m.set(Queries.mask.subarray(0, Math.min(total, Queries.mask.length)))
      Queries.mask = m
    }
    for (const st of strokes) {
      const r = g.world.colliderRange(st.tag)
      if (!r) continue
      st.base = r[0]
      for (let i = 0; i < st.segs.length; i++) setMask(st, i, !!st.solid[i])
    }
    maskReady = true
    return true
  }

  /** 第 i 段：on = 实（踏板 0、栏杆 2），否则全屏蔽（1） */
  function setMask(st: Stroke, i: number, on: boolean): void {
    const m = Queries.mask
    if (!m || st.base < 0) return
    const sg = st.segs[i]
    // 实了：踏板 3（走着时只当脚下的地），栏杆 2（只拦身子）；没实：1（当它不存在）
    m.fill(on ? 3 : 1, st.base + sg.range[0], st.base + sg.range[1])
    if (on) for (const [a, b] of sg.rails) m.fill(2, st.base + a, st.base + b)
    Queries.bumpMask(sg.a.x, sg.a.z)
  }

  /**
   * 胶囊（脚在 p）和第 i 段的碰撞盒还重叠吗。走着的时候只看膝盖以上（膝下的一级台阶控制器自己迈得上去，
   * 这一块该实就实，人顺势踏上去）；爬着的时候看整个身子。
   */
  function overlapsPlayer(st: Stroke, i: number, p: THREE.Vector3, walking: boolean): boolean {
    const r = 0.32 + 0.04
    const y0 = p.y + (walking ? 0.42 : 0) + r
    const y1 = p.y + 1.62 - r
    for (const b of st.segs[i].boxes) {
      // 粗筛：盒心离胶囊轴太远
      const dx = b.c.x - p.x
      const dz = b.c.z - p.z
      const reach = b.h.x + b.h.y + b.h.z + r + 1
      if (dx * dx + dz * dz > reach * reach) continue
      for (let k = 0; k <= 5; k++) {
        tmp2.set(p.x, y0 + ((y1 - y0) * k) / 5, p.z)
        if (distBox(tmp2, b) < r) return true
      }
    }
    return false
  }

  // ───────────── 上墨 ─────────────

  function inkSeg(st: Stroke, i: number, how: 'walk' | 'shoubi' | 'load'): void {
    if (st.isInked(i)) return
    st.inkT[i] = how === 'load' ? -1e4 : g.time
    st.byShoubi[i] = how === 'shoubi' ? 1 : 0
    st.tex.needsUpdate = true
    st.inkedCount++
    if (how === 'load') {
      st.solid[i] = 1
      setMask(st, i, true)
      return
    }
    st.pending.push(i)
    g.events.emit('stroke:ink', { id: st.def.id, seg: i })
    dbgEvents.push({ name: 'stroke:ink', id: st.def.id, seg: i, t: g.time })
    persist(st)
    // 声音：一笔一声，越高越亮；每五块一声泛音，爬着爬着是一串慢慢往上走的音
    const seg = st.segs[i]
    const h = clamp((seg.a.y - st.yMin) / Math.max(1, st.yMax - st.yMin), 0, 1)
    const at = tmp.copy(seg.a).lerp(seg.b, 0.5)
    if (how === 'walk' || i % 3 === 0) g.audio?.play('brush', { pos: at.clone(), pitch: 0.82 + 0.42 * h, volume: how === 'walk' ? 0.55 : 0.32 })
    if (how === 'walk') {
      inkCount++
      if (inkCount % 5 === 0) g.audio?.play('harmonic', { pos: at.clone(), pitch: 0.9 + 0.3 * h, volume: 0.42 })
      if (inkCount % 13 === 7) g.audio?.play('ink.drop', { pos: at.clone(), volume: 0.3 })
    }
    if (st.blotMat.uniforms.uInk.value >= NOT_INKED && i === 0) st.blotMat.uniforms.uInk.value = g.time
  }

  function startBlotIfAny(st: Stroke, loaded: boolean): void {
    if (st.inkedCount > 0) st.blotMat.uniforms.uInk.value = loaded ? -1e4 : g.time
  }

  /** 爬着（飞着）经过：离脚近的板上墨 */
  function detect(st: Stroke): void {
    const s = g.player.state
    if (st.def.kind !== 'climb') return
    if (s.move !== 'climb' && s.move !== 'mantle') return
    const p = s.position
    for (let i = 0; i < st.segs.length; i++) {
      if (st.isInked(i)) continue
      const sg = st.segs[i]
      // 粗筛
      if (Math.abs(sg.a.y - p.y) > INK_REACH + 0.5) continue
      if (distSeg(p, sg.a, sg.b) < INK_REACH) {
        inkSeg(st, i, 'walk')
        // 顺着走向把邻近的一小截也带上
        const ids = st.legs[sg.leg]
        const k = ids.indexOf(i)
        for (const dk of [-2, -1, 1, 2]) {
          const j = ids[k + dk]
          if (j === undefined || st.isInked(j)) continue
          if (Math.abs(st.segs[j].s - sg.s) <= INK_ALONG) inkSeg(st, j, 'walk')
        }
      }
    }
  }

  /** 补到八成五、人到了这一段的尽头：剩下的自己补齐（自下而上，一块接一块） */
  function checkShoubi(st: Stroke): void {
    const p = g.player.state.position
    for (let l = 0; l < st.legs.length; l++) {
      const ids = st.legs[l]
      if (st.queue.some((q) => st.segs[q.seg].leg === l)) continue
      const frac = st.legFrac(l)
      if (frac >= 1 || frac < SHOUBI_FRAC) continue
      const end = st.segs[ids[ids.length - 1]]
      tmp.copy(end.a).lerp(end.b, 0.4)
      if (p.distanceTo(tmp) > 2.6) continue
      let k = 0
      for (const i of ids) {
        if (st.isInked(i)) continue
        st.queue.push({ seg: i, at: g.time + k * SHOUBI_STEP })
        k++
      }
      g.audio?.play('brush', { pos: tmp.clone(), pitch: 1.15, volume: 0.6 })
    }
    for (let q = st.queue.length - 1; q >= 0; q--) {
      if (st.queue[q].at > g.time) continue
      inkSeg(st, st.queue[q].seg, 'shoubi')
      st.queue.splice(q, 1)
    }
  }

  /**
   * 上了墨、人也不在里面了：变实。
   * 爬着的时候，还高过脚、又就在人跟前的（往上爬时前头那几块）先不实：板该在人脚下长出来，而不是迎面挡住人。
   */
  function settle(st: Stroke): void {
    if (!st.pending.length) return
    const p = g.player.state.position
    const m = g.player.state.move
    const onWall = m === 'climb' || m === 'mantle'
    for (let k = st.pending.length - 1; k >= 0; k--) {
      const i = st.pending[k]
      const sg = st.segs[i]
      if (onWall && sg.a.y > p.y + 0.05 && distSegXZ(p, sg.a, sg.b) < 2.0) continue
      if (overlapsPlayer(st, i, p, m === 'ground' || m === 'still')) continue
      st.solid[i] = 1
      setMask(st, i, true)
      st.pending.splice(k, 1)
    }
  }

  function checkDone(st: Stroke): void {
    if (st.done || st.inkedCount < st.segs.length) return
    st.done = true
    st.showPending = true
    persist(st)
    g.save.commit()
    g.events.emit('stroke:done', { id: st.def.id })
    dbgEvents.push({ name: 'stroke:done', id: st.def.id, t: g.time })
  }

  // ───────────── 过场 ─────────────

  /** 画完了：镜头拉开看一眼整条，题一句 */
  function doneScene(st: Stroke): Scene {
    const c = new Cues()
    let finished = false
    const vw = st.def.view
    c.at(0, () => {
      g.player.rig.override({ pos: vw.pos.clone(), target: vw.target.clone(), fov: vw.fov }, 2.4)
      g.audio?.play('harmonic', { volume: 0.6, pitch: 1 })
    })
    c.at(1.5, () => ui?.inscribe(st.def.line, 2.6))
    c.at(4.4, () => g.player.rig.override(null, 2.2))
    c.at(4.6, () => ui?.place(st.def.place), true)
    c.at(5.0, () => {
      finished = true
      ui?.map.invalidate()
    }, true)
    return {
      name: `stroke:${st.def.id}`,
      skippable: true,
      update(dt) {
        c.update(dt)
        return finished
      },
      finish() {
        if (finished) return
        ui?.inscribeStop()
        c.flushMust()
      },
    }
  }

  function tryShow(): void {
    const ia = g.interact
    if (!ia || ia.busy) return
    const s = g.player.state
    if (!s.control || (s.move !== 'ground' && s.move !== 'still') || g.paused) return
    for (const st of strokes) {
      if (!st.showPending) continue
      st.showPending = false
      const sc = doneScene(st)
      played.push(sc.name)
      sceneName = sc.name
      void ia.play(sc).then(() => (sceneName = ''))
      return
    }
  }

  // ───────────── 提笔 ─────────────

  function liftScene(): Scene {
    const c = new Cues()
    let finished = false
    const s = g.player.state
    const from = s.position.clone()
    // 走到笔前面一点（离笔山 0.55 米，正对着它）
    const dir = tmp.copy(restPos).sub(from).setY(0)
    const dist = dir.length()
    if (dist > 1e-3) dir.multiplyScalar(1 / dist)
    else dir.set(0, 0, -1)
    const stand = restPos.clone().addScaledVector(dir, -0.55)
    stand.y = g.world.heightAt(stand.x, stand.z)
    const yaw1 = Math.atan2(-dir.x, -dir.z)
    const yaw0 = s.yaw
    // 整场不过 5 秒：走过去最多 0.9 秒（够得着的最远处 2.4 米，快步）
    const walk = clamp(Math.max(0, dist - 0.55) / 1.6, 0.25, 0.9)
    const pose = { pos: from.clone(), yaw: yaw0, move: 'still' as const }
    let t = 0
    const T_LIFT = walk + 1.7
    c.at(0, () => {
      g.player.carry(pose)
      brushPose.start(walk, Math.max(0, dist - 0.55))
      g.audio?.play('brush', { pos: restPos.clone(), volume: 0.4, pitch: 0.9 })
    })
    c.at(walk + 0.62, () => {
      // 从笔山上拿起来：笔离开笔山，到了手里
      setRestBrushVisible(false)
      if (brushSash) brushSash.visible = true
    })
    c.at(walk + 0.78, () => {
      // 笔尖落下一滴
      if (dropBlot) {
        dropBlot.uniforms.uInk.value = g.time
        dropBlot.uniforms.uSketchFade.value = 1
      }
      g.audio?.play('ink.drop', { pos: restPos.clone(), volume: 0.8 })
    })
    c.at(T_LIFT - 0.2, () => {
      g.audio?.play('brush', { pos: from.clone(), volume: 0.35, pitch: 1.2 })
    })
    c.at(T_LIFT, () => {
      // 插进腰带了：笔归旅人
      setBrush(true)
      save().brush = true
      g.save.commit()
      g.events.emit('brush:take', {})
      g.player.carry(null)
      g.player.rig.override({ pos: LIGHTBOX_VIEW.pos.clone(), target: LIGHTBOX_VIEW.target.clone(), fov: LIGHTBOX_VIEW.fov }, 1.5)
    }, true)
    c.at(T_LIFT + 0.5, () => g.audio?.play('harmonic', { volume: 0.55, pitch: 1.0 }))
    c.at(T_LIFT + 0.9, () => ui?.inscribe('笔还是湿的。', 1.4))
    c.at(T_LIFT + 2.1, () => g.player.rig.override(null, 1.6))
    c.at(T_LIFT + 2.3, () => (finished = true), true)
    const ease = (a: number, b: number, k: number) => a + (b - a) * smoothstep(0, 1, k)
    return {
      name: 'liftBrush',
      skippable: true,
      update(dt) {
        t += dt
        // 走过去、转过身
        const k = t / walk
        pose.pos.lerpVectors(from, stand, smoothstep(0, 1, k))
        pose.pos.y = g.world.heightAt(pose.pos.x, pose.pos.z)
        let dy = yaw1 - yaw0
        while (dy > Math.PI) dy -= Math.PI * 2
        while (dy < -Math.PI) dy += Math.PI * 2
        pose.yaw = ease(yaw0, yaw0 + dy, Math.min(1, t / Math.max(0.35, walk * 0.8)))
        // 灯箱：拿起笔以后，满卷的炭稿亮一下
        const lt = t - T_LIFT - 0.3
        pulse.value = lt <= 0 ? 0 : smoothstep(0, 0.5, lt) * (1 - smoothstep(1.2, 2.0, lt))
        c.update(dt)
        return finished
      },
      finish() {
        if (finished) return
        ui?.inscribeStop()
        c.flushMust()
        brushPose.stop()
        pulse.value = 0
        if (g.player.carrying) g.player.carry(null)
      },
    }
  }

  // ───────────── 存档 ─────────────

  function load(): void {
    const d = save()
    // 老存档（开场已经看过、却没有 brush 这一项）：笔已经在身上
    if (d.brush === undefined) {
      if (d.introDone) d.brush = true
      else d.brush = false
      g.save.commit()
    }
    setBrush(!!d.brush)
    for (const st of strokes) {
      for (const i of st.decode(d.strokes?.[st.def.id])) inkSeg(st, i, 'load')
      startBlotIfAny(st, true)
      if (st.inkedCount >= st.segs.length) st.done = true
    }
  }

  // ───────────── 调试 ─────────────

  const debug: StrokesDebug = {
    brush: () => brush,
    glow: () => pulse.value,
    giveBrush(on = true) {
      setBrush(on)
      save().brush = on
    },
    info(id) {
      return strokes
        .filter((s) => !id || s.def.id === id)
        .map((st) => ({
          id: st.def.id,
          segs: st.segs.length,
          inked: st.inkedCount,
          solid: st.solid.reduce((a, b) => a + b, 0),
          done: st.done,
          legs: st.legs.map((ids, l) => {
            const f = st.segs[ids[0]]
            const e = st.segs[ids[ids.length - 1]]
            const mid = (q: Seg) => q.a.clone().lerp(q.b, 0.5).toArray().map((v) => Math.round(v * 100) / 100)
            return { n: ids.length, frac: st.legFrac(l), shoubi: ids.reduce((a, i) => a + st.byShoubi[i], 0), first: mid(f), last: mid(e) }
          }),
        }))
    },
    seg(id, i) {
      const st = byId.get(id)
      const q = st?.segs[i]
      if (!st || !q) return null
      const c = q.a.clone().lerp(q.b, 0.5)
      const vr: [number, number] = [st.base + q.range[0], st.base + q.range[1]]
      return { pos: [c.x, c.y, c.z], inked: st.isInked(i), solid: !!st.solid[i], leg: q.leg, verts: vr }
    },
    collide(id, from, to, on) {
      const st = byId.get(id)
      if (!st) return
      for (let i = from; i <= Math.min(to, st.segs.length - 1); i++) setMask(st, i, on)
    },
    ink(id, from = 0, to, how = 'shoubi', quiet = false) {
      const st = byId.get(id)
      if (!st) return
      ensureMask()
      const end = Math.min(st.segs.length, to ?? st.segs.length)
      for (let i = from; i < end; i++) inkSeg(st, i, how)
      if (how === 'load') {
        startBlotIfAny(st, true)
        persist(st)
      }
      if (quiet && st.inkedCount >= st.segs.length) {
        st.done = true
        st.showPending = false
      }
    },
    reset(id) {
      for (const st of strokes) {
        if (id && st.def.id !== id) continue
        st.inkT.fill(NOT_INKED)
        st.tex.needsUpdate = true
        st.solid.fill(0)
        st.byShoubi.fill(0)
        st.pending.length = 0
        st.queue.length = 0
        st.inkedCount = 0
        st.done = false
        st.showPending = false
        st.blotMat.uniforms.uInk.value = NOT_INKED
        for (let i = 0; i < st.segs.length; i++) setMask(st, i, false)
        persist(st)
      }
    },
    planks(id) {
      const st = byId.get(id)
      if (!st) return []
      return st.segs.map((q, i) => {
        const c = q.a.clone().lerp(q.b, 0.5)
        const r = (v: number) => Math.round(v * 1000) / 1000
        return [r(c.x), r(c.y), r(c.z), r(q.o.x), r(q.o.z), r(q.wall.x), r(q.wall.z), q.leg, st.isInked(i) ? 1 : 0, st.solid[i], r(q.mid)]
      })
    },
    pulse(v) {
      pulse.value = v
    },
    scene: () => sceneName,
    played,
    events: dbgEvents,
  }

  return {
    name: 'strokes',
    init() {
      ui = isUiExt(g.ui) ? g.ui : null
      const z = buildZhandao()
      strokes.push(z)
      byId.set(z.def.id, z)
      buildBrush()
      // 长卷上也补上这一笔：上了墨的板，相邻的连成一道细线（地图那边每次重画墨迹层时调用）
      setMapStrokes((ctx, saved, toPaint) => {
        for (const st of strokes) {
          const inked = new Set(st.decode(saved[st.def.id]))
          if (!inked.size) continue
          ctx.lineWidth = 1.3
          for (const ids of st.legs) {
            let prev: { x: number; y: number } | null = null
            for (const i of ids) {
              if (!inked.has(i)) {
                prev = null
                continue
              }
              const q = st.segs[i]
              const p = toPaint((q.a.x + q.b.x) / 2, (q.a.y + q.b.y) / 2, (q.a.z + q.b.z) / 2)
              if (prev) {
                ctx.beginPath()
                ctx.moveTo(prev.x, prev.y)
                ctx.lineTo(p.x, p.y)
                ctx.stroke()
              }
              prev = { x: p.x, y: p.y }
            }
          }
        }
      })
      const lb = (window as unknown as { __lb?: Record<string, unknown> }).__lb
      if (lb) lb.strokes = debug
    },
    fixedUpdate() {
      if (!ensureMask()) return
      for (const st of strokes) settle(st)
    },
    update(dt) {
      sashHolder.visible = !g.player.state.brushDrawn
      if (!ui && isUiExt(g.ui)) {
        ui = g.ui
      }
      if (!maskReady) {
        if (!ensureMask()) return
      }
      if (!loaded) {
        loaded = true
        load()
        registerBrush()
      }
      const s = g.player.state
      const live = s.control && !g.paused && !(g.interact?.busy ?? false)
      for (const st of strokes) {
        if (live && brush && !st.done) detect(st)
        if (!st.done) checkShoubi(st)
        checkDone(st)
        // 没拿笔却来起笔：轻轻说一句（一次）
        if (live && !brush && !whispered && st.def.kind === 'climb') {
          const near = s.position.distanceTo(st.def.blot.pos) < 3.2 || ((s.move === 'climb' || s.move === 'mantle') && nearAny(st, s.position, 2.2))
          if (near) {
            whispered = true
            played.push('whisper:笔在卷首')
            ui?.whisper('笔在卷首。', 4)
          }
        }
      }
      if (live) tryShow()
      // 炭线最细不细过一个多像素
      const h = g.renderer.domElement.height || 1
      px.value = (2 * Math.tan(((g.camera.fov * Math.PI) / 180) / 2)) / h
      void dt
    },
  }

  function nearAny(st: Stroke, p: THREE.Vector3, r: number): boolean {
    for (const sg of st.segs) if (Math.abs(sg.a.y - p.y) < r && distSeg(p, sg.a, sg.b) < r) return true
    return false
  }

  function registerBrush(): void {
    // 主角在碰撞体之后才建：叠加姿势到这时才挂得上
    g.player.overlay('brush', brushOverlay(brushPose))
    const it: Interactable = {
      id: 'brush',
      pos: restPos,
      radius: BRUSH_REACH,
      label: '提笔',
      when: () => !brush,
      act: () => {
        if (brush || !g.interact) return
        sceneName = 'liftBrush'
        played.push('liftBrush')
        void g.interact.play(liftScene()).then((how) => {
          sceneName = ''
          if (how === 'refused') return
        })
      },
    }
    g.interact?.add(it)
  }
}
