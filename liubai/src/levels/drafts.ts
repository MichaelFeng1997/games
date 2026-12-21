// 稿院：炭稿几何、分段上墨、“一处一稿”的互斥、定稿。系统 'drafts'。
//
// 点子：画师在竹里馆一带给稿院起了整座炭稿。炭稿踩不住、挡不住；你怎么走过一处，它就落成什么：
//   爬过的成墙、牌坊、晒架（climb：顶着炭稿的面往上爬的那一下，它就实了，手抓得住）；
//   飞过的成廊（glide：撑伞从它上方飞过）；
//   重笔顺界线劈过的成门（cleave：combat:swing 里的 heavy.*，横劈对横的门楣，竖劈对竖的门缝）；
//   坠击砸中的成台（plunge：combat:plunge 落在它的地盘里；人随着台子被托上台面）。
// 两稿叠在一处（院门的石牌坊和柴门），落了一稿，另一稿褪成灰痕，再也落不成。
//
// 实现：一个 Kit 攒出全稿院的墨网格、炭稿网格、碰撞体（tag 'drafts'），按“段”对齐（见 draft-kit.ts）。
// 段的实与虚用 Queries.mask（同 game/strokes.ts）：没落成 = 1（当它不存在），落成 = 0（实），栏杆 = 2。
// 落成的段要等人不压着它了才变实（settle），免得把人挤出去。
// 存档：save.strokes['gaoyuan:<piece>']，strokes.ts 的十六进制编码（每字符 4 段，第 i 段是第 i>>2 个字符的第 i&3 位）。
// 定稿发 'draft:fix' { id: 'gaoyuan:<piece>', variant, how }。
//
// 另外这里建：砚堂（歇处③，Boss 门口）、画室的题壁、画案（色标起稿），以及两处坐处
// （往 game/seats.ts 导出的 SEATS 里推两条：drafts 排在 seats 之前，seats.init 时就在了）。

import * as THREE from 'three'
import { debugExt } from '../core/debug-ext'
import { OUTLINE_GROUP, type Game, type System } from '../core/types'
import { Cues, type Scene } from '../game/scene'
import { SEATS, type SeatDef } from '../game/seats'
import { Queries } from '../player/controller'
import { NOT_INKED, type SegBox } from '../props/sketch'
import { isUiExt, type UiExt } from '../ui/index'
import {
  D_BAMBOO,
  D_DARK,
  D_PAPER,
  D_PLANK,
  D_POST,
  D_STONE,
  D_TILE,
  D_TIMBER,
  D_UNDER,
  D_WALL,
  F_EAVE,
  F_GLYPH,
  F_LATTICE,
  F_SCROLL,
  F_SKETCH,
  Frame,
  Kit,
  UP,
  distBox,
  makeDraftCharcoalMaterial,
  makeDraftInkMaterial,
  makeDraftTimes,
} from './draft-kit'
import { GAOYUAN, type XZ } from './nanlu/layout'

type How = 'climb' | 'glide' | 'cleave' | 'plunge'

/** 爬：一块能爬的面（中心、朝外的法线、沿面的水平方向、半宽、上下沿） */
interface ClimbFace {
  c: THREE.Vector3
  n: THREE.Vector3
  u: THREE.Vector3
  hu: number
  y0: number
  y1: number
}

/** 飞：一段的“脊线”（两端，y 是屋脊高）与这一段地面的高 */
interface GlideSpan {
  seg: number
  a: THREE.Vector3
  b: THREE.Vector3
  floor: number
}

interface Piece {
  /** 'paifang' 之类；存档键 'gaoyuan:' + id */
  id: string
  name: string
  how: How
  segs: number[]
  /** 一处一稿：同一组里只能落一稿 */
  excl?: string
  faces: ClimbFace[]
  spans: GlideSpan[]
  /** 劈：界线两端；'h' = 横（横劈），'v' = 竖（竖劈） */
  line?: { a: THREE.Vector3; b: THREE.Vector3; dir: 'h' | 'v' }
  /** 坠：地盘（中心、两根水平轴、半尺寸）与台面高 */
  pad?: { c: THREE.Vector3; u: THREE.Vector3; v: THREE.Vector3; hu: number; hv: number; top: number }
  state: 'charcoal' | 'inked' | 'faded'
  /** 落成的那一刻（游戏时刻） */
  t: number
}

interface SegRec {
  piece: Piece | null
  range: [number, number]
  rails: [number, number][]
  boxes: SegBox[]
  center: THREE.Vector3
  inked: boolean
  solid: boolean
  /** 什么时候起可以变实（上墨的那一笔到了） */
  solidAt: number
  /** 这一段最高处（碰撞盒的顶） */
  top: number
}

/** 上墨的浪：每米晚这么多秒 */
const WAVE = 1 / 14
/** 爬：离面多近、往面里推多少算“顶上去了” */
const CLIMB_REACH = 0.32 + 0.5
/** 飞：离脊线多远（水平）、高出屋脊多少以内算飞过（下限是这一段的地面上 0.6 米） */
const GLIDE_REACH = 3.2
const GLIDE_ABOVE = 18
/** 飞：人还在半空时，离落成的段这么远（米）它才变实 */
const GLIDE_CLEAR = 2.6
/** 劈：笔锋够得着的远近 */
const CLEAVE_REACH = 3.1

export interface DraftsDebug {
  pieces(): { id: string; how: How; state: string; segs: number; inked: number; solid: number; excl?: string }[]
  fix(id: string, how?: How): boolean
  reset(id?: string): void
  /** 一个能触发这一稿的位置提示（测试用）：爬 = 面前一步；飞 = 脊线上方；劈 = 站处与朝向；坠 = 地盘中心 */
  hint(id: string, face?: number): { pos: [number, number, number]; yaw: number; face?: [number, number, number] } | null
  seg(i: number): { piece: string; inked: boolean; solid: boolean; mask: number } | null
  events: { name: string; id: string; how?: string; t: number }[]
  /** 砚堂、画室一些点（测试、坐处用） */
  spots: Record<string, [number, number, number]>
}

export default function createDrafts(g: Game): System {
  const kit = new Kit()
  const pieces: Piece[] = []
  const byId = new Map<string, Piece>()
  let segs: SegRec[] = []
  let times: { tex: THREE.DataTexture; data: Float32Array } | null = null
  let base = -1
  let maskReady = false
  let ui: UiExt | null = null
  const pulse = { value: 0 }
  const px = { value: 0.001 }
  let pulseT = -1
  const events: DraftsDebug['events'] = []
  const spots: Record<string, [number, number, number]> = {}
  const tmp = new THREE.Vector3()
  const tmp2 = new THREE.Vector3()
  /** 永久的（画师已经画完的）段 */
  const permanent: number[] = []
  let gateWhispered = false
  let wallWhispered = false

  const H = (x: number, z: number) => g.world.heightAt(x, z)
  const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
  /** 一块地盘里地面的最低、最高 */
  function groundRange(fr: Frame, x0: number, x1: number, z0: number, z1: number): [number, number] {
    let lo = Infinity
    let hi = -Infinity
    for (let i = 0; i <= 6; i++) {
      for (let j = 0; j <= 6; j++) {
        fr.at(x0 + ((x1 - x0) * i) / 6, 0, z0 + ((z1 - z0) * j) / 6, tmp)
        const h = H(tmp.x, tmp.z)
        lo = Math.min(lo, h)
        hi = Math.max(hi, h)
      }
    }
    return [lo, hi]
  }

  function newPiece(id: string, name: string, how: How, excl?: string): Piece {
    const p: Piece = { id, name, how, segs: [], excl, faces: [], spans: [], state: 'charcoal', t: 0 }
    pieces.push(p)
    byId.set(id, p)
    return p
  }
  /** 给 piece 开一段 */
  function pseg(p: Piece | null): number {
    const s = kit.seg()
    if (p) p.segs.push(s)
    else permanent.push(s)
    return s
  }
  function face(p: Piece, c: THREE.Vector3, n: THREE.Vector3, hu: number, y0: number, y1: number): void {
    const nn = n.clone().setY(0).normalize()
    p.faces.push({ c: c.clone(), n: nn, u: new THREE.Vector3(-nn.z, 0, nn.x), hu, y0, y1 })
  }
  /** 一个盒子四面都能爬 */
  function boxFaces(p: Piece, fr: Frame, x: number, z: number, hx: number, hz: number, y0: number, y1: number): void {
    face(p, fr.at(x + hx, 0, z), fr.r, hz, y0, y1)
    face(p, fr.at(x - hx, 0, z), fr.r.clone().negate(), hz, y0, y1)
    face(p, fr.at(x, 0, z + hz), fr.f, hx, y0, y1)
    face(p, fr.at(x, 0, z - hz), fr.f.clone().negate(), hx, y0, y1)
  }

  // ───────────────────────────── 院门 ─────────────────────────────

  function buildGate(): void {
    const { at, yaw, base: bs } = GAOYUAN.gate
    const fr = Frame.yaw(at[0], at[1], yaw)
    const [lo, hi] = groundRange(fr, -bs.w / 2, bs.w / 2, -bs.d / 2, bs.d / 2)
    const top = hi + 0.3
    spots.gateTop = [at[0], top, at[1]]
    // 台基（画师画完了的）：石，三级台阶在背面（朝回望平台）
    pseg(null)
    kit.fbox(fr, 0, (top + lo - 0.6) / 2, 0, bs.w / 2, (top - lo + 0.6) / 2, bs.d / 2, D_STONE, { sketch: 'none' })
    for (let k = 0; k < 3; k++) {
      const sy = top - 0.1 - k * 0.1
      kit.fbox(fr, 0, (sy + lo - 0.6) / 2 - 0.05, -bs.d / 2 - 0.35 - k * 0.38, 1.6, (sy - lo + 0.5) / 2, 0.2, D_STONE, { sketch: 'none' })
    }

    // ── 石牌坊（爬）：冲天式。两根方柱一直冲出额枋（柱面上没有挑出去的东西，一路爬得到顶），
    //    两道额枋夹一块字板，额枋上一座小楼（檐不出柱外）；柱顶、楼脊都站得住 ──
    const pf = newPiece('paifang', '石牌坊', 'climb', 'gate')
    const postH = 5.6
    const pw = 0.28
    for (const sx of [-1, 1]) {
      pseg(pf)
      const x = sx * 2.25
      kit.post(fr.at(x, top, 0), postH, pw, D_STONE, fr)
      // 柱头收一点（比柱子窄，不挡手）
      kit.fbox(fr, x, top + postH + 0.12, 0, 0.22, 0.12, 0.22, D_STONE, { sw: 0.026 })
      // 抱鼓石：只夹在前后（比柱子窄，左右两面照样爬）
      for (const sz of [-1, 1]) kit.fbox(fr, x, top + 0.42, sz * 0.62, 0.2, 0.42, 0.34, D_STONE, { sw: 0.026 })
      boxFaces(pf, fr, x, 0, pw, pw, top - 0.3, top + postH)
    }
    pseg(pf)
    const ly = top + 4.3
    const inner = 2.25 - pw
    kit.fbox(fr, 0, ly - 0.55, 0, inner, 0.2, 0.2, D_STONE)
    kit.fbox(fr, 0, ly + 0.25, 0, inner, 0.2, 0.22, D_STONE)
    // 字板（额）
    for (const sz of [-1, 1]) kit.fbox(fr, 0, ly - 0.15, sz * 0.13, 0.62, 0.2, 0.025, D_PAPER, { flag: F_GLYPH, col: 'none', sketch: 'outline' })
    kit.fbox(fr, 0, ly - 0.15, 0, inner, 0.2, 0.1, D_STONE, { sketch: 'none' })
    for (const sz of [-1, 1]) face(pf, fr.at(0, 0, sz * 0.22), sz > 0 ? fr.f : fr.f.clone().negate(), inner, ly - 0.75, ly + 0.45)
    // 小楼：两坡，檐只在两柱之间挑出（不出柱外，柱子从它两头穿出去）
    const eave = ly + 0.5
    const ridge = ly + 1.05
    for (const sz of [-1, 1]) kit.slab(fr.at(0, ridge, 0), fr.at(0, eave, sz * 0.78), fr.r, inner - 0.08, 0.12, D_TILE, { flag: F_EAVE })
    kit.fbox(fr, 0, ridge + 0.06, 0, inner - 0.05, 0.08, 0.2, D_TILE)
    spots.archTop = fr.at(0, ridge + 0.14, 0).toArray() as [number, number, number]

    // ── 柴门（劈）：两根细柱、门楣、两扇门板（落成后朝里开），两边一截竹篱 ──
    const cm = newPiece('chaimen', '柴门', 'cleave', 'gate')
    pseg(cm)
    for (const sx of [-1, 1]) kit.post(fr.at(sx * 1.55, top, 0.0), 2.75, 0.085, D_TIMBER, fr)
    const lintelY = top + 2.5
    kit.fbox(fr, 0, lintelY, 0, 1.8, 0.08, 0.09, D_TIMBER)
    cm.line = { a: fr.at(-1.8, lintelY, 0), b: fr.at(1.8, lintelY, 0), dir: 'h' }
    pseg(cm)
    // 门板：墨里是开着的（朝前院转开 75°）；炭稿里是关着的
    for (const sx of [-1, 1]) {
      const hinge = fr.at(sx * 1.45, 0, 0.05)
      const open = 1.3
      const d = fr.r.clone().multiplyScalar(-sx * Math.cos(open)).addScaledVector(fr.f, Math.sin(open))
      const mid = hinge.clone().addScaledVector(d, 0.71)
      const az = new THREE.Vector3().crossVectors(d, UP).normalize()
      kit.box(mid.setY(top + 1.12), d, UP, az, 0.7, 1.02, 0.03, D_PLANK, { sketch: 'none' })
      const c0 = fr.at(sx * 0.74, top + 1.12, 0.05)
      const [ax, ay, az2] = fr.axes
      const P = (x: number, y: number) => c0.clone().addScaledVector(ax, x).addScaledVector(ay, y)
      kit.line([P(-0.7, -1.02), P(0.7, -1.02), P(0.7, 1.02), P(-0.7, 1.02), P(-0.7, -1.02)], 0.03, 0.8)
      for (let k = -2; k <= 2; k++) kit.line([P(k * 0.28, -0.98), P(k * 0.28, 0.98)], 0.022, 0.5)
      void az2
    }
    // 竹篱：门两边各一截（篱片实，竹竿细）
    pseg(cm)
    for (const sx of [-1, 1]) {
      kit.fbox(fr, sx * 3.0, top + 0.8, 0.0, 1.35, 0.8, 0.04, D_BAMBOO, { sketch: 'outline', sw: 0.026 })
      for (let k = 0; k <= 4; k++) kit.post(fr.at(sx * (1.75 + k * 0.62), top, 0.0), 1.75, 0.045, D_BAMBOO, fr, { sketch: 'none' })
    }
  }

  // ───────────────────────────── 爬山廊（飞） ─────────────────────────────

  function buildCorridor(): void {
    const { from, to } = GAOYUAN.corridor
    const gate = GAOYUAN.gate
    const top = spots.gateTop[1]
    const p0 = v3(from[0], top - 0.05, from[1])
    const p1 = v3(to[0], H(to[0], to[1]) + 0.12, to[1])
    const dir = p1.clone().sub(p0).setY(0)
    const len = dir.length()
    dir.normalize()
    const fr = new Frame(p0.x, p0.z, dir.x, dir.z)
    const pc = newPiece('huilang', '爬山廊', 'glide')
    const bays = 7
    const bl = len / bays
    const hw = 1.25
    const yAt = (z: number) => p0.y + ((p1.y - p0.y) * z) / len
    void gate
    for (let i = 0; i < bays; i++) {
      const s = pseg(pc)
      const z0 = i * bl
      const z1 = (i + 1) * bl
      const y0 = yAt(z0)
      const y1 = yAt(z1)
      // 地面：一道斜的石坡（画上去是一级级台阶）
      kit.slab(fr.at(0, y0, z0), fr.at(0, y1, z1), fr.r, hw + 0.15, 0.35, D_STONE, { sketch: 'outline' })
      for (let k = 1; k < 4; k++) {
        const zz = z0 + (bl * k) / 4
        kit.line([fr.at(-hw, yAt(zz) + 0.02, zz), fr.at(hw, yAt(zz) + 0.02, zz)], 0.022, 0.45)
      }
      // 柱：每一间的下沿两根
      const rh = 2.55
      for (const sx of [-1, 1]) kit.post(fr.at(sx * hw, Math.min(y0, y1) - 0.2, z1 - 0.05), rh + Math.abs(y1 - y0) * 0.5 + 0.2, 0.08, D_POST, fr)
      if (i === 0) for (const sx of [-1, 1]) kit.post(fr.at(sx * hw, y0 - 0.2, z0 + 0.05), rh + 0.2, 0.08, D_POST, fr)
      // 美人靠：两边矮栏（只拦身子）
      for (const sx of [-1, 1]) kit.beam(fr.at(sx * hw, y0 + 0.5, z0), fr.at(sx * hw, y1 + 0.5, z1), 0.1, 0.12, D_TIMBER, { col: 'rail', sketch: 'outline', sw: 0.024 })
      // 屋面：一间一间往下跌的两坡顶
      const ry = Math.max(y0, y1) + rh + 0.75
      const ey = ry - 0.75
      for (const sx of [-1, 1]) {
        kit.slab(fr.at(0, ry, (z0 + z1) / 2), fr.at(sx * (hw + 0.55), ey, (z0 + z1) / 2), fr.f, bl / 2 + 0.12, 0.12, D_TILE, { flag: F_EAVE, sketch: 'edges' })
      }
      kit.fbox(fr, 0, ry, (z0 + z1) / 2, 0.12, 0.08, bl / 2 + 0.12, D_TILE, { sketch: 'none' })
      kit.fbox(fr, 0, ey + 0.05, (z0 + z1) / 2, hw + 0.05, 0.05, bl / 2, D_UNDER, { col: 'none', sketch: 'none' })
      pc.spans.push({ seg: s, a: fr.at(0, ry, z0), b: fr.at(0, ry, z1), floor: Math.min(y0, y1) })
    }
    spots.corridorTop = fr.at(0, yAt(0.6), 0.6).toArray() as [number, number, number]
    spots.corridorFoot = fr.at(0, yAt(len - 0.6), len - 0.6).toArray() as [number, number, number]
  }

  // ───────────────────────────── 前院：院墙（爬）、石台（坠） ─────────────────────────────

  /** 一道院墙：从 a 到 b（世界 xz），按地势分成几段，墙头一层瓦（能走） */
  function wallRun(p: Piece | null, a: XZ, b: XZ, height: number, opts: { maxSec?: number; endTop?: number; thick?: number } = {}): void {
    const A = v3(a[0], 0, a[1])
    const B = v3(b[0], 0, b[1])
    const d = B.clone().sub(A)
    const len = d.length()
    d.normalize()
    const fr = new Frame(A.x, A.z, d.x, d.z)
    const n = Math.max(1, Math.ceil(len / (opts.maxSec ?? 4)))
    const sl = len / n
    const th = opts.thick ?? 0.42
    let prevTop = -Infinity
    for (let i = 0; i < n; i++) {
      const z0 = i * sl
      const z1 = (i + 1) * sl
      let lo = Infinity
      let hi = -Infinity
      for (let k = 0; k <= 4; k++) {
        fr.at(0, 0, z0 + ((z1 - z0) * k) / 4, tmp)
        const h = H(tmp.x, tmp.z)
        lo = Math.min(lo, h)
        hi = Math.max(hi, h)
      }
      let topY = hi + height
      if (opts.endTop !== undefined) topY = Math.max(topY, hi + height + ((opts.endTop - (hi + height)) * (i + 1)) / n)
      // 一级一级的墙头：和上一段差得不多就取平
      if (Math.abs(topY - prevTop) < 0.25) topY = prevTop
      prevTop = topY
      if (p) pseg(p)
      else pseg(null)
      const bottom = lo - 0.4
      kit.fbox(fr, 0, (topY + bottom) / 2, (z0 + z1) / 2, th / 2, (topY - bottom) / 2, sl / 2 + 0.01, D_WALL, { sketch: 'outline', across: [0, 1] })
      // 墙头：一层瓦，两边各挑出一点
      kit.fbox(fr, 0, topY + 0.1, (z0 + z1) / 2, th / 2 + 0.2, 0.1, sl / 2 + 0.04, D_TILE, { sketch: 'outline', sw: 0.028 })
      if (p) {
        face(p, fr.at(th / 2, 0, (z0 + z1) / 2), fr.r, sl / 2, bottom, topY + 0.2)
        face(p, fr.at(-th / 2, 0, (z0 + z1) / 2), fr.r.clone().negate(), sl / 2, bottom, topY + 0.2)
      }
    }
  }

  function buildCourt(): void {
    const { at, a, b, halfA, halfB } = GAOYUAN.court
    const C = (sa: number, sb: number): XZ => [at[0] + a[0] * sa + b[0] * sb, at[1] + a[1] * sa + b[1] * sb]
    const yq = newPiece('yuanqiang', '院墙', 'climb')
    const h = 2.7
    // 西北墙（靠西丘）、西南墙（朝砚池）整道；东北墙中间留月洞（去画室），东南墙留门（爬山廊下来）
    wallRun(yq, C(-halfA, -halfB), C(halfA, -halfB), h)
    wallRun(yq, C(halfA, -halfB), C(halfA, halfB), h)
    wallRun(yq, C(-halfA, halfB), C(-halfA, 1.5), h)
    wallRun(yq, C(-halfA, -1.6), C(-halfA, -halfB), h)
    wallRun(yq, C(halfA, halfB), C(2.0, halfB), h)
    wallRun(yq, C(-1.2, halfB), C(-halfA, halfB), h)
    spots.courtCenter = [at[0], H(at[0], at[1]), at[1]]
    const moon = C(-halfA, 0)
    spots.moonGate = [moon[0], H(moon[0], moon[1]), moon[1]]

    // 石台（坠）：院子当中偏西南一方石台，1.35 米高
    const { at: ta, half, h: th } = GAOYUAN.terrace
    const fr = new Frame(ta[0], ta[1], b[0], b[1])
    const [lo, hi] = groundRange(fr, -half, half, -half, half)
    const top = hi + th
    const st = newPiece('shitai', '石台', 'plunge')
    pseg(st)
    kit.fbox(fr, 0, (top + lo - 0.5) / 2, 0, half, (top - lo + 0.5) / 2, half, D_STONE, { sketch: 'edges' })
    kit.fbox(fr, 0, top + 0.06, 0, half + 0.12, 0.06, half + 0.12, D_STONE, { sketch: 'outline', sw: 0.026 })
    // 炭稿里多几道：台面上起稿时打的格子
    for (let k = -1; k <= 1; k++) {
      kit.line([fr.at(-half, top + 0.02, k * half * 0.66), fr.at(half, top + 0.02, k * half * 0.66)], 0.022, 0.45)
      kit.line([fr.at(k * half * 0.66, top + 0.02, -half), fr.at(k * half * 0.66, top + 0.02, half)], 0.022, 0.45)
    }
    st.pad = { c: fr.at(0, top, 0), u: fr.r.clone(), v: fr.f.clone(), hu: half + 0.5, hv: half + 0.5, top: top + 0.12 }
    spots.terrace = fr.at(0, top + 0.12, 0).toArray() as [number, number, number]
  }

  // ───────────────────────────── 画室：后门与木桥（劈）、题壁、画案 ─────────────────────────────

  function buildStudio(): void {
    const { door, to } = GAOYUAN.bridge
    const dx = to[0] - door[0]
    const dz = to[1] - door[1]
    const fr = new Frame(door[0], door[1], dx, dz)
    const len = Math.hypot(dx, dz)
    const deck0 = H(door[0], door[1]) + 0.18
    const deck1 = H(to[0], to[1]) + 0.12
    const hm = newPiece('houmen', '后门', 'cleave')
    // 门：门框两柱、门楣、门槛；门板两扇（落成后朝外开）。界线是两扇门之间那道竖缝
    pseg(hm)
    for (const sx of [-1, 1]) kit.post(fr.at(sx * 0.95, deck0 - 0.3, 0), 2.75, 0.1, D_POST, fr)
    kit.fbox(fr, 0, deck0 + 2.35, 0, 1.2, 0.1, 0.12, D_TIMBER)
    kit.fbox(fr, 0, deck0 + 2.62, 0, 1.35, 0.14, 0.55, D_TILE)
    kit.fbox(fr, 0, deck0 + 0.06, 0, 0.9, 0.06, 0.1, D_TIMBER, { col: 'none' })
    for (const sx of [-1, 1]) {
      const hinge = fr.at(sx * 0.86, 0, 0.06)
      const open = 1.35
      const d = fr.r.clone().multiplyScalar(-sx * Math.cos(open)).addScaledVector(fr.f, Math.sin(open))
      const az = new THREE.Vector3().crossVectors(d, UP).normalize()
      kit.box(hinge.clone().addScaledVector(d, 0.42).setY(deck0 + 1.08), d, UP, az, 0.42, 1.0, 0.03, D_PLANK, { sketch: 'none' })
      const c0 = fr.at(sx * 0.43, deck0 + 1.08, 0.03)
      const P = (x: number, y: number) => c0.clone().addScaledVector(fr.r, x).addScaledVector(UP, y)
      kit.line([P(-0.42, -1), P(0.42, -1), P(0.42, 1), P(-0.42, 1), P(-0.42, -1)], 0.028, 0.8)
    }
    hm.line = { a: fr.at(0, deck0 + 0.25, 0.05), b: fr.at(0, deck0 + 2.25, 0.05), dir: 'v' }
    spots.backDoor = fr.at(0, deck0, -1.4).toArray() as [number, number, number]
    // 木桥：一跨一段（门劈开以后，墨从门口一路跑过去）
    const n = Math.max(6, Math.round(len / 3.6))
    const sl = len / n
    const hw = 0.95
    const yAt = (z: number) => deck0 + ((deck1 - deck0) * z) / len
    for (let i = 0; i < n; i++) {
      pseg(hm)
      const z0 = i * sl
      const z1 = (i + 1) * sl
      kit.slab(fr.at(0, yAt(z0), z0), fr.at(0, yAt(z1), z1), fr.r, hw, 0.14, D_PLANK, { sketch: 'outline', sw: 0.028 })
      for (const sx of [-1, 1]) {
        // 桥柱：一直扎到地里
        const pz = z1
        const py = yAt(pz)
        const pg = H(fr.at(sx * hw, 0, pz, tmp).x, tmp.z)
        if (i < n - 1) kit.post(fr.at(sx * hw, pg - 0.4, pz), py + 1.05 - pg + 0.4, 0.09, D_TIMBER, fr, { sketch: 'outline', sw: 0.026 })
        kit.beam(fr.at(sx * hw, yAt(z0) + 1.0, z0), fr.at(sx * hw, yAt(z1) + 1.0, z1), 0.08, 0.08, D_TIMBER, { col: 'rail', sketch: 'outline', sw: 0.024 })
        // 斜撑：桥柱到桥面下
        if (i < n - 1 && py - pg > 2.2) kit.beam(fr.at(sx * hw, pg + (py - pg) * 0.35, pz), fr.at(sx * hw * 0.2, py - 0.25, pz - sl * 0.45), 0.07, 0.07, D_TIMBER, { col: 'none', sketch: 'outline', sw: 0.022 })
      }
    }
    spots.bridgeEnd = fr.at(0, deck1, len - 1).toArray() as [number, number, number]
    spots.bridgeMid = fr.at(0, yAt(len / 2), len / 2).toArray() as [number, number, number]

    // ── 画室的陈设（画师画完了的） ──
    // 题壁：竹里馆西侧一堵粉墙，朝东；墙面上一块竖排的字
    pseg(null)
    const tw = new Frame(-140.4, 249.4, 0.92, -0.39)
    const tg = H(-140.4, 249.4)
    kit.fbox(tw, 0, tg + 1.15, 0, 0.18, 1.5, 1.9, D_WALL, { sketch: 'none' })
    kit.fbox(tw, 0, tg + 2.72, 0, 0.34, 0.1, 2.05, D_TILE, { sketch: 'none' })
    kit.box(tw.at(0.19, tg + 1.45, 0), tw.f, UP, tw.r.clone().negate(), 1.3, 0.85, 0.005, D_WALL, { flag: F_GLYPH, col: 'none', sketch: 'none' })
    spots.inscription = tw.at(1.6, tg, 0).toArray() as [number, number, number]
    // 画案：竹里馆后檐下，一张长案，案上一张起稿
    const df = Frame.yaw(-133.6, 250.4, Math.PI - 0.4)
    const dg = H(-133.6, 250.4)
    kit.fbox(df, 0, dg + 0.76, 0, 0.85, 0.04, 0.36, D_TIMBER, { sketch: 'none' })
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) kit.post(df.at(sx * 0.75, dg - 0.1, sz * 0.28), 0.84, 0.035, D_TIMBER, df, { sketch: 'none', col: 'none' })
    kit.box(df.at(0, dg + 0.805, 0), df.r, UP, df.f.clone().negate(), 0.5, 0.004, 0.3, D_PAPER, { col: 'none', sketch: 'none' })
    // 纸面朝上：盒内的 x、y 取纸的长宽（着色器用 vBox.xy），所以这一张换个轴向
    kit.box(df.at(0, dg + 0.812, 0), df.r, df.f.clone().negate(), UP.clone().negate(), 0.42, 0.26, 0.002, D_PAPER, { flag: F_SKETCH, col: 'none', sketch: 'none' })
    spots.desk = df.at(0, dg + 0.82, 0).toArray() as [number, number, number]
  }

  // ───────────────────────────── 晒画场：晒架（爬） ─────────────────────────────

  function buildYard(): void {
    const racks = GAOYUAN.yard.racks
    racks.forEach((rk, i) => {
      const p = newPiece('shaijia' + (i + 1), '晒架', 'climb')
      const fr = Frame.yaw(rk.at[0], rk.at[1], rk.yaw)
      const [lo, hi] = groundRange(fr, -2.9, 2.9, -0.3, 0.3)
      const topY = hi + 3.6
      pseg(p)
      for (const sx of [-1, 1]) kit.post(fr.at(sx * 2.8, lo - 0.3, 0), topY - lo + 0.3, 0.09, D_TIMBER, fr)
      kit.fbox(fr, 0, topY - 0.06, 0, 3.05, 0.06, 0.32, D_PLANK)
      kit.fbox(fr, 0, hi + 2.75, 0, 2.85, 0.05, 0.05, D_TIMBER, { col: 'none' })
      // 背板（碰撞：整面都抓得住）：竹帘
      kit.fbox(fr, 0, (hi + 0.35 + topY - 0.12) / 2, -0.06, 2.75, (topY - 0.12 - hi - 0.35) / 2, 0.06, D_BAMBOO, { sketch: 'outline', sw: 0.024 })
      pseg(p)
      // 挂着的三幅画
      for (let k = -1; k <= 1; k++) {
        kit.fbox(fr, k * 1.8, hi + 1.55, 0.03, 0.72, 1.12, 0.012, D_PAPER, { flag: F_SCROLL, col: 'none', sketch: 'outline', sw: 0.022 })
        kit.fbox(fr, k * 1.8, hi + 2.7, 0.04, 0.8, 0.035, 0.035, D_TIMBER, { col: 'none', sketch: 'none' })
      }
      face(p, fr.at(0, 0, 0.14), fr.f, 2.8, hi - 0.2, topY)
      face(p, fr.at(0, 0, -0.14), fr.f.clone().negate(), 2.8, hi - 0.2, topY)
      spots['rack' + (i + 1)] = fr.at(0, topY + 0.02, 0).toArray() as [number, number, number]
    })
  }

  // ───────────────────────────── 砚堂（画完了的）与墙头（爬） ─────────────────────────────

  let hallEave = 0
  let hallBase = 0

  function buildHall(): void {
    const { at, w, d } = GAOYUAN.hall
    // 坐北朝南：前方 +z
    const fr = new Frame(at[0], at[1], 0, 1)
    const [lo, hi] = groundRange(fr, -w / 2 - 0.4, w / 2 + 0.4, -d / 2 - 0.4, d / 2 + 0.2)
    const baseY = hi + 0.3
    hallBase = baseY
    const colH = 3.4
    const eave = baseY + colH
    hallEave = eave
    // 柱：面阔四间；前檐柱一排，往里 1.3 米是门（金柱）一排，前檐下留一道廊；后檐柱一排
    const xs = [-5.4, -2.7, 0, 2.7, 5.4]
    const zBack = -d / 2 + 0.5
    const zFront = d / 2 - 0.5
    const zDoor = zFront - 1.3
    pseg(null)
    kit.fbox(fr, 0, (baseY + lo - 0.6) / 2, -0.1, w / 2 + 0.4, (baseY - lo + 0.6) / 2, d / 2 + 0.3, D_STONE, { sketch: 'none' })
    // 踏跺：西头（fr.r 朝西），从廊的西口下到地面（台基在南边高出地面将近两米；南边是砚池，台阶不能往南伸）
    const sz = (zDoor + zFront) / 2
    const ex = w / 2 + 0.4
    const gy = H(fr.at(ex + 2.4, 0, sz, tmp).x, tmp.z)
    const nStep = Math.max(3, Math.ceil((baseY - gy) / 0.3))
    const rise = (baseY - gy) / nStep
    const run = 0.36
    for (let k = 1; k < nStep; k++) {
      const top = baseY - k * rise
      const x0 = ex + (k - 1) * run
      kit.fbox(fr, x0 + run / 2, (top + gy - 0.5) / 2, sz, run / 2, (top - gy + 0.5) / 2, 0.95, D_STONE, { sketch: 'none' })
    }
    // 垂带：台阶两边一道斜的条石
    for (const s2 of [-1, 1]) kit.beam(fr.at(ex, baseY + 0.05, sz + s2 * 1.02), fr.at(ex + (nStep - 1) * run, gy + rise + 0.05, sz + s2 * 1.02), 0.16, 0.16, D_STONE, { col: 'none', sketch: 'none' })
    spots.hallSteps = fr.at(ex + (nStep - 1) * run + 0.9, gy, sz).toArray() as [number, number, number]
    spots.hallPorch = fr.at(w / 2 - 0.2, baseY, sz).toArray() as [number, number, number]
    for (const x of xs) for (const z of [zBack, zFront]) kit.post(fr.at(x, baseY, z), colH, 0.13, D_POST, fr, { sketch: 'none' })
    for (const x of [-5.4, -2.7, 2.7, 5.4]) kit.post(fr.at(x, baseY, zDoor), colH, 0.11, D_POST, fr, { sketch: 'none' })
    for (const z of [zBack, zDoor, zFront]) kit.fbox(fr, 0, eave - 0.12, z, 5.6, 0.14, 0.14, D_TIMBER, { sketch: 'none' })
    // 墙：后墙、两山墙（粉墙，到门那一排为止，廊两头敞着）；门那一排：两边格子门，当中两间敞着
    kit.fbox(fr, 0, baseY + colH / 2 - 0.1, zBack, 5.4, colH / 2 - 0.1, 0.16, D_WALL, { sketch: 'none' })
    for (const sx of [-1, 1]) kit.fbox(fr, sx * 5.4, baseY + colH / 2 - 0.1, (zBack + zDoor) / 2, 0.16, colH / 2 - 0.1, (zDoor - zBack) / 2, D_WALL, { sketch: 'none' })
    for (const sx of [-1, 1]) kit.fbox(fr, sx * 4.05, baseY + 1.45, zDoor, 1.3, 1.45, 0.06, D_DARK, { flag: F_LATTICE, sketch: 'none' })
    // 廊下的挂落：檐柱之间一道矮的木格（不进碰撞）
    for (const x of [-4.05, -1.35, 1.35, 4.05]) kit.fbox(fr, x, eave - 0.42, zFront, 1.2, 0.12, 0.03, D_DARK, { flag: F_LATTICE, col: 'none', sketch: 'none' })
    // 屋顶：两坡（悬山），北檐出 0.9；南檐只出到 z = 287.9：z ≥ 288 是砚池，檐口也不伸过去。
    // 两坡一样陡，南坡短一截、檐口高一点。山面一块三角的山花
    const ridgeY = eave + 2.4
    const half = w / 2 + 0.9
    const eaveOut = d / 2 + 0.9
    const southOut = Math.min(eaveOut, 287.9 - at[1])
    for (const sz2 of [-1, 1]) {
      const out = sz2 > 0 ? southOut : eaveOut
      const y = ridgeY - (ridgeY - (eave - 0.25)) * (out / eaveOut)
      kit.slab(fr.at(0, ridgeY, 0), fr.at(0, y, sz2 * out), fr.r, half, 0.16, D_TILE, { flag: F_EAVE, sketch: 'none' })
    }
    kit.fbox(fr, 0, ridgeY + 0.12, 0, half - 0.2, 0.16, 0.22, D_TILE, { sketch: 'none' })
    for (const sx of [-1, 1]) {
      const n = fr.r.clone().multiplyScalar(sx)
      kit.tri(fr.at(sx * 5.42, eave, zBack), fr.at(sx * 5.42, eave, zFront), fr.at(sx * 5.42, ridgeY - 0.1, 0), n, D_WALL)
    }
    kit.fbox(fr, 0, eave + 0.02, 0, 5.5, 0.05, d / 2 - 0.4, D_UNDER, { col: 'none', sketch: 'none' })
    // 题签：前檐当中挂一条
    kit.fbox(fr, 0, eave - 0.95, zFront + 0.05, 0.16, 0.62, 0.01, D_PAPER, { flag: F_GLYPH, col: 'none', sketch: 'none' })
    // 坐凳：后墙前当中一条长凳，面朝南
    kit.fbox(fr, 0, baseY + 0.22, zBack + 0.75, 1.1, 0.22, 0.24, D_TIMBER, { sketch: 'none' })
    spots.hallBench = fr.at(0, baseY + 0.45, zBack + 0.75).toArray() as [number, number, number]
    spots.hallFront = fr.at(0, baseY, sz).toArray() as [number, number, number]
    spots.hallRoof = fr.at(1.5, ridgeY + 0.3, 0).toArray() as [number, number, number]
  }

  function buildWallTop(): void {
    const pts = GAOYUAN.wall
    const p = newPiece('qiangtou', '墙头', 'climb')
    // 一路往上走到砚堂的檐口：末一段的墙头钻到北坡檐下半米，墙头和那里的屋面一样高（走着就上了屋面）
    for (let i = 0; i < pts.length - 1; i++) {
      const last = i === pts.length - 2
      wallRun(p, pts[i], pts[i + 1], 2.6, { maxSec: 3.2, endTop: last ? hallEave - 0.1 : undefined })
    }
    const e = pts[pts.length - 1]
    spots.wallEnd = [e[0], hallEave, e[1]]
    const s0 = pts[0]
    spots.wallStart = [s0[0], H(s0[0], s0[1]), s0[1]]
  }

  // ───────────────────────────── 坐处（推进 SEATS） ─────────────────────────────

  function addSeats(): void {
    if (SEATS.some((s) => s.id === 'huashi')) return
    const huashi: SeatDef = {
      id: 'huashi',
      name: '画室',
      seal: '画室',
      format: 'hanging',
      // 竹里馆后檐外一块坐石，面朝南。立轴里一条线从脚下起：后门那道桥（劈开以前是一架炭稿）斜着跨过鞍部，
      // 右边一角前院的粉墙，桥那头是回望坡，坡顶是院门的石台、炭稿的爬山廊——来路和捷径在一幅里
      at: [-135.7, 252.4],
      yaw: Math.PI,
      kind: 'cross',
      drop: 0,
      stand: [-135.4, 251.4],
      stone: { top: 0.42, rx: 0.7, rz: 0.55, yaw: 0.6, seed: 877 },
      view: { pos: [-131, 24.5, 256], target: [-106.4, 20, 289.6], fov: 50 },
      verse: ['独坐幽篁里', '弹琴复长啸'],
      place: { side: 'right', top: 0.06, inset: 0.04 },
      extras: [{ key: 'night', lines: ['明月来相照'], when: (gg) => gg.env.night > 0.85 }],
    }
    const hb = spots.hallBench
    const yantang: SeatDef = {
      id: 'yantang',
      name: '砚堂',
      seal: '砚堂',
      format: 'handscroll',
      at: [hb[0], hb[2]],
      probeY: hb[1] + 0.6,
      yaw: Math.PI,
      kind: 'bench',
      drop: 0.42,
      stand: [hb[0], hb[2] + 0.9],
      // 堂里往外看：右手一扇格子门压住画边，两根檐柱把当中让出来，下沿是堂前的地，当中夹着砚池
      // （机位比坐着的眼睛高：台基比砚池高出两米，坐着看只看得见池那边的竹梢。往西挪一点，免得当中正好立一根柱子）
      view: { pos: [hb[0] - 1.35, hb[1] + 1.6, hb[2] + 0.75], target: [-170.35, 26, 302], fov: 34 },
      verse: ['吾家洗砚池头树', '朵朵花开淡墨痕'],
      // 画里满是柱子和格子，字压上去看不清：写在卷首那段绫上（同回望）
      place: { side: 'left', top: 0.08, inset: 0, out: true },
      extras: [{ key: 'clear', lines: ['只留清气满乾坤'], when: (gg) => !!gg.save.data.bosses?.mozhu?.done }],
    }
    SEATS.push(huashi, yantang)
  }

  // ───────────────────────────── 上墨、实、存档 ─────────────────────────────

  function setTime(i: number, ch: 0 | 1, t: number): void {
    if (!times) return
    times.data[i * 2 + ch] = t
    times.tex.needsUpdate = true
  }

  function ensureMask(): boolean {
    if (maskReady) return true
    const bvh = g.world.collider
    const r = g.world.colliderRange?.('drafts')
    if (!bvh || !r) return false
    const total = bvh.geometry.getAttribute('position').count
    if (!Queries.mask || Queries.mask.length < total) {
      const m = new Uint8Array(total)
      if (Queries.mask) m.set(Queries.mask.subarray(0, Math.min(total, Queries.mask.length)))
      Queries.mask = m
    }
    base = r[0]
    for (let i = 0; i < segs.length; i++) setMask(i, segs[i].solid)
    maskReady = true
    return true
  }

  function setMask(i: number, on: boolean): void {
    const m = Queries.mask
    if (!m || base < 0) return
    const sg = segs[i]
    m.fill(on ? 0 : 1, base + sg.range[0], base + sg.range[1])
    if (on) for (const [a, b] of sg.rails) m.fill(2, base + a, base + b)
    Queries.maskRev++
  }

  function encode(p: Piece): string {
    let out = ''
    for (let c = 0; c < Math.ceil(p.segs.length / 4); c++) {
      let v = 0
      for (let k = 0; k < 4; k++) {
        const j = c * 4 + k
        if (j < p.segs.length && segs[p.segs[j]].inked) v |= 1 << k
      }
      out += v.toString(16)
    }
    return out
  }

  function decode(s: string, n: number): boolean[] {
    const out: boolean[] = []
    for (let j = 0; j < n; j++) {
      const ch = parseInt(s[j >> 2] ?? '0', 16)
      out.push(Number.isFinite(ch) && ((ch >> (j & 3)) & 1) === 1)
    }
    return out
  }

  function persist(p: Piece): void {
    const d = g.save.data
    if (!d.strokes) d.strokes = {}
    d.strokes['gaoyuan:' + p.id] = encode(p)
    if (!g.combat?.engaged) g.save.commit()
  }

  /** 一稿落成：从 from 那一点起，墨一段段跑开；同组的另一稿褪掉 */
  function fix(p: Piece, how: How, from: THREE.Vector3 | null, load = false): boolean {
    if (p.state !== 'charcoal') return false
    p.state = 'inked'
    p.t = g.time
    for (const si of p.segs) {
      const sg = segs[si]
      const delay = from ? sg.center.distanceTo(from) * WAVE : 0
      const t = load ? -1e4 : g.time + delay
      sg.inked = true
      setTime(si, 0, t)
      if (load) {
        sg.solid = true
        setMask(si, true)
      } else sg.solidAt = how === 'climb' || how === 'plunge' ? -Infinity : t + 0.05
    }
    if (p.excl) {
      for (const q of pieces) {
        if (q === p || q.excl !== p.excl || q.state !== 'charcoal') continue
        q.state = 'faded'
        for (const si of q.segs) setTime(si, 1, load ? -1e4 : g.time + 0.25)
      }
    }
    if (load) return true
    persist(p)
    events.push({ name: 'draft:fix', id: p.id, how, t: g.time })
    g.events.emit('draft:fix', { id: 'gaoyuan:' + p.id, variant: p.id, how })
    const at = from ?? segs[p.segs[0]].center
    g.audio?.play('brush', { pos: at.clone(), pitch: 0.8, volume: 0.6 })
    g.audio?.play('harmonic', { pos: at.clone(), pitch: how === 'plunge' ? 0.85 : 1, volume: 0.45 })
    if (p.excl) pulseT = 0
    return true
  }

  /**
   * 落成了的段：人不压着它了才变实。飞过落成的（爬山廊）还要等人飞开：人还在半空、离这一段不到 GLIDE_CLEAR 米、
   * 脚又不在它顶上，就先不实——不然顺着廊子往下飞的人一头撞上刚落成的檐口，被拽去翻檐（“能滑进前院”就没了）。
   * 人在它顶上（从屋脊上方飞过）照样变实：收伞落下来踩得住屋面
   */
  function settle(): void {
    const s = g.player.state
    const walking = s.move === 'ground'
    const aloft = s.move === 'air' || s.move === 'glide'
    for (let i = 0; i < segs.length; i++) {
      const sg = segs[i]
      if (!sg.inked || sg.solid || g.time < sg.solidAt) continue
      // 走着的人站在落了墨的那一段里面（站进炭稿的柱子里点成了“爬”，原来就一直站在
      // 墨柱里、镜头也在里面）：横着把人推到它外面，这一段照常变实
      if (overlapsPlayer(sg, s.position, walking) && !(walking && !g.interact?.busy && pushOut(sg, s.position))) continue
      if (aloft && sg.piece?.how === 'glide' && s.position.y < sg.top + 0.05 && overlapsPlayer(sg, s.position, false, GLIDE_CLEAR)) continue
      sg.solid = true
      setMask(i, true)
    }
  }

  /** 把脚在 p 的人横着推出 sg（离它最近那块盒子的中心往外，最多 1.6 米）；推开了返回 true（p 已改），推不开不动 */
  function pushOut(sg: SegRec, p: THREE.Vector3): boolean {
    let best: SegBox | null = null
    let bd = Infinity
    for (const b of sg.boxes) {
      tmp2.set(p.x, p.y + 0.9, p.z)
      const d = distBox(tmp2, b)
      if (d < bd) {
        bd = d
        best = b
      }
    }
    if (!best) return false
    let nx = p.x - best.c.x
    let nz = p.z - best.c.z
    let l = Math.hypot(nx, nz)
    if (l < 1e-3) {
      nx = best.ax.x
      nz = best.ax.z
      l = Math.hypot(nx, nz) || 1
    }
    nx /= l
    nz /= l
    const x0 = p.x
    const z0 = p.z
    for (let k = 1; k <= 32; k++) {
      p.x = x0 + nx * k * 0.05
      p.z = z0 + nz * k * 0.05
      if (!overlapsPlayer(sg, p, true)) return true
    }
    p.x = x0
    p.z = z0
    return false
  }

  function overlapsPlayer(sg: SegRec, p: THREE.Vector3, walking: boolean, pad = 0): boolean {
    const r = 0.32 + 0.04 + pad
    const y0 = p.y + (walking ? 0.42 : 0) + r
    const y1 = p.y + 1.62 - r
    for (const b of sg.boxes) {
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

  // ───────────────────────────── 定稿的四种走法 ─────────────────────────────

  function detectClimb(): void {
    const s = g.player.state
    if (!(s.move === 'ground' || s.move === 'air' || s.move === 'climb' || s.move === 'mantle')) return
    const p = s.position
    // 出招、让、挨打的时候不算（打着打着让到院墙、晒架跟前，原来就落成了“爬”）
    if (s.action) return
    // 往哪儿推：意图（没有就看速度；打着的时候只看意图：被撞开、被扇开的速度不算推）
    const want = tmp.copy(s.wish).setY(0)
    if (want.lengthSq() < 0.04 && !g.combat?.engaged) want.copy(s.velocity).setY(0)
    if (want.lengthSq() < 0.04) return
    want.normalize()
    for (const pc of pieces) {
      if (pc.how !== 'climb' || pc.state !== 'charcoal') continue
      for (const f of pc.faces) {
        const dx = p.x - f.c.x
        const dz = p.z - f.c.z
        const dn = dx * f.n.x + dz * f.n.z
        if (dn < -0.05 || dn > CLIMB_REACH) continue
        if (Math.abs(dx * f.u.x + dz * f.u.z) > f.hu + 0.1) continue
        if (p.y + 1.4 < f.y0 || p.y > f.y1 - 0.3) continue
        if (want.x * -f.n.x + want.z * -f.n.z < 0.55) continue
        fix(pc, 'climb', p.clone().setY(p.y + 1))
        break
      }
    }
  }

  function detectGlide(): void {
    const s = g.player.state
    if (s.move !== 'glide') return
    const p = s.position
    for (const pc of pieces) {
      if (pc.how !== 'glide' || pc.state !== 'charcoal') continue
      for (const sp of pc.spans) {
        const d = distSegXZ(p, sp.a, sp.b)
        if (d > GLIDE_REACH) continue
        // 从屋脊上方飞过、或者顺着廊子在檐下飞，都算（伞开得晚一点的人照样落得成）
        const top = Math.max(sp.a.y, sp.b.y)
        if (p.y < sp.floor + 0.6 || p.y > top + GLIDE_ABOVE) continue
        fix(pc, 'glide', segs[sp.seg].center)
        break
      }
    }
  }

  function distSegXZ(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
    const abx = b.x - a.x
    const abz = b.z - a.z
    const l2 = abx * abx + abz * abz
    const k = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.z - a.z) * abz) / l2)) : 0
    return Math.hypot(p.x - (a.x + abx * k), p.z - (a.z + abz * k))
  }

  /** 重笔：pos、yaw 是出手时人的位置与朝向 */
  function onSwing(e: { who: string; move: string; pos: THREE.Vector3; yaw: number }): void {
    if (e.who !== 'player' || !e.move.startsWith('heavy')) return
    const vertical = e.move === 'heavy.shu'
    const fx = -Math.sin(e.yaw)
    const fz = -Math.cos(e.yaw)
    for (const pc of pieces) {
      if (pc.how !== 'cleave' || pc.state !== 'charcoal' || !pc.line) continue
      const { a, b, dir } = pc.line
      // 顺着界线：横劈对横的线，竖劈对竖的线
      if ((dir === 'v') !== vertical) continue
      const mid = tmp.copy(a).add(b).multiplyScalar(0.5)
      const dx = mid.x - e.pos.x
      const dz = mid.z - e.pos.z
      const dist = Math.hypot(dx, dz)
      if (dist > CLEAVE_REACH) continue
      // 朝着它
      if (dist > 0.3 && (dx * fx + dz * fz) / dist < 0.45) continue
      // 高低：笔锋扫得到（人的胸口上下两米）
      if (Math.min(a.y, b.y) > e.pos.y + 3.2 || Math.max(a.y, b.y) < e.pos.y - 0.5) continue
      fix(pc, 'cleave', mid.clone())
    }
  }

  function onPlunge(e: { pos: THREE.Vector3; height: number }): void {
    for (const pc of pieces) {
      if (pc.how !== 'plunge' || pc.state !== 'charcoal' || !pc.pad) continue
      const { c, u, v, hu, hv, top } = pc.pad
      const dx = e.pos.x - c.x
      const dz = e.pos.z - c.z
      if (Math.abs(dx * u.x + dz * u.z) > hu || Math.abs(dx * v.x + dz * v.z) > hv) continue
      if (e.pos.y > top + 1.5 || e.pos.y < top - 4) continue
      fix(pc, 'plunge', e.pos.clone())
      // 台子在脚下砸出来：人被托上台面。就地抬起来，不走 teleport（那会让镜头一下跳到位、清掉落地和出招的余势）
      const s = g.player.state
      if (Math.abs(s.position.x - e.pos.x) < 1 && Math.abs(s.position.z - e.pos.z) < 1 && s.position.y < top) {
        s.position.y = top + 0.02
        if (s.velocity.y < 0) s.velocity.y = 0
      }
    }
  }

  // ───────────────────────────── 画室里的两件事：题壁、看稿 ─────────────────────────────

  let inscribedAt = -1e9
  function updateStudio(): void {
    if (!ui) return
    const p = g.player.state.position
    const ins = spots.inscription
    const near = Math.hypot(p.x - ins[0], p.z - ins[2]) < 3.2 && Math.abs(p.y - ins[1]) < 2
    if (near && g.time - inscribedAt > 40 && !g.interact?.busy) {
      inscribedAt = g.time
      ui.inscribe('墨猪无骨，以竹为骨', 4.5, 'right')
    }
  }

  function deskScene(): Scene {
    const c = new Cues()
    const d = spots.desk
    let t = 0
    let done = false
    c.at(0, () => {
      g.player.rig.override({ pos: new THREE.Vector3(d[0] - 0.35, d[1] + 0.95, d[2] - 0.55), target: new THREE.Vector3(d[0], d[1], d[2]), fov: 40 }, 0.9)
    })
    c.at(1.0, () => ui?.whisper('起稿时先点上色标：这一点将来是石绿，那一点是赭石，远山一点石青。', 4.2))
    c.at(5.6, () => {
      done = true
    })
    return {
      name: 'draft-desk',
      skippable: true,
      update(dt) {
        t += dt
        c.update(dt)
        return done
      },
      finish() {
        c.flushMust()
        void t
      },
    }
  }

  // ───────────────────────────── 系统 ─────────────────────────────

  const api: DraftsDebug = {
    pieces: () =>
      pieces.map((p) => ({
        id: p.id,
        how: p.how,
        state: p.state,
        segs: p.segs.length,
        inked: p.segs.filter((i) => segs[i]?.inked).length,
        solid: p.segs.filter((i) => segs[i]?.solid).length,
        excl: p.excl,
      })),
    fix: (id, how) => {
      const p = byId.get(id)
      return p ? fix(p, how ?? p.how, segs[p.segs[0]].center) : false
    },
    reset: (id) => {
      for (const p of pieces) {
        if (id && p.id !== id) continue
        p.state = 'charcoal'
        for (const si of p.segs) {
          const sg = segs[si]
          sg.inked = false
          sg.solid = false
          setTime(si, 0, NOT_INKED)
          setTime(si, 1, NOT_INKED)
          setMask(si, false)
        }
        if (g.save.data.strokes) delete g.save.data.strokes['gaoyuan:' + p.id]
      }
    },
    hint: (id, fi = 0) => {
      const p = byId.get(id)
      if (!p) return null
      if (p.how === 'climb') {
        const f = p.faces[Math.min(fi, p.faces.length - 1)]
        const pos = f.c.clone().addScaledVector(f.n, 1.3)
        pos.y = Math.max(f.y0, H(pos.x, pos.z))
        return { pos: pos.toArray() as [number, number, number], yaw: Math.atan2(f.n.x, f.n.z), face: f.n.toArray() as [number, number, number] }
      }
      if (p.how === 'glide') {
        const sp = p.spans[0]
        const pos = sp.a.clone().add(new THREE.Vector3(0, 4, 0))
        const d = sp.b.clone().sub(sp.a)
        return { pos: pos.toArray() as [number, number, number], yaw: Math.atan2(-d.x, -d.z) }
      }
      if (p.how === 'cleave' && p.line) {
        const mid = p.line.a.clone().add(p.line.b).multiplyScalar(0.5)
        const along = p.line.b.clone().sub(p.line.a).setY(0)
        // 站在界线的一侧 1.6 米，面朝它
        let n = new THREE.Vector3(-along.z, 0, along.x)
        if (p.line.dir === 'v') n = p.id === 'houmen' ? segs[p.segs[0]].center.clone().sub(mid).setY(0) : n
        if (n.lengthSq() < 1e-6) n.set(1, 0, 0)
        n.normalize()
        // 后门从里（台地那一边）劈
        if (p.id === 'houmen') n.copy(new THREE.Vector3(spots.backDoor[0] - mid.x, 0, spots.backDoor[2] - mid.z).normalize())
        const pos = mid.clone().addScaledVector(n, 1.6)
        pos.y = Math.max(H(pos.x, pos.z), p.id === 'chaimen' ? spots.gateTop[1] : -1e9)
        return { pos: pos.toArray() as [number, number, number], yaw: Math.atan2(n.x, n.z) }
      }
      if (p.pad) return { pos: [p.pad.c.x, p.pad.top + 8, p.pad.c.z], yaw: 0 }
      return null
    },
    seg: (i) => {
      const sg = segs[i]
      if (!sg) return null
      return { piece: sg.piece?.id ?? '', inked: sg.inked, solid: sg.solid, mask: Queries.mask && base >= 0 ? Queries.mask[base + sg.range[0]] : -1 }
    },
    events,
    spots,
  }

  return {
    name: 'drafts',
    init() {
      buildGate()
      buildCorridor()
      buildCourt()
      buildStudio()
      buildYard()
      buildHall()
      buildWallTop()
      addSeats()
      const col = kit.buildCollider()
      const n = kit.segs.length
      times = makeDraftTimes(n)
      const segOf = new Map<number, Piece>()
      for (const p of pieces) for (const si of p.segs) segOf.set(si, p)
      segs = kit.segs.map((ks, i) => ({
        piece: segOf.get(i) ?? null,
        range: col.ranges[i],
        rails: col.rails[i],
        boxes: col.boxes[i],
        center: ks.center.clone(),
        inked: false,
        solid: false,
        solidAt: Infinity,
        top: col.boxes[i].reduce((m, b) => Math.max(m, b.c.y + Math.abs(b.ax.y) * b.h.x + Math.abs(b.ay.y) * b.h.y + Math.abs(b.az.y) * b.h.z), -Infinity),
      }))
      for (const si of permanent) {
        segs[si].inked = true
        segs[si].solid = true
        setTime(si, 0, -1e4)
      }
      const inkMat = makeDraftInkMaterial('drafts-ink', times.tex, OUTLINE_GROUP.draftsFrom + 2)
      const ink = new THREE.Mesh(kit.ink.build(), inkMat)
      ink.name = 'drafts-ink'
      g.scene.add(ink)
      const chMat = makeDraftCharcoalMaterial('drafts-charcoal', times.tex, pulse, px)
      const ch = new THREE.Mesh(kit.ch.build(), chMat)
      ch.name = 'drafts-charcoal'
      ch.frustumCulled = false
      g.scene.add(ch)
      g.world.addCollider(col.geo, undefined, 'drafts')
      // 读档：落成过的稿
      const saved = g.save.data.strokes ?? {}
      for (const p of pieces) {
        const s = saved['gaoyuan:' + p.id]
        if (!s) continue
        const bits = decode(s, p.segs.length)
        if (bits.some(Boolean)) fix(p, p.how, null, true)
      }
      g.events.on('combat:swing', onSwing)
      g.events.on('combat:plunge', onPlunge)
      g.events.on('brush:take', () => {
        pulseT = 0
      })
      g.interact?.add({
        id: 'draft:desk',
        pos: new THREE.Vector3(spots.desk[0], spots.desk[1] - 0.8, spots.desk[2]),
        radius: 1.7,
        label: '看稿',
        act: () => void g.interact?.play(deskScene()),
      })
      debugExt('drafts', () => api)
    },
    update(dt) {
      if (!ensureMask()) return
      if (!g.player) return
      if (!ui) ui = isUiExt(g.ui) ? g.ui : null
      const h = g.renderer.domElement.height || 1
      px.value = (2 * Math.tan((g.camera.fov * Math.PI) / 180 / 2)) / h
      if (pulseT >= 0) {
        pulseT += dt
        const k = pulseT
        pulse.value = k < 0.3 ? 0 : Math.min(1, (k - 0.3) / 0.4) * (1 - Math.min(1, Math.max(0, (k - 1.3) / 0.8)))
        if (k > 2.2) {
          pulseT = -1
          pulse.value = 0
        }
      }
      settle()
      if (!g.interact?.busy) {
        detectClimb()
        detectGlide()
        updateStudio()
        whispers()
      }
    },
  }

  /** 第一次走到院门、第一次走到墙头脚下：一句话 */
  function whispers(): void {
    if (!ui) return
    const p = g.player.state.position
    const gt = spots.gateTop
    if (!gateWhispered && Math.hypot(p.x - gt[0], p.z - gt[2]) < 9) {
      gateWhispered = true
      if (!pieces.some((q) => q.state !== 'charcoal')) ui.whisper('画师只起了稿。你怎么走过它，它就落成什么。', 4.5)
    }
    const ws = spots.wallStart
    if (!wallWhispered && Math.hypot(p.x - ws[0], p.z - ws[2]) < 5 && byId.get('qiangtou')?.state === 'charcoal') {
      wallWhispered = true
      ui.whisper('墙头那一头，是砚堂的屋檐。', 3.5)
    }
  }
}
