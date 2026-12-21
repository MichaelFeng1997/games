// 主角的移动控制器：一个胶囊体在静态世界（BVH）里走、跑、跳、滑、攀、翻、撑伞滑翔、游泳。
//
// 几条贯穿始终的做法：
//   · 贴地时，脚的高度由一根朝下的探地射线决定（脚踩在轴线正下方的地面上），胶囊只管挡墙，
//     而且下端抬高一个台阶的高度——所以矮台阶不挡路，站在坡上也不会被“推”着往下溜。
//   · 腾空时用完整的胶囊，沿接触法线推出并削掉朝里的速度。
//   · 攀爬时不用射线，而是在胸口放一个锚点，每一步找它在世界里的最近点，把锚点保持在离岩面
//     固定的距离上。最近点在棱角处是连续变化的，所以绕过转角、翻过鼓包、爬细柱子都不需要特判。
//   · 所有“会不会误触”的地方都偏向宽容：土狼时间、跳跃缓冲、落在崖沿算落上、够得着崖顶就直接翻。
//
// 这里的代码每个物理子步（≤ 1/120 秒）执行一次；除了偶尔发事件，自身不分配内存。

import * as THREE from 'three'
import type { ExtendedTriangle, MeshBVH } from 'three-mesh-bvh'
import { angleDelta, clamp, damp, dampAngle, lerp, saturate, smoothstep } from '../core/math'
import type { ActionHook, ActionOverride, Game, MoveModifier, MoveState, PlayerState, SurfaceKind } from '../core/types'
import { TUNE as T } from './state'

const R = T.radius
const H = T.height
const UP = new THREE.Vector3(0, 1, 0)

// ───────────────────────────── 碰撞查询 ─────────────────────────────

/**
 * 对 BVH 的三种查询：射线、最近点、胶囊推出。回调都是预先绑好的成员函数，结果写在成员里，
 * 调用时不产生闭包和临时对象（three-mesh-bvh 的 shapecast 内部仍有极少量小对象）。
 */
export class Queries {
  bvh!: MeshBVH

  /**
   * 碰撞屏蔽（补笔用）：按合并后碰撞缓冲的顶点编号，值为 1 的顶点所在的三角形一概当作不存在。
   * 炭稿里的栈道、飞梁在上墨之前就靠它“踩不住”。null = 不屏蔽。
   * 值为 2 的是栏杆：只拦着走路的身子（胶囊推出），手抓不着、脚踩不上、镜头和射线也看不见它——
   * 顶着栏杆推不会翻过去，攀爬时（hands = true）连身子也不拦。
   * 值为 3 的是踏板：走着的时候（feet = true），齐膝以下的板只是脚下的地——射线踩得着，身子不撞它。
   * 陡梯上高两级的那块板就在小腿前面，当墙撞上去人就卡在梯上；让射线一级级找着往上迈。
   * 高过膝盖的板照常拦身子（不能从梯底下钻过去）；腾空、攀爬时也照常是实的。
   * 其余的值不认（调试时往后追加的顶点不受影响）。
   */
  static mask: Uint8Array | null = null
  /**
   * mask 每改一次（改它的那段代码自己）加一。疵的走格（enemies/nav.ts）按它重烘：
   * 炭稿上了墨、墨猪石实了，疵的路也跟着变
   */
  static maskRev = 0
  /**
   * 疵的走格烘在哪几块（enemies/nav.ts init 时填）。改的那一段不在这几块里（栈道、飞梁），
   * 不加 maskRev——原来每上墨一段就整张重烘一次（8 毫秒），栈道离南麓几百米也一样
   */
  static navBounds: { x0: number; z0: number; x1: number; z1: number }[] = []
  /** 改了 (x, z) 那一处的屏蔽：在走格的范围里（或还不知道范围）才加 maskRev */
  static bumpMask(x: number, z: number): void {
    const B = Queries.navBounds
    if (B.length && !B.some((b) => x > b.x0 - 4 && x < b.x1 + 4 && z > b.z0 - 4 && z < b.z1 + 4)) return
    Queries.maskRev++
  }
  /** 正在攀爬、翻上崖沿：栏杆连身子也不拦 */
  hands = false
  /** 正在地上走：踏板不拦身子 */
  feet = false
  /** 最深的那处“墙”是栏杆：顶着它推不去抓（栏杆后面的板沿、岩面不该把人翻过栏去） */
  wallRail = false
  /**
   * 射线看不看得见高过起点的踏板。控制器要看得见（头顶有板就上不去）；
   * 镜头不要：之字栈道的上一折从头顶横过视线时，镜头若认它，就一下子拉到后脑勺（一跳）（见 overhead）
   */
  solidTreads = false
  /**
   * 最近点查询里不算数的面：这个判断说“是”的点跳过，接着找别的面。只有镜头设它（登记的细柱，见 camera.ts 的 COLUMNS）；
   * 控制器的查询不设，照旧
   */
  cpSkip: ((p: THREE.Vector3) => boolean) | null = null
  private isRail(ti: number): boolean {
    const idx = this.bvh.geometry.index
    return idx !== null && Queries.mask !== null && Queries.mask[idx.array[3 * ti]] === 2
  }
  /** 三角形 ti 被屏蔽了吗（看它的第一个顶点：同一块板的三个顶点同进同出）。tri 给了 = 胶囊推出那一类 */
  private off(ti: number, tri: ExtendedTriangle | null = null): boolean {
    this.passing = false
    const m = Queries.mask
    if (m === null) return false
    const idx = this.bvh.geometry.index
    if (idx === null) return false
    const v = m[idx.array[3 * ti]]
    if (v === 1) return true
    if (v === 2) return tri === null || this.hands
    if (v === 3 && tri !== null) {
      // 上一步身子还穿着它（走着从板底下、板头上蹭过去）：接着不拦，等人自己出来——
      // 否则人一离地或往下走了半步，它忽然变实，身子被一下子顶出去半米多（一跳）
      if (this.passPrev.has(ti) || (this.feet && Math.max(tri.a.y, tri.b.y, tri.c.y) < this.seg.start.y - 0.1)) {
        this.passing = true
        return true
      }
    }
    return false
  }
  /** off() 刚放过的是一块踏板 */
  private passing = false
  private passPrev = new Set<number>()
  private passNow = new Set<number>()
  /** 每个物理步开头调一次：这一步身子穿着的踏板，下一步还放过 */
  stepTreads(): void {
    const t = this.passPrev
    this.passPrev = this.passNow
    this.passNow = t
    t.clear()
  }

  /**
   * 镜头不认的踏板：板面高过射线起点（镜头的轴心，脚上 1.3 米）的。头顶横过的上一折、
   * 身后高过头的梯级一概穿过去；脚下、身后低于轴心的照常挡着，镜头不钻到板底下去
   */
  private overhead(ti: number, tri: ExtendedTriangle): boolean {
    return this.maskOf(ti) === 3 && this.ray.origin.y < Math.max(tri.a.y, tri.b.y, tri.c.y) + 0.05
  }
  private maskOf(ti: number): number {
    const idx = this.bvh.geometry.index
    return idx === null || Queries.mask === null ? 0 : Queries.mask[idx.array[3 * ti]]
  }

  // —— 射线 ——
  readonly hitPoint = new THREE.Vector3()
  /** 命中面的法线（朝向射线来的一侧） */
  readonly hitNormal = new THREE.Vector3()
  hitDist = 0
  /** 命中的三角形的屏蔽值（3 = 踏板） */
  hitMask = 0
  private ray = new THREE.Ray()
  private rayFar = 0
  private rayCull = true
  private rayFound = false
  private rp = new THREE.Vector3()

  private rayScore = (box: THREE.Box3): number => {
    const o = this.ray.origin
    const d = this.ray.direction
    let t0 = 0
    let t1 = this.rayFar
    for (let a = 0; a < 3; a++) {
      const oa = a === 0 ? o.x : a === 1 ? o.y : o.z
      const da = a === 0 ? d.x : a === 1 ? d.y : d.z
      const mn = a === 0 ? box.min.x : a === 1 ? box.min.y : box.min.z
      const mx = a === 0 ? box.max.x : a === 1 ? box.max.y : box.max.z
      if (Math.abs(da) < 1e-9) {
        if (oa < mn || oa > mx) return Infinity
      } else {
        let ta = (mn - oa) / da
        let tb = (mx - oa) / da
        if (ta > tb) {
          const t = ta
          ta = tb
          tb = t
        }
        if (ta > t0) t0 = ta
        if (tb < t1) t1 = tb
        if (t0 > t1) return Infinity
      }
    }
    return t0
  }
  private rayBounds = (box: THREE.Box3, _leaf: boolean, score: number | undefined): boolean =>
    (score === undefined ? this.rayScore(box) : score) <= this.rayFar
  private rayTri = (tri: ExtendedTriangle, ti: number): boolean => {
    if (Queries.mask !== null && (this.off(ti) || (!this.solidTreads && this.overhead(ti, tri)))) return false
    const p = this.ray.intersectTriangle(tri.a, tri.b, tri.c, this.rayCull, this.rp)
    if (p === null) return false
    const d = p.distanceTo(this.ray.origin)
    if (d < this.rayFar) {
      this.rayFar = d
      this.rayFound = true
      this.hitPoint.copy(p)
      tri.getNormal(this.hitNormal)
      const idx = this.bvh.geometry.index
      this.hitMask = Queries.mask !== null && idx !== null ? Queries.mask[idx.array[3 * ti]] : 0
    }
    return false
  }
  private rayCb = { intersectsBounds: this.rayBounds, boundsTraverseOrder: this.rayScore, intersectsTriangle: this.rayTri }

  /** 从 (ox,oy,oz) 沿单位方向 (dx,dy,dz) 打一条长 far 的射线。cull = 只算正面。 */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, far: number, cull = true): boolean {
    this.ray.origin.set(ox, oy, oz)
    this.ray.direction.set(dx, dy, dz)
    this.rayFar = far
    this.rayCull = cull
    this.rayFound = false
    this.bvh.shapecast(this.rayCb)
    if (!this.rayFound) return false
    this.hitDist = this.rayFar
    if (this.hitNormal.dot(this.ray.direction) > 0) this.hitNormal.negate()
    return true
  }

  // —— 最近点 ——
  readonly cpPoint = new THREE.Vector3()
  /** 从岩面指向查询点的单位向量：在平面上就是面法线，在棱角处是平滑过渡的“圆角法线” */
  readonly cpDir = new THREE.Vector3()
  cpDist = 0
  private cpQ = new THREE.Vector3()
  private cpBestSq = 0
  private cpFound = false
  private cpTmp = new THREE.Vector3()
  private cpFace = new THREE.Vector3()

  private cpScore = (box: THREE.Box3): number => this.cpTmp.copy(this.cpQ).clamp(box.min, box.max).distanceToSquared(this.cpQ)
  private cpBounds = (box: THREE.Box3, _leaf: boolean, score: number | undefined): boolean =>
    (score === undefined ? this.cpScore(box) : score) < this.cpBestSq
  private cpRef: THREE.Vector3 | null = null
  private cpTri = (tri: ExtendedTriangle, ti: number): boolean => {
    // 镜头不让踏板把它推来推去：射线已经穿过身后的梯级，再按最近点推，就在两级之间上下弹
    if (Queries.mask !== null && (this.off(ti) || (!this.solidTreads && this.maskOf(ti) === 3))) return false
    tri.closestPointToPoint(this.cpQ, this.cpTmp)
    const dsq = this.cpTmp.distanceToSquared(this.cpQ)
    if (dsq < this.cpBestSq) {
      if (this.cpSkip !== null && this.cpSkip(this.cpTmp)) return false
      const ref = this.cpRef
      if (ref && dsq > 1e-8) {
        // 只认和参考法线大致同向的面：背后那一面（比如窄沟的对岸）再近也不算
        const q = this.cpQ
        const c = this.cpTmp
        if ((q.x - c.x) * ref.x + (q.y - c.y) * ref.y + (q.z - c.z) * ref.z < -0.3 * Math.sqrt(dsq)) return false
      }
      this.cpBestSq = dsq
      this.cpFound = true
      this.cpPoint.copy(this.cpTmp)
      tri.getNormal(this.cpFace)
    }
    return false
  }
  private cpCb = { intersectsBounds: this.cpBounds, boundsTraverseOrder: this.cpScore, intersectsTriangle: this.cpTri }

  /**
   * 世界里离 q 最近的点（maxDist 以内）。
   * 给了 ref 时，只考虑“朝向”与 ref 夹角不太大的面（凹角两侧的面法线是突变的，攀爬时靠它不被对面吸过去）。
   */
  closest(q: THREE.Vector3, maxDist: number, ref: THREE.Vector3 | null = null): boolean {
    this.cpRef = ref
    this.cpQ.copy(q)
    this.cpBestSq = maxDist * maxDist
    this.cpFound = false
    this.bvh.shapecast(this.cpCb)
    if (!this.cpFound) return false
    this.cpDist = Math.sqrt(this.cpBestSq)
    if (this.cpDist > 1e-4) {
      this.cpDir.subVectors(this.cpQ, this.cpPoint).multiplyScalar(1 / this.cpDist)
      // 查询点在面的背后（钻进了山体）：法线改用面的正面，距离记成负的
      if (this.cpDir.dot(this.cpFace) < -0.9) {
        this.cpDir.copy(this.cpFace)
        this.cpDist = -this.cpDist
      }
    } else {
      this.cpDir.copy(this.cpFace)
    }
    return true
  }

  // —— 胶囊 ——
  /** 这次推出一共挪了多少 */
  readonly push = new THREE.Vector3()
  contacts = 0
  /** 最“朝上”的接触方向（落地判定用），groundNy = 它的 y */
  readonly groundN = new THREE.Vector3()
  readonly groundP = new THREE.Vector3()
  groundNy = -2
  /** 最深的一处“墙”接触（不能站的面） */
  readonly wallN = new THREE.Vector3()
  readonly wallP = new THREE.Vector3()
  wallDepth = 0
  /** 撞上去的最大法向速度 */
  impact = 0

  private seg = new THREE.Line3()
  private capBox = new THREE.Box3()
  private capR = 0
  private capFlat = false
  private capVel: THREE.Vector3 | null = null
  private capHit = false
  private tp = new THREE.Vector3()
  private cp = new THREE.Vector3()
  private dir = new THREE.Vector3()
  private fn = new THREE.Vector3()

  private capBounds = (box: THREE.Box3): boolean => box.intersectsBox(this.capBox)
  private capTri = (tri: ExtendedTriangle, ti: number): boolean => {
    if (Queries.mask !== null && this.off(ti, tri)) {
      if (this.passing && tri.closestPointToSegment(this.seg, this.tp, this.cp) < this.capR) this.passNow.add(ti)
      return false
    }
    const seg = this.seg
    const r = this.capR
    let dist = tri.closestPointToSegment(seg, this.tp, this.cp)
    if (dist >= r) return false
    const fn = tri.getNormal(this.fn)
    if (fn.lengthSq() < 0.5) return false // 退化三角形
    const dir = this.dir
    if (dist > 1e-5) {
      dir.subVectors(this.cp, this.tp).multiplyScalar(1 / dist)
      // 正对着面的背后贴上来（钻到了单面网格后面）：沿正面法线推出去
      if (dir.dot(fn) < -0.999) {
        dir.copy(fn)
        dist = -dist
      }
    } else {
      // 胶囊的轴线穿过了三角面：沿面法线推，深度取轴线两端到平面的带符号距离
      dir.copy(fn)
      const d0 = fn.x * (seg.start.x - tri.a.x) + fn.y * (seg.start.y - tri.a.y) + fn.z * (seg.start.z - tri.a.z)
      const d1 = fn.x * (seg.end.x - tri.a.x) + fn.y * (seg.end.y - tri.a.y) + fn.z * (seg.end.z - tri.a.z)
      dist = Math.min(d0, d1)
    }
    const depth = Math.min(r - dist, r + 1.2)
    let nx = dir.x
    let ny = dir.y
    let nz = dir.z
    let amount = depth
    if (this.capFlat) {
      // 贴地行走：竖直方向归探地射线管，这里只做水平推出；头顶、脚下的面不理会
      const h = Math.hypot(nx, nz)
      if (h < 0.3) return false
      nx /= h
      nz /= h
      ny = 0
      amount = Math.min(depth / h, depth + 0.25)
    }
    seg.start.x += nx * amount
    seg.start.y += ny * amount
    seg.start.z += nz * amount
    seg.end.x += nx * amount
    seg.end.y += ny * amount
    seg.end.z += nz * amount
    this.capHit = true
    this.contacts++
    if (dir.y > this.groundNy) {
      this.groundNy = dir.y
      this.groundN.copy(dir)
      this.groundP.copy(this.tp)
    }
    if (dir.y < T.walkNy && dir.y > -0.6 && depth > this.wallDepth) {
      this.wallDepth = depth
      this.wallN.copy(dir)
      this.wallP.copy(this.tp)
      this.wallRail = Queries.mask !== null && this.isRail(ti)
    }
    const v = this.capVel
    if (v) {
      const vn = v.x * nx + v.y * ny + v.z * nz
      if (vn < 0) {
        if (-vn > this.impact) this.impact = -vn
        v.x -= nx * vn
        v.y -= ny * vn
        v.z -= nz * vn
      }
    }
    return false
  }
  private capCb = { intersectsBounds: this.capBounds, intersectsTriangle: this.capTri }

  /**
   * 把竖直胶囊从世界里推出来。胶囊占据脚底以上 [bottom, top] 这一段，半径 radius。
   * flat = 只做水平推出。vel 不为空时同时削掉朝接触面里的速度。pos 会被原地修改。
   */
  capsule(pos: THREE.Vector3, bottom: number, top: number, radius: number, flat: boolean, vel: THREE.Vector3 | null): void {
    const sy = pos.y + bottom + radius
    const ey = Math.max(sy + 0.01, pos.y + top - radius)
    this.capR = radius
    this.capFlat = flat
    this.capVel = vel
    this.contacts = 0
    this.groundNy = -2
    this.wallDepth = 0
    this.wallRail = false
    this.impact = 0
    this.push.set(0, 0, 0)
    const seg = this.seg
    seg.start.set(pos.x, sy, pos.z)
    seg.end.set(pos.x, ey, pos.z)
    for (let pass = 0; pass < 3; pass++) {
      const b = this.capBox
      b.min.set(seg.start.x - radius, seg.start.y - radius, seg.start.z - radius)
      b.max.set(seg.end.x + radius, seg.end.y + radius, seg.end.z + radius)
      this.capHit = false
      this.bvh.shapecast(this.capCb)
      if (!this.capHit) break
    }
    this.push.set(seg.start.x - pos.x, seg.start.y - sy, seg.start.z - pos.z)
    pos.add(this.push)
  }

  private ovHit = false
  private ovTri = (tri: ExtendedTriangle, ti: number): boolean => {
    if (Queries.mask !== null && this.off(ti, tri)) return false
    if (tri.closestPointToSegment(this.seg) < this.capR) {
      this.ovHit = true
      return true
    }
    return false
  }
  private ovCb = { intersectsBounds: this.capBounds, intersectsTriangle: this.ovTri }

  /** 胶囊放在这里会不会跟世界重叠（用来检查落脚处有没有容身之地）。 */
  overlaps(x: number, y: number, z: number, bottom: number, top: number, radius: number): boolean {
    const seg = this.seg
    seg.start.set(x, y + bottom + radius, z)
    seg.end.set(x, Math.max(y + bottom + radius + 0.01, y + top - radius), z)
    this.capR = radius
    this.capBox.min.set(x - radius, seg.start.y - radius, z - radius)
    this.capBox.max.set(x + radius, seg.end.y + radius, z + radius)
    this.ovHit = false
    this.bvh.shapecast(this.ovCb)
    return this.ovHit
  }
}

// ───────────────────────────── 控制器 ─────────────────────────────

export class Controller {
  readonly s: PlayerState
  /** 力竭落水、开始下沉时调用（界面可以开始淡出）；真正送回岸边时会发 player:respawn 事件 */
  onDrown: (() => void) | null = null
  /** 当前离世界边缘有多“深”，0 = 在画里，1 = 走到头了 */
  edge = 0
  /**
   * 招式层的钩子（PlayerApi.setActionHook）：每个物理步分派之前问一次，拿到这一步的覆盖。
   * 为 null 时 ov 也是 null，下面所有分支都和原来一样
   */
  hook: ActionHook | null = null
  /**
   * 叠加的移动修正（PlayerApi.addMoveModifier）：和钩子在同一处、每个物理步问一遍。
   * speedScale 并进这一步的覆盖（与钩子给的相乘），staminaScale 乘到 spend() 和上纵的耗气上。空着时逐位照旧
   */
  readonly modifiers: MoveModifier[] = []
  /** 这一步的覆盖 */
  private ov: ActionOverride | null = null
  /** 修正把 speedScale 并进覆盖时用的那一份（不每步分配） */
  private ovMod: ActionOverride = {}
  /** 这一步控制器花的气乘这个（修正的 staminaScale 之积；没有修正时 1） */
  private staminaK = 1

  private g: Game
  private q = Object.assign(new Queries(), { solidTreads: true })

  // —— 输入（每帧锁存，物理步里消费）——
  private inX = 0
  private inY = 0
  private camYaw = 0
  private jumpBuf = 0
  private jumpHeld = false
  private sprintHeld = false
  private dropBuf = 0
  /** 这一步用的移动意图（已经过世界边缘的“劝返”） */
  private wx = 0
  private wz = 0
  private wl = 0

  // —— 计时 ——
  private coyote = 0
  private noGrab = 0
  private pushT = 0
  private sinceSpend = 10
  /** 重落地后的硬直，剩余秒数 / 总秒数 */
  private recover = 0
  private recoverMax = 1
  /** 正在上升的这一跳还能不能被“松手截短” */
  private jumping = false
  private topSpeed: number = T.walkSpeed
  private steepT = 0
  private cliffT = 0
  private wedgeT = 0
  private hitV = 0
  private hitAge = 0
  private safeT = 0
  private lastEdgeSent = 0

  // —— 探地结果 ——
  private gY = 0
  private gN = new THREE.Vector3(0, 1, 0)
  private gWalk = false
  private gTerrain = false

  // —— 水 ——
  private waterLevel = -Infinity
  private inWater = false
  private drownT = -1

  // —— 攀爬 ——
  private anchor = new THREE.Vector3()
  private prevAnchor = new THREE.Vector3()
  private cN = new THREE.Vector3(0, 0, 1)
  private cUp = new THREE.Vector3(0, 1, 0)
  private cRight = new THREE.Vector3(1, 0, 0)
  private cv = new THREE.Vector2()
  private flip = 1
  private leapT = 0
  private leapX = 0
  private leapY = 1
  private leapCool = 0
  private leapSpent = false
  /**
   * 抓上去的那一刻，人的位置和“贴在岩面上的姿势”之间差着一截（在斜坡上尤其多）。
   * 这段差距记在 ease 里，零点几秒内衰减掉，所以抓住时人不会跳一下。
   * 衰减用临界阻尼（easeV 是它的速度）：从静止起步、先快后慢，没有“一扑”的那一下。
   */
  private bUp = new THREE.Vector3(0, 1, 0)
  private ease = new THREE.Vector3()
  private easeV = new THREE.Vector3()
  private easeFrom = new THREE.Vector3()
  private easePending = false
  /** 从崖沿上挂下去的那段弧：进度 0..1（≥1 表示不在进行），起点 */
  private hangT = 1
  private hangFrom = new THREE.Vector3()
  private hangOff = new THREE.Vector3()
  private hangPending = false
  /** 挂下去时还按着的“朝崖外”，在松开之前不当作“往上爬” */
  private hangHold = false

  // —— 翻越 ——
  private mFrom = new THREE.Vector3()
  private mTo = new THREE.Vector3()
  private mDur = 0.5
  private ledge = new THREE.Vector3()

  // —— 滑翔 ——
  private glideOmega = 0
  private dive = 0
  private glideT = 0
  private wind = new THREE.Vector3()

  // —— 其他 ——
  private lastSafe = new THREE.Vector3()
  private hasSafe = false
  private prevYaw = 0
  private stepIndex = 0
  private t1 = new THREE.Vector3()
  private t2 = new THREE.Vector3()
  private t3 = new THREE.Vector3()

  constructor(g: Game, state: PlayerState) {
    this.g = g
    this.s = state
  }

  // ───────────── 对外 ─────────────

  teleport(pos: THREE.Vector3, yaw?: number): void {
    const s = this.s
    const wasGliding = s.move === 'glide'
    s.position.copy(pos)
    s.velocity.set(0, 0, 0)
    if (yaw !== undefined) s.yaw = yaw
    this.prevYaw = s.yaw
    s.turnRate = 0
    s.glide = 0
    s.mantle = 0
    s.landing = 0
    s.speed = 0
    s.sprinting = false
    s.airTime = 0
    s.climbVel.set(0, 0)
    s.groundNormal.set(0, 1, 0)
    s.wish.set(0, 0, 0)
    this.jumpBuf = 0
    this.dropBuf = 0
    this.coyote = 0
    this.noGrab = 0
    this.pushT = 0
    this.recover = 0
    this.jumping = false
    this.topSpeed = T.walkSpeed
    this.steepT = 0
    this.wedgeT = 0
    this.hitV = 0
    this.easePending = false
    this.ease.set(0, 0, 0)
    this.easeV.set(0, 0, 0)
    this.hangT = 1
    this.hangHold = false
    this.leapT = 0
    this.leapCool = 0
    this.cv.set(0, 0)
    this.glideOmega = 0
    this.dive = 0
    this.drownT = -1
    this.inWater = false
    this.stepIndex = Math.floor(s.gait * 2)
    if (wasGliding) this.g.events.emit('glide:close', {})
    s.grounded = false
    // 脚下不远就是能站的地：直接站好，不必再“落”一次
    const bvh = this.g.world.collider
    if (bvh) {
      this.q.bvh = bvh
      if (this.probe(pos.x, pos.y, pos.z, 0.5, 1.2) && this.gWalk) {
        s.position.y = this.gY
        s.grounded = true
        s.groundNormal.copy(this.gN)
      }
    }
    this.setState(s.grounded ? 'ground' : 'air')
    this.sampleWater()
    this.inWater = s.waterDepth > 0.05
    if (!this.inWater) {
      this.lastSafe.copy(s.position)
      this.hasSafe = true
    }
  }

  /** 每帧调用一次（在物理步之前）：把输入锁存下来。 */
  frame(_dt: number, camYaw: number): void {
    const s = this.s
    const input = this.g.input
    this.camYaw = camYaw
    if (!s.control || this.drownT >= 0) {
      this.inX = 0
      this.inY = 0
      this.jumpHeld = false
      this.sprintHeld = false
      this.jumpBuf = 0
      this.dropBuf = 0
      return
    }
    this.inX = input.move.x
    this.inY = input.move.y
    this.jumpHeld = input.down('jump')
    this.sprintHeld = input.down('sprint')
    if (input.pressed('jump')) this.jumpBuf = T.jumpBuffer
    if (input.pressed('drop')) this.dropBuf = 0.12
    // 意图也在这里按这一帧的摇杆算一次。招式层（action.update）紧接着读 state.wish 定让的方向、出笔的朝向；
    // 原来 wish 要等下一个物理步才更新，同一帧按下“左 + C”是往后撤（用的是上一帧的摇杆：没推）
    this.computeWish()
  }

  fixedUpdate(dt: number): void {
    const s = this.s
    const bvh = this.g.world.collider
    if (!bvh) return
    this.q.bvh = bvh
    // 攀爬、翻沿时栏杆不拦身子（见 Queries.mask）
    this.q.hands = s.move === 'climb' || s.move === 'mantle'
    this.q.feet = s.move === 'ground' || s.move === 'still'
    this.q.stepTreads()

    s.stateTime += dt
    this.jumpBuf -= dt
    this.dropBuf -= dt
    this.coyote -= dt
    this.noGrab -= dt
    this.leapCool -= dt
    this.sinceSpend += dt
    if (this.recover > 0) this.recover -= dt

    this.sampleWater()
    this.computeWish()
    this.askHook(dt)

    if (this.drownT >= 0) this.stepDrown(dt)
    else {
      switch (s.move) {
        case 'ground':
        case 'still':
          this.stepGround(dt)
          break
        case 'slide':
          this.stepSlide(dt)
          break
        case 'air':
        case 'glide':
          this.stepAir(dt)
          break
        case 'climb':
          this.stepClimb(dt)
          break
        case 'mantle':
          this.stepMantle(dt)
          break
        case 'swim':
          this.stepSwim(dt)
          break
      }
    }
    this.finish(dt)
  }

  // ───────────── 公共小件 ─────────────

  /** 问招式层这一步要怎样（没设钩子：ov = null，什么都不变） */
  private askHook(dt: number): void {
    this.staminaK = 1
    if (!this.hook && this.modifiers.length === 0) {
      this.ov = null
      return
    }
    let ov: ActionOverride | null = null
    if (this.hook) {
      try {
        ov = this.hook(this.s.move, dt) ?? null
      } catch (err) {
        console.warn('[controller] 招式层的钩子出错，撤掉', err)
        this.hook = null
      }
    }
    if (this.modifiers.length) ov = this.applyModifiers(ov)
    this.ov = ov
    // 顶着墙也不抓：借“刚松手、暂时不抓”的计时，这一步算还没到（所有抓墙的地方都看它）
    if (ov && ov.noGrab && this.noGrab <= 0) this.noGrab = 1e-6
  }

  /** 叠加的移动修正：速度倍率并进覆盖（返回这一步实际用的覆盖），耗气倍率记进 staminaK */
  private modScratch: MoveModifier[] = []
  private applyModifiers(ov: ActionOverride | null): ActionOverride | null {
    let sk = 1
    let stk = 1
    // 拷到复用的数组（出错的会被撤掉），不每个子步 slice 一次
    const list = this.modScratch
    list.length = 0
    for (let i = 0; i < this.modifiers.length; i++) list.push(this.modifiers[i])
    for (const fn of list) {
      let r: ReturnType<MoveModifier> = null
      try {
        r = fn(this.s.move)
      } catch (err) {
        console.warn('[controller] 移动修正出错，撤掉', err)
        const i = this.modifiers.indexOf(fn)
        if (i >= 0) this.modifiers.splice(i, 1)
        continue
      }
      if (!r) continue
      if (r.speedScale !== undefined && Number.isFinite(r.speedScale)) sk *= Math.max(0, r.speedScale)
      if (r.staminaScale !== undefined && Number.isFinite(r.staminaScale)) stk *= Math.max(0, r.staminaScale)
    }
    this.staminaK = stk
    if (sk === 1) return ov
    const m = this.ovMod
    for (const k in m) delete (m as Record<string, unknown>)[k]
    if (ov) Object.assign(m, ov)
    m.speedScale = (ov && ov.speedScale !== undefined ? ov.speedScale : 1) * sk
    return m
  }

  /** 覆盖里管朝向的部分：管了返回 true（转身锁，或朝给定的 yaw 转） */
  private faceOv(ov: ActionOverride, dt: number, rate: number): boolean {
    if (ov.turnLock) return true
    const y = ov.yaw
    if (y === undefined || y === null || !Number.isFinite(y)) return false
    const r = ov.turnRate ?? rate
    this.s.yaw = r === Infinity ? y : dampAngle(this.s.yaw, y, r, dt)
    return true
  }

  /** 覆盖里的水平速度：直接设成，或按给的加速度去追 */
  private velOv(v: THREE.Vector3, ov: ActionOverride, dt: number): void {
    const o = ov.vel!
    if (ov.accel === undefined) {
      v.x = o.x
      v.z = o.z
      return
    }
    let ex = o.x - v.x
    let ez = o.z - v.z
    const el = Math.hypot(ex, ez)
    const maxDv = ov.accel * dt
    if (el > maxDv) {
      ex *= maxDv / el
      ez *= maxDv / el
    }
    v.x += ex
    v.z += ez
  }

  private setState(to: MoveState): void {
    const s = this.s
    if (s.move === to) return
    const from = s.move
    s.move = to
    s.stateTime = 0
    this.g.events.emit('player:state', { from, to })
  }

  private sampleWater(): void {
    const s = this.s
    this.waterLevel = this.g.world.waterLevelAt(s.position.x, s.position.z)
    s.waterDepth = this.waterLevel > s.position.y ? this.waterLevel - s.position.y : 0
  }

  /** 相机朝向下的移动意图；靠近世界边缘时被渐渐掰回画里。 */
  private computeWish(): void {
    const s = this.s
    const sin = Math.sin(this.camYaw)
    const cos = Math.cos(this.camYaw)
    let wx = cos * this.inX - sin * this.inY
    let wz = -sin * this.inX - cos * this.inY

    const R0 = this.g.world.layout.playRadius
    const r = Math.hypot(s.position.x, s.position.z)
    const a = saturate((r - R0) / T.edgeBand)
    this.edge = a
    if (a > 0 && r > 1) {
      // 径向朝外的分量按进度削掉，再添一点朝里的意图：走到尽头时，不管怎么推都是在往回走
      const rx = s.position.x / r
      const rz = s.position.z / r
      const out = wx * rx + wz * rz
      const k = a * a * (3 - 2 * a)
      if (out > 0) {
        wx -= rx * out * k
        wz -= rz * out * k
      }
      const back = a * a * 0.85
      wx -= rx * back
      wz -= rz * back
      const l = Math.hypot(wx, wz)
      if (l > 1) {
        wx /= l
        wz /= l
      }
    }
    this.wx = wx
    this.wz = wz
    this.wl = Math.hypot(wx, wz)
    s.wish.set(wx, 0, wz)
  }

  /** 世界边缘：朝外的速度有一个随深入程度降到零的上限，所以怎么也走不出去，却感觉不到墙。 */
  private edgeLimit(v: THREE.Vector3): void {
    const a = this.edge
    if (a <= 0) return
    const p = this.s.position
    const r = Math.hypot(p.x, p.z)
    if (r < 1) return
    const rx = p.x / r
    const rz = p.z / r
    const out = v.x * rx + v.z * rz
    const cap = 16 * (1 - a) * (1 - a) - 2.5 * a * a
    if (out > cap) {
      v.x -= rx * (out - cap)
      v.z -= rz * (out - cap)
    }
  }

  private spend(amount: number): void {
    const s = this.s
    if (amount <= 0) return
    if (this.staminaK !== 1) amount *= this.staminaK
    this.sinceSpend = 0
    s.stamina -= amount
    if (s.stamina <= 0) {
      s.stamina = 0
      if (!s.exhausted) {
        s.exhausted = true
        this.g.events.emit('player:exhausted', {})
      }
    }
  }

  /** 打着：交战中或锁着目标 */
  private fighting(): boolean {
    const c = this.g.combat
    return !!c && (c.engaged || c.lock !== null)
  }

  private canExert(): boolean {
    return !this.s.exhausted && this.s.stamina > 0
  }

  /**
   * 探地：从脚底上方 up 处朝下打一条射线，最多到脚底以下 down。
   * 结果：gY 地面高度、gN 法线（地形用平滑法线，其余用面法线）、gWalk 能不能站。
   */
  private probe(x: number, y: number, z: number, up: number, down: number): boolean {
    const q = this.q
    // 走着时齐膝以下的踏板身子不拦（见 Queries.mask 的 3）：探地也得够到那么高，不然人会走进板里去
    // （身子放过的是顶面低于下球心 0.1 米的板：stepUp + R - 0.1，这里多够 0.02）
    const reach = T.stepUp + R - 0.08
    const tread = Queries.mask !== null && q.feet && up > 0.4 && up < reach &&
      q.raycast(x, y + reach, z, 0, -1, 0, reach - up + 0.02, true) && q.hitMask === 3
    if (!tread && !q.raycast(x, y + up, z, 0, -1, 0, up + down, true)) return false
    this.gY = q.hitPoint.y
    this.gTerrain = this.standNormal(x, z, this.gY, q.hitNormal, this.gN)
    this.gWalk = this.gN.y >= T.walkNy
    return true
  }

  /**
   * 脚下这块地“算多陡”，写入 out；返回它是不是地形。
   * 地形用世界给的平滑法线（±一格的差分）：它和画出来的山势一致——画成坡的能走，画成岩壁的要爬——
   * 也不会因为三角面的朝向一格一变而忽走忽停。但平滑法线看不见窄的平台：脚下这一片三角面
   * 本身明明是平的（岩壁上的歇脚处、层岩的台面），就按面法线算，站得住。
   * 布景（亭台、桥、石头）没有平滑法线，一律用面法线。
   */
  private standNormal(x: number, z: number, y: number, face: THREE.Vector3, out: THREE.Vector3): boolean {
    const w = this.g.world
    const fx = face.x
    const fy = face.y
    const fz = face.z
    w.normalAt(x, z, out)
    // 打中的是不是地形：和高度图对一下。坡越陡，双线性高度和三角面差得越多，容差跟着放宽
    if (Math.abs(y - w.heightAt(x, z)) > 0.15 + 0.4 * (1 - out.y)) {
      out.set(fx, fy, fz)
      return false
    }
    if (out.y < T.walkNy && fy >= T.flatNy) out.set(fx, fy, fz)
    return true
  }

  private surfaceHere(): SurfaceKind {
    const p = this.s.position
    if (this.gTerrain) return this.g.world.surfaceAt(p.x, p.z)
    if (this.s.waterDepth > 0.05) return 'water'
    // 布景的碰撞体不带材质信息：平整的当木板（亭台、桥、台阶），其余当石头
    return this.gN.y > 0.97 ? 'wood' : 'rock'
  }

  private closeGlide(): void {
    const s = this.s
    if (s.move !== 'glide') return
    this.g.events.emit('glide:close', {})
    this.setState('air')
  }

  // ───────────── 地面 ─────────────

  private jump(scale = 1): void {
    const s = this.s
    s.velocity.y = T.jumpSpeed * scale
    s.grounded = false
    this.jumping = true
    this.jumpBuf = 0
    this.coyote = 0
    this.pushT = 0
    this.g.events.emit('player:jump', { pos: s.position.clone() })
    this.setState('air')
  }

  private toAir(coyote: boolean): void {
    const s = this.s
    s.grounded = false
    this.coyote = coyote ? T.coyote : 0
    this.jumping = false
    this.setState('air')
  }

  private toGround(impact: number): void {
    const s = this.s
    const wasGliding = s.move === 'glide'
    if (this.hitV > impact && s.move === 'air') impact = this.hitV
    this.hitV = 0
    if (wasGliding) this.g.events.emit('glide:close', {})
    s.grounded = true
    s.velocity.y = 0
    this.jumping = false
    this.wedgeT = 0
    this.topSpeed = Math.max(T.walkSpeed, Math.min(T.sprintSpeed, Math.hypot(s.velocity.x, s.velocity.z)))
    if (impact > 1.5) {
      const land = smoothstep(3, 26, impact)
      s.landing = Math.max(s.landing, 0.08 + 0.92 * land)
      // 落得越重，脚下越“吃”住；从很高的地方落下来要缓一下才能迈步
      const keep = 1 - 0.55 * land
      s.velocity.x *= keep
      s.velocity.z *= keep
      if (impact > 23) {
        this.recoverMax = lerp(0.3, 0.75, saturate((impact - 23) / 15))
        this.recover = this.recoverMax
      }
      this.g.events.emit('player:land', { pos: s.position.clone(), speed: impact, surface: this.surfaceHere() })
    }
    this.setState('ground')
  }

  private stepGround(dt: number): void {
    const s = this.s
    const v = s.velocity
    const pos = s.position
    const q = this.q

    const stunned = this.recover > 0
    const ov = this.ov
    if (this.jumpBuf > 0 && !stunned && !(ov && ov.noJump)) {
      // 水没过腰时跳不高
      this.jump(1 - 0.45 * smoothstep(0.4, 1.1, s.waterDepth))
      this.stepAir(dt)
      return
    }
    // “松手”键这一步归招式层（地面上的“让”）
    if (ov && ov.noDrop) this.dropBuf = 0
    // 站在崖沿上按 C：转身挂到崖沿下面去（往下爬）
    if (this.dropBuf > 0 && !stunned && s.control) {
      this.dropBuf = 0
      if (this.canExert() && this.tryHangDown()) return
    }

    // —— 期望速度 ——
    const wl = this.wl
    const wade = smoothstep(0.15, 1.1, s.waterDepth)
    const sprint = this.sprintHeld && wl > 0.5 && this.canExert() && s.waterDepth < 0.6 && !stunned && !(ov && ov.noSprint)
    s.sprinting = sprint
    const wantTop = sprint ? T.sprintSpeed : T.walkSpeed
    this.topSpeed += clamp(wantTop - this.topSpeed, -14 * dt, T.sprintRamp * dt)
    let top = this.topSpeed * (1 - 0.5 * wade)
    if (stunned) top *= 0.15 + 0.5 * (1 - this.recover / this.recoverMax)
    const n = s.groundNormal
    if (wl > 0.01) {
      const rise = -(n.x * this.wx + n.z * this.wz) / (Math.max(n.y, 0.3) * wl)
      // 上坡：沿坡面的速度随坡度降下来（最陡的可走坡上，竖直方向的速度和攀爬差不多，两者衔接得上）
      if (rise > 0) top *= (1 - T.uphillSlow * Math.pow(saturate(rise), 1.3)) / Math.sqrt(1 + rise * rise)
    }
    if (ov && ov.speedScale !== undefined) top *= ov.speedScale
    const ovel = ov && ov.vel ? ov.vel : null
    const tx = ovel ? ovel.x : this.wx * top
    const tz = ovel ? ovel.z : this.wz * top

    // —— 加减速：速度向量以有限的加速度追目标 ——
    const sp = Math.hypot(v.x, v.z)
    const heavy = saturate((sp - T.walkSpeed) / (T.sprintSpeed - T.walkSpeed))
    let acc = wl < 0.05 ? lerp(T.brake, T.brakeSprint, heavy) : lerp(T.accel, T.accelSprint, heavy)
    if (wl >= 0.05 && sp > 0.5 && (v.x * this.wx + v.z * this.wz) / (sp * wl) < -0.2) acc *= 1.5 // 掉头更利索
    const v0x = v.x
    const v0z = v.z
    let ex = tx - v.x
    let ez = tz - v.z
    const el = Math.hypot(ex, ez)
    // 速度覆盖：没给加速度就是这一步直接到
    const maxDv = ovel ? (ov!.accel === undefined ? Infinity : ov!.accel * dt) : acc * dt
    if (el > maxDv) {
      ex *= maxDv / el
      ez *= maxDv / el
    }
    v.x += ex
    v.z += ez
    v.y = 0
    this.edgeLimit(v)
    if (sprint) this.spend(T.sprintDrain * dt)

    // —— 位移，挡墙 ——
    // 位移按这一步首尾速度的平均（梯形积分）：起步、刹车的距离不随物理步长变
    const ox = pos.x
    const oz = pos.z
    pos.x += 0.5 * (v0x + v.x) * dt
    pos.z += 0.5 * (v0z + v.z) * dt
    q.capsule(pos, T.stepUp, H, R, true, v)
    let wallX = 0
    let wallZ = 0
    let wallHit = false
    if (q.wallDepth > 0 && !q.wallRail) {
      const h = Math.hypot(q.wallN.x, q.wallN.z)
      if (h > 0.3) {
        wallX = q.wallN.x / h
        wallZ = q.wallN.z / h
        wallHit = true
      }
    }

    // —— 探地 ——
    let found = this.probe(pos.x, pos.y, pos.z, T.stepUp + 0.1, T.snapDown)
    let steepBlock = false
    // 前面的地越来越陡、而且是在往上走：
    //   · 还站得住、但已经贴近界线（山脚的坡是渐渐变陡的）——朝坡里的那部分位移按余量打折，
    //     人于是平顺地慢下来、停在界线前，沿着坡脚横着走不受影响；
    //   · 已经站不住——当成一堵墙，退掉朝坡里的位移；还不行就往外让一点；实在不行才原地站住。
    let lnx = 0
    let lnz = 0
    for (let pass = 0; pass < 3; pass++) {
      if (!found || this.gY <= pos.y + 1e-4 || this.gN.y >= T.walkNy + T.steepBand) break
      const hard = !this.gWalk
      if (hard && this.kerbAhead(pos.x - ox, pos.z - oz)) break
      // “朝外”= 坡变缓的方向。地形上取“陡不陡”本身的梯度：沿着它的等值线横移，陡度不变，
      // 所以不会一点点蹭进站不住的地方；布景（平面拼成的）就用面法线的水平方向。
      let nx = 0
      let nz = 0
      if (this.gTerrain && this.easeDir(pos.x, pos.z)) {
        nx = this.t3.x
        nz = this.t3.z
      } else {
        const h = Math.hypot(this.gN.x, this.gN.z)
        if (h < 1e-3) break
        nx = this.gN.x / h
        nz = this.gN.z / h
      }
      // 同一面坡的“打折”只做一次；换了一面（坡脚的凹角里两面坡夹着）才接着处理
      if (!hard && pass > 0 && nx * lnx + nz * lnz > 0.9) break
      lnx = nx
      lnz = nz
      const keep = hard ? 0 : (this.gN.y - T.walkNy) / T.steepBand
      const into = (pos.x - ox) * nx + (pos.z - oz) * nz
      if (into < 0) {
        pos.x -= nx * into * (1 - keep)
        pos.z -= nz * into * (1 - keep)
      }
      const vi = v.x * nx + v.z * nz
      if (vi < 0) {
        v.x -= nx * vi * (1 - keep)
        v.z -= nz * vi * (1 - keep)
      }
      if (hard && pass > 0) {
        pos.x += nx * 0.03 * pass
        pos.z += nz * 0.03 * pass
      }
      if (keep < 0.5) {
        steepBlock = true
        if (!wallHit) {
          wallX = nx
          wallZ = nz
          wallHit = true
        }
      }
      found = this.probe(pos.x, pos.y, pos.z, T.stepUp + 0.1, T.snapDown)
    }
    if (found && !this.gWalk && this.gY > pos.y + 1e-4 && !this.kerbAhead(pos.x - ox, pos.z - oz)) {
      // 怎么都挪不动：原地站住（速度清零，免得原地踏步）
      pos.x = ox
      pos.z = oz
      v.x = 0
      v.z = 0
      found = this.probe(pos.x, pos.y, pos.z, T.stepUp + 0.1, T.snapDown)
    }
    if (!found) {
      // 脚下空了：走出了边缘
      v.y = Math.min(3, -(n.x * v.x + n.z * v.z) / Math.max(n.y, 0.3))
      this.toAir(true)
      return
    }

    // —— 脚贴地：上台阶很快但不是瞬移，下坡紧跟 ——
    const dy = this.gY - pos.y
    const rate = Math.max(5.5, sp * 1.5) * dt
    pos.y += dy > 0 ? Math.min(dy, rate) : Math.max(dy, -rate * 1.2)
    const gn = s.groundNormal
    const kN = 1 - Math.exp(-20 * dt)
    gn.x += (this.gN.x - gn.x) * kN
    gn.y += (this.gN.y - gn.y) * kN
    gn.z += (this.gN.z - gn.z) * kN
    gn.normalize()
    v.y = -(gn.x * v.x + gn.z * v.z) / Math.max(gn.y, 0.3)
    s.surface = this.surfaceHere()
    s.grounded = true

    // —— 站到了陡坡上：滑；陡到了崖的程度（走出崖沿、踩到崖壁上）：不是滑，是掉下去 ——
    if (!this.gWalk && gn.y < T.walkNy - 0.03) {
      this.steepT += dt
      if (this.steepT > 0.06) {
        this.steepT = 0
        if (this.gN.y < T.slideNy) {
          v.y = Math.min(v.y, 0)
          this.toAir(true)
          return
        }
        this.setState('slide')
        return
      }
    } else this.steepT = 0

    // —— 水深了：浮起来 ——
    if (this.waterLevel - this.gY >= T.swimEnter && s.waterDepth >= T.floatDepth) {
      this.toSwim()
      return
    }

    // —— 朝向 ——（招式层可以锁住，或者给一个要转向的 yaw）
    if (!(ov && this.faceOv(ov, dt, T.turnLambda))) {
      if (wl > 0.1 && !stunned) s.yaw = dampAngle(s.yaw, Math.atan2(-this.wx, -this.wz), T.turnLambda, dt)
    }

    // —— 顶着墙推一会儿：抓上去 ——
    // “顶着”的意思是：推着方向，却被墙（或太陡的坡）拦得走不出该有的路程。
    // 贴着墙斜着蹭过去时路程大半还在，不算；被两面坡夹在凹角里时哪面都不正对，但寸步难行，算。
    let pushing = false
    if ((wallHit || steepBlock) && wl > 0.5) {
      const made = ((pos.x - ox) * this.wx + (pos.z - oz) * this.wz) / wl
      if (made < 0.6 * top * wl * dt) pushing = true
    }
    if (pushing) this.pushT += dt
    else this.pushT = Math.max(0, this.pushT - dt * 3)
    // 打着的时候顶久一点才抓，出招、让的时候不抓（T.grabPushFight）
    const fight = this.fighting()
    const need = fight ? T.grabPushFight : T.grabPush
    if (this.pushT > need && this.canExert() && this.noGrab <= 0 && !(fight && s.action)) {
      if (this.tryGrab(true, 1.0, steepBlock)) return
      this.pushT = need * 0.5
    }

    // —— 步态 ——
    const moved = Math.hypot(v.x, v.z)
    if (moved > 0.2) s.gait += (moved * dt) / (1.0 + 0.23 * moved)
    this.setState(!s.control && moved < 0.2 ? 'still' : 'ground')
  }

  /** 地形在 (x,z) 附近朝哪个水平方向变缓（法线 y 的梯度方向），写入 t3。几乎是平面时返回 false。 */
  private easeDir(x: number, z: number): boolean {
    const w = this.g.world
    const d = 0.6
    const t = this.t3
    const gx = w.normalAt(x + d, z, t).y - w.normalAt(x - d, z, t).y
    const gz = w.normalAt(x, z + d, t).y - w.normalAt(x, z - d, t).y
    const l = Math.hypot(gx, gz)
    if (l < 2e-3) return false
    t.set(gx / l, 0, gz / l)
    return true
  }

  /**
   * 布景上常有斜着的矮坎（比如石阶的倒角）：射线正好落在斜面上时不该被当成陡坡挡住。
   * 往前一点如果就是够得着的平地，算台阶。地形本身不走这条路。
   */
  private kerbAhead(dx: number, dz: number): boolean {
    if (this.gTerrain) return false
    const l = Math.hypot(dx, dz)
    if (l < 1e-5) return false
    const p = this.s.position
    const q = this.q
    const x = p.x + (dx / l) * 0.35
    const z = p.z + (dz / l) * 0.35
    if (!q.raycast(x, p.y + T.stepUp + 0.1, z, 0, -1, 0, T.stepUp + 0.1, true)) return false
    return q.hitNormal.y >= T.walkNy && q.hitPoint.y > p.y
  }

  // ───────────── 陡坡滑落 ─────────────

  private stepSlide(dt: number): void {
    const s = this.s
    const v = s.velocity
    const pos = s.position
    const n = s.groundNormal
    s.sprinting = false

    const h = Math.hypot(n.x, n.z)
    // 顺坡朝下的水平方向
    const dx = h > 1e-3 ? n.x / h : 0
    const dz = h > 1e-3 ? n.z / h : 0

    if (this.jumpBuf > 0) {
      // 从坡上蹬出去：朝外、朝上
      v.x += dx * 2.2
      v.z += dz * 2.2
      this.jump(0.9)
      this.noGrab = 0.2
      this.stepAir(dt)
      return
    }

    // 顺坡加速到一个随坡度而定的速度；朝上推是“蹬住”，朝下推是放开滑
    const steep = saturate((T.walkNy - n.y) / 0.35)
    const along = this.wx * dx + this.wz * dz
    let target = lerp(T.slideSpeedMin, T.slideSpeedMax, steep)
    target *= along < 0 ? 1 + 0.5 * along : 1 + 0.2 * along
    const lx = this.wx - dx * along
    const lz = this.wz - dz * along
    const tx = dx * target + lx * T.slideSteer
    const tz = dz * target + lz * T.slideSteer
    let ex = tx - v.x
    let ez = tz - v.z
    const el = Math.hypot(ex, ez)
    const maxDv = T.slideAccel * dt
    if (el > maxDv) {
      ex *= maxDv / el
      ez *= maxDv / el
    }
    v.x += ex
    v.z += ez
    this.edgeLimit(v)

    pos.x += v.x * dt
    pos.z += v.z * dt
    this.q.capsule(pos, T.stepUp, H, R, true, v)

    if (!this.probe(pos.x, pos.y, pos.z, T.stepUp + 0.3, 0.7)) {
      v.y = -(n.x * v.x + n.z * v.z) / Math.max(n.y, 0.25)
      this.toAir(false)
      return
    }
    // 坡陡成了崖：离开坡面往下掉（贴着崖壁“滑”下几十米既不像样，落地也没有分量）
    // （要连着陡一小会儿才算：陡坡上偶尔一片更陡的三角面不该把人弹起来）
    if (this.gN.y < T.slideNy) this.cliffT += dt
    else this.cliffT = 0
    if (this.cliffT > 0.05) {
      this.cliffT = 0
      v.y = -(n.x * v.x + n.z * v.z) / Math.max(n.y, 0.25)
      this.toAir(false)
      return
    }
    pos.y = this.gY
    const kN = 1 - Math.exp(-16 * dt)
    n.x += (this.gN.x - n.x) * kN
    n.y += (this.gN.y - n.y) * kN
    n.z += (this.gN.z - n.z) * kN
    n.normalize()
    v.y = -(n.x * v.x + n.z * v.z) / Math.max(n.y, 0.25)
    s.surface = this.surfaceHere()
    s.grounded = true
    const sp = Math.hypot(v.x, v.z)
    if (sp > 0.5) s.yaw = dampAngle(s.yaw, Math.atan2(-v.x, -v.z), 8, dt)

    // 滑到能站的地方：站住（带着余速滑两步）
    if (this.gWalk && n.y >= T.walkNy + 0.015) {
      this.steepT += dt
      if (this.steepT > 0.08) {
        this.steepT = 0
        this.topSpeed = clamp(sp, T.walkSpeed, T.sprintSpeed)
        this.setState('ground')
        return
      }
    } else this.steepT = 0

    if (this.waterLevel - this.gY >= T.swimEnter && s.waterDepth >= T.floatDepth) {
      this.toSwim()
      return
    }

    // 朝坡上推：抓住
    if (this.wl > 0.5 && along / this.wl < -0.5) this.pushT += dt
    else this.pushT = Math.max(0, this.pushT - dt * 3)
    const fight = this.fighting()
    if (this.pushT > (fight ? T.grabPushFight : 0.12) && this.canExert() && this.noGrab <= 0 && !(fight && this.s.action)) {
      if (this.tryGrab(true, 1.0, true)) return
      this.pushT = 0
    }
  }

  // ───────────── 腾空与滑翔 ─────────────

  private canOpen(): boolean {
    const s = this.s
    if (!this.canExert() || s.waterDepth > 0.2 || s.airTime < 0.1) return false
    // 离地太近不开伞
    return !this.q.raycast(s.position.x, s.position.y + 0.3, s.position.z, 0, -1, 0, 0.3 + T.glideMinHeight, true)
  }

  private stepAir(dt: number): void {
    const s = this.s
    const v = s.velocity
    const pos = s.position
    const q = this.q
    s.sprinting = false
    const ov = this.ov

    // —— 按键 ——
    if (this.jumpBuf > 0 && !(ov && ov.noJump)) {
      if (s.move === 'air' && this.coyote > 0) {
        this.jump()
      } else if (s.move === 'glide') {
        if (this.glideT > 0.2) {
          this.closeGlide()
          this.jumpBuf = 0
        }
      } else if (this.canOpen()) {
        this.jumpBuf = 0
        this.glideT = 0
        this.glideOmega = 0
        this.dive = 0
        this.jumping = false
        this.setState('glide')
        this.g.events.emit('glide:open', {})
      }
    }
    if (ov && ov.noDrop) this.dropBuf = 0
    if (this.dropBuf > 0 && s.move === 'glide') {
      this.closeGlide()
      this.dropBuf = 0
    }
    // 坠：招式层要收伞
    if (ov && ov.closeGlide) this.closeGlide()
    const gliding = s.move === 'glide'
    if (gliding) {
      this.glideT += dt
      s.glide = Math.min(1, s.glide + dt / T.glideOpenTime)
      this.spend(T.glideDrain * dt)
      if (s.exhausted) this.closeGlide()
    } else if (s.glide > 0) s.glide = Math.max(0, s.glide - dt / T.glideCloseTime)

    // —— 松开跳键：截短这一跳 ——
    if (this.jumping) {
      if (v.y <= 0) this.jumping = false
      else if (!this.jumpHeld) {
        v.y *= T.jumpCut
        this.jumping = false
      }
    }

    // —— 竖直方向 ——
    const sub = this.waterLevel > pos.y ? this.waterLevel - pos.y : 0
    const k = s.glide * s.glide
    let ay = -(v.y > 0 && this.jumping ? T.gravityRise : T.gravityFall)
    let windX = 0
    let windZ = 0
    if (s.glide > 0) {
      const w = this.g.env.windAt(pos, this.wind)
      windX = w.x * 0.7 * s.glide
      windZ = w.z * 0.7 * s.glide
      const diving = gliding && this.sprintHeld
      // 压下去要一点时间，松开时很快抬头（拉平的那一下才来得及）
      this.dive = damp(this.dive, diving ? 1 : 0, diving ? 4 : 9, dt)
      const hs = Math.hypot(v.x - windX, v.z - windZ)
      // 俯冲攒下的速度，拉平时换回一点升力（一个小小的上扬）
      const flare = clamp(0.8 * (hs - T.glideSpeed), 0, 3.4) * (1 - this.dive)
      const lift = Math.max(0, w.y)
      // 急转弯要多掉一点高度
      const bank = 1 + 0.35 * Math.min(1, Math.abs(this.glideOmega) / T.glideTurn)
      const sink = lerp(T.glideSink * bank, T.diveSink, this.dive) * (1 - saturate(lift / 3))
      const vT = -sink + flare + w.y
      // 比目标快（在往下掉）：按“开伞”的劲道收住；比目标慢：俯冲时较快地压下去，其余（出了上升气流）慢慢沉
      const ag = -(v.y < vT ? T.glideArrest : lerp(2.2, 4.5, this.dive)) * (v.y - vT)
      ay = lerp(ay, ag, k)
    }
    const vy0 = v.y
    v.y += ay * dt
    if (sub > 0) v.y = damp(v.y, -1.2, 6 * saturate(sub / 0.5), dt) // 入水：水把下坠接住
    if (v.y < -T.terminal) v.y = -T.terminal
    if (ov && ov.vy !== undefined && ov.vy !== null) v.y = ov.vy

    // —— 水平方向 ——
    const wl = this.wl
    const v0x = v.x
    const v0z = v.z
    if (gliding) {
      // 伞下靠转向来控制：身体朝意图方向压过去，速度跟着朝向走，带一点侧滑
      let wT = 0
      if (wl > 0.1 && !(ov && ov.turnLock)) {
        const lim = lerp(T.glideTurn, T.glideTurn * 0.65, this.dive) * (0.35 + 0.65 * wl)
        wT = clamp(angleDelta(s.yaw, Math.atan2(-this.wx, -this.wz)) * 4, -lim, lim)
      }
      this.glideOmega = damp(this.glideOmega, wT, 6, dt)
      const dYaw = this.glideOmega * dt
      s.yaw += dYaw
      // 不推方向：慢慢停住，悬着往下飘（方便对准落点、待在上升气流里）
      const spT = (wl > 0.1 ? lerp(4, T.glideSpeed, wl) : 0) + (T.diveSpeed - T.glideSpeed) * this.dive
      const fx = -Math.sin(s.yaw)
      const fz = -Math.cos(s.yaw)
      // 速度跟着朝向一起转（留一点侧滑），转弯因此是一道带倾侧的弧，而不是原地打转
      const ca = Math.cos(dYaw * 0.9)
      const sa = Math.sin(dYaw * 0.9)
      const ax0 = v.x - windX
      const az0 = v.z - windZ
      const ax = ax0 * ca + az0 * sa
      const az = -ax0 * sa + az0 * ca
      const hs = Math.hypot(ax, az)
      let ex = fx * spT - ax
      let ez = fz * spT - az
      const el = Math.hypot(ex, ez)
      // 比巡航快时只有一点点风阻（多出来的速度主要靠“拉平”换成高度），慢时较快地补上
      const maxDv = (hs > spT + 0.5 ? (wl > 0.1 ? 1.2 : 5) : 9) * (0.3 + 0.7 * k) * dt
      if (el > maxDv) {
        ex *= maxDv / el
        ez *= maxDv / el
      }
      let nx = ax + ex
      let nz = az + ez
      // 能量账：巡航以上的速度只能拿高度换（比正常下沉多掉的那部分高度变成速度）；
      // 拉平时比正常下沉少掉的高度，要从速度里付，而且只有八成五的效率。所以俯冲—拉平怎么倒腾都不会白赚航程。
      const g = 9.81
      const eff = 0.85
      const vyAir = v.y - this.wind.y
      const base = T.glideSink * (1 + 0.35 * Math.min(1, Math.abs(this.glideOmega) / T.glideTurn))
      let hs2 = Math.hypot(nx, nz)
      const free = Math.max(hs, T.glideSpeed)
      if (hs2 > free) {
        const gain = (g * Math.max(0, -vyAir - base) * dt) / Math.max(hs, 1)
        if (hs2 - free > gain) {
          const sc = (free + gain) / hs2
          nx *= sc
          nz *= sc
          hs2 = free + gain
        }
      }
      const saved = vyAir + base
      if (saved > 0 && hs2 > T.glideSpeed) {
        const to = Math.max(T.glideSpeed, hs2 - (g * saved * dt) / (eff * hs2))
        nx *= to / hs2
        nz *= to / hs2
      }
      v.x = nx + windX
      v.z = nz + windZ
      if (ov && ov.vel) this.velOv(v, ov, dt)
    } else {
      const hs = Math.hypot(v.x, v.z)
      if (ov && ov.vel) {
        this.velOv(v, ov, dt)
        this.faceOv(ov, dt, 10)
      } else if (wl > 0.05) {
        let top = clamp(hs, T.walkSpeed, T.sprintSpeed + 2)
        if (ov && ov.speedScale !== undefined) top *= ov.speedScale
        let ex = this.wx * top - v.x
        let ez = this.wz * top - v.z
        const el = Math.hypot(ex, ez)
        const maxDv = T.airAccel * dt
        if (el > maxDv) {
          ex *= maxDv / el
          ez *= maxDv / el
        }
        v.x += ex
        v.z += ez
        if (!(ov && this.faceOv(ov, dt, 10))) s.yaw = dampAngle(s.yaw, Math.atan2(-this.wx, -this.wz), 10, dt)
      } else {
        const drag = Math.exp(-0.35 * dt)
        v.x *= drag
        v.z *= drag
        if (ov) this.faceOv(ov, dt, 10)
      }
      if (sub > 0.3) {
        const drag = Math.exp(-3 * dt)
        v.x *= drag
        v.z *= drag
      }
    }
    this.edgeLimit(v)

    // —— 位移：快的时候先用射线探路，免得一步穿过薄的东西 ——
    const vyIn = v.y
    // 梯形积分：抛物线的顶点、落点不随物理步长变
    let mx = 0.5 * (v0x + v.x) * dt
    let my = 0.5 * (vy0 + v.y) * dt
    let mz = 0.5 * (v0z + v.z) * dt
    const ml = Math.hypot(mx, my, mz)
    if (ml > 0.12) {
      const ix = mx / ml
      const iy = my / ml
      const iz = mz / ml
      // 从身体中线出发，落向地面时探的是脚
      const oy = pos.y + (iy < -0.5 ? 0.35 : H * 0.5)
      if (q.raycast(pos.x, oy, pos.z, ix, iy, iz, ml + 0.2, true) && q.hitDist < ml + 0.1) {
        const allow = Math.max(0, q.hitDist - 0.1)
        mx = ix * allow
        my = iy * allow
        mz = iz * allow
      }
    }
    pos.x += mx
    pos.y += my
    pos.z += mz
    q.capsule(pos, 0, H, R, false, v)
    // 记住刚才最重的一下磕碰：顺着陡坡摔下来、最后卡住再站稳时，落地的分量按它算
    this.hitAge += dt
    if (this.hitAge > 0.5) this.hitV = 0
    if (q.groundNy > 0.2 && q.impact > this.hitV) {
      this.hitV = q.impact
      this.hitAge = 0
    }

    // —— 落地 ——
    if (vyIn <= 0.5) {
      const impact = Math.max(0, -vyIn)
      // 胶囊的圆底碰到朝上的面时，轴线正下方的地面会比脚底低一点（坡越陡差得越多），探得深一些
      let landed = this.probe(pos.x, pos.y, pos.z, 0.5, q.groundNy > 0.25 ? 0.36 : 0.06)
      if (!landed && q.groundNy >= T.walkNy) {
        // 圆底搭在了崖沿上，轴线却在沿外：算落上了，往里挪一点
        const ex = q.groundP.x - pos.x
        const ez = q.groundP.z - pos.z
        const el = Math.hypot(ex, ez)
        // 人正朝沿外走（刚从石头、台子上走下去）：不往回拉，不然会在沿上“地面 / 空中”来回抖；
        // 顺手往外送一点，让圆底从沿上滑下去
        const leaving = el > 1e-3 && this.wl > 0.3 && (this.wx * ex + this.wz * ez) / (el * this.wl) < -0.2
        if (leaving) {
          v.x -= (ex / el) * 0.6
          v.z -= (ez / el) * 0.6
        } else if (el > 1e-3 && el < R) {
          const nx = pos.x + (ex / el) * (el + 0.04)
          const nz = pos.z + (ez / el) * (el + 0.04)
          if (this.probe(nx, pos.y, nz, 0.5, 0.2) && this.gWalk) {
            pos.x = nx
            pos.z = nz
            landed = true
          }
        }
      }
      if (landed && this.waterLevel - this.gY < T.swimEnter) {
        if (this.gWalk) {
          if (this.gY > pos.y) pos.y = this.gY
          s.groundNormal.copy(this.gN)
          this.toGround(impact)
          return
        }
        if (this.gN.y > 0.25) {
          // 落在陡坡上：正朝坡里推就抓住，否则顺势滑（陡成崖的不滑：接着掉，胶囊贴着崖面往下蹭）
          if (this.wl > 0.4 && this.noGrab <= 0 && this.canExert() && this.tryGrab(false, 1.0, true)) return
        }
        if (this.gN.y >= T.slideNy + 0.04) {
          if (this.gY > pos.y) pos.y = this.gY
          s.groundNormal.copy(this.gN)
          if (s.move === 'glide') this.g.events.emit('glide:close', {})
          if (impact > 6) {
            s.landing = Math.max(s.landing, 0.6 * smoothstep(3, 26, impact))
            this.g.events.emit('player:land', { pos: pos.clone(), speed: impact, surface: this.surfaceHere() })
          }
          // 重重摔在陡坡上：胶囊把下坠的速度顺着坡面折了过来（从 25 米高处掉下来，顺坡能有 20 m/s），
          // 那一下“吃”掉大半，剩下的不超过滑行的上限——是摔上去再滑，不是弹出去
          const keep = 1 - 0.55 * smoothstep(3, 26, impact)
          v.x *= keep
          v.z *= keep
          const hs = Math.hypot(v.x, v.z)
          if (hs > T.slideSpeedMax) {
            v.x *= T.slideSpeedMax / hs
            v.z *= T.slideSpeedMax / hs
          }
          s.grounded = true
          this.jumping = false
          this.steepT = 0
          this.pushT = 0
          this.setState('slide')
          return
        }
      }
    }

    // —— 入水 ——
    if (sub >= T.floatDepth - 0.2) {
      const bed = this.g.world.heightAt(pos.x, pos.z)
      if (this.waterLevel - bed >= T.floatDepth) {
        this.toSwim()
        return
      }
    }
    if (sub > 0.3 && s.move === 'glide') this.closeGlide()

    // —— 抓墙 ——
    if (this.wl > 0.4 && this.noGrab <= 0 && this.canExert() && this.tryGrab(false)) return

    // —— 架住了：圆底卡在两面陡坡的夹缝上，轴线正下方的地面够不着，于是既不算落地、也掉不下去 ——
    // 脚下不远有地：下到夹缝底站住（或顺坡滑）。实在没有：当作站住了，能跳出来，也能缓气。
    if (q.contacts > 0 && v.lengthSq() < 0.25) {
      this.wedgeT += dt
      if (this.wedgeT > 0.15 && this.probe(pos.x, pos.y, pos.z, 0.5, 1.2) && this.waterLevel - this.gY < T.swimEnter && this.gN.y > 0.25) {
        const walk = this.gWalk
        pos.y = Math.max(this.gY, pos.y - (walk ? T.snapDown : 0.7) + 0.05)
        s.groundNormal.copy(this.gN)
        if (walk) this.toGround(0)
        else {
          if (s.move === 'glide') this.g.events.emit('glide:close', {})
          s.grounded = true
          this.jumping = false
          this.steepT = 0
          this.pushT = 0
          this.wedgeT = 0
          this.setState('slide')
        }
        return
      }
      if (this.wedgeT > 0.35) this.coyote = T.coyote
    } else this.wedgeT = 0
  }

  // ───────────── 攀爬 ─────────────

  private climbOffset(ny: number): number {
    return lerp(T.climbOffset, T.climbOffsetSlope, smoothstep(0.1, 0.72, ny))
  }

  /**
   * 试着抓住面前的岩壁。fromGround = 人站在地上（或滑在坡上）顶着它；否则是在空中、水里扑上去。
   * 够得着崖顶就直接翻上去，否则进入攀爬。
   * steep = 是被“前面的地太陡”挡住的（而不是撞上了一面墙）：山脚的坡是渐渐变陡的，胸口最近的那块
   * 岩面未必已经陡过了站立的界线，所以放宽法线的要求，并把手往前伸着找——保证“走不上去的地方一定抓得上”。
   */
  private tryGrab(fromGround: boolean, range = fromGround ? 1.0 : R + 0.3, steep = false): boolean {
    const s = this.s
    const q = this.q
    if (this.wl < 0.01) return false
    // 朝墙外飞的时候不抓；脚马上要着地的时候也不抓（比如只是跳上一个小坎）
    if (!fromGround && s.velocity.y <= 0 && this.probe(s.position.x, s.position.y, s.position.z, 0.3, 0.5) && this.gWalk) return false
    const a = this.t1.set(s.position.x, s.position.y + T.climbAnchor, s.position.z)
    // 能站的面不抓（地面那头另有“陡坡当墙”的规则挡着，所以这里放宽一些，保证挡得住就抓得上）
    const maxNy = steep ? 0.9 : fromGround ? 0.74 : T.walkNy
    // 最近的那一面如果不是正对着的（窄沟里背后的坡往往更近），手往前伸一点再找
    const tries = fromGround || steep ? 3 : 1
    let ok = false
    const reach = this.t2.copy(a)
    for (let i = 0; i < tries; i++) {
      if (i > 0) {
        reach.x += (this.wx / this.wl) * 0.3
        reach.z += (this.wz / this.wl) * 0.3
      }
      if (!q.closest(reach, range)) continue
      if (q.cpDist < 0) break
      const n = q.cpDir
      const h = Math.hypot(n.x, n.z)
      if (n.y >= maxNy || n.y < -0.5 || h < 0.2) continue
      if (-(this.wx * n.x + this.wz * n.z) / (h * this.wl) < (fromGround ? 0.3 : 0.5)) continue
      if (!fromGround && s.velocity.x * n.x + s.velocity.z * n.z > 2.5) continue
      ok = true
      break
    }
    if (ok) {
      this.cN.copy(q.cpDir)
      this.anchor.copy(a)
      this.prevAnchor.copy(a)
      if (this.findLedge(s.position.y, false)) {
        this.startMantle(this.ledge)
        return true
      }
      this.enterClimb()
      return true
    }
    if (!fromGround || steep) return false
    // 齐膝到齐腰的矮坎：迈不上去，胸口又已经高过了它的沿——手往下按着撑上去
    a.set(s.position.x, s.position.y + T.stepUp + 0.12, s.position.z)
    if (!q.closest(a, R + 0.45) || q.cpDist < 0) return false
    const n = q.cpDir
    const h = Math.hypot(n.x, n.z)
    if (n.y >= 0.74 || n.y < -0.5 || h < 0.2) return false
    if (-(this.wx * n.x + this.wz * n.z) / (h * this.wl) < 0.3) return false
    this.cN.copy(n)
    this.anchor.copy(a)
    this.prevAnchor.copy(a)
    if (!this.findLedge(s.position.y, false)) return false
    this.startMantle(this.ledge)
    return true
  }

  private enterClimb(): void {
    const s = this.s
    const n = this.cN
    const wasGliding = s.move === 'glide'
    const h = Math.hypot(n.x, n.z) || 1
    // 身体先保持直立（法线取水平部分），随后再顺着岩面的倾斜慢慢靠过去：脚不会在抓住的一瞬间跳动
    s.climbNormal.set(n.x / h, 0, n.z / h)
    // 落得快时抓住会顺着岩面往下蹭一小段
    this.cv.set(0, clamp(s.velocity.y * 0.35, -5, 0))
    s.velocity.set(0, 0, 0)
    s.grounded = false
    s.sprinting = false
    this.leapT = 0
    this.leapCool = 0.1
    this.pushT = 0
    this.jumping = false
    this.flip = 1
    this.easeFrom.copy(s.position)
    this.easePending = true
    this.bUp.copy(UP)
    // “上”的初值：陡壁上是世界的上；抓的是缓坡时，取人正朝着的方向（climbFrame 会把它投到坡面里）
    this.cUp.set(-n.x / h, 0, -n.z / h).multiplyScalar(n.y).addScaledVector(UP, 1 - n.y).normalize()
    if (wasGliding) this.g.events.emit('glide:close', {})
    this.setState('climb')
    this.g.events.emit('climb:grab', { pos: s.position.clone() })
  }

  /**
   * 站在崖沿上按 C：转过身，挂到崖沿下面的岩壁上（往下爬的入口）。
   * 先在前方找“脚下突然没了”的地方，再在崖沿外、比脚低半个身位处找朝外的岩壁。
   */
  private tryHangDown(): boolean {
    const s = this.s
    const q = this.q
    const p = s.position
    // 朝哪边找：推着方向就按方向，否则按身体朝向
    let dx = -Math.sin(s.yaw)
    let dz = -Math.cos(s.yaw)
    if (this.wl > 0.3) {
      dx = this.wx / this.wl
      dz = this.wz / this.wl
    }
    let edge = -1
    for (let d = 0.15; d <= 1.3; d += 0.15) {
      const x = p.x + dx * d
      const z = p.z + dz * d
      // 底下 1.8 米内没有能站的地（是空的，或者陡得站不住），就是崖沿
      if (!q.raycast(x, p.y + 0.5, z, 0, -1, 0, 0.5 + 1.8, true) || (q.hitNormal.y < T.walkNy && q.hitPoint.y < p.y - 0.4)) {
        edge = d
        break
      }
      // 中途有东西高过脚踝（栏杆、墙）：此路不通
      if (q.hitPoint.y > p.y + 0.3) return false
    }
    if (edge < 0) return false
    const a = this.t1.set(p.x + dx * (edge + 0.3), p.y - 0.55, p.z + dz * (edge + 0.3))
    if (!q.closest(a, 1.3) || q.cpDist < 0) return false
    const n = q.cpDir
    const h = Math.hypot(n.x, n.z)
    if (n.y >= T.walkNy || n.y < -0.5 || h < 0.3 || (n.x * dx + n.z * dz) / h < 0.4) return false
    this.cN.copy(n)
    const anchor = this.t2.copy(q.cpPoint).addScaledVector(n, this.climbOffset(n.y))
    // 从胸口到挂好的位置，越过崖沿的路上不能有东西挡着
    const cy = p.y + T.climbAnchor
    const ex = anchor.x - p.x
    const ez = anchor.z - p.z
    const el = Math.hypot(ex, ez)
    if (el > 1e-3 && q.raycast(p.x, cy, p.z, ex / el, 0, ez / el, el, false)) return false
    this.enterClimb()
    this.anchor.copy(anchor)
    this.prevAnchor.copy(anchor)
    this.cv.set(0, 0)
    // 不用通常的“贴过去”，改成先出后下的一段弧：身体先越过崖沿，再往下落
    this.easePending = false
    this.ease.set(0, 0, 0)
    this.easeV.set(0, 0, 0)
    this.hangT = 0
    this.hangFrom.copy(p)
    this.hangPending = true
    // 刚才推着的方向（朝崖外）在岩壁上等于“往上”：松开之前不算数，免得一挂下去又翻回来
    this.hangHold = this.wl > 0.2
    return true
  }

  private release(kick: boolean): void {
    const s = this.s
    const n = s.climbNormal
    const h = Math.hypot(n.x, n.z)
    const nx = h > 1e-3 ? n.x / h : 0
    const nz = h > 1e-3 ? n.z / h : 0
    if (kick) {
      // 蹬墙跳：背过身去，朝外朝上
      s.velocity.set(nx * 5.2, 6.4, nz * 5.2)
      s.yaw = Math.atan2(-nx, -nz)
      this.jumping = false
      this.g.events.emit('player:jump', { pos: s.position.clone() })
    } else {
      s.velocity.set(nx * 1.4, Math.min(0, this.cv.y), nz * 1.4)
    }
    this.noGrab = T.regrabDelay
    this.leapT = 0
    this.cv.set(0, 0)
    s.climbVel.set(0, 0)
    this.jumpBuf = 0
    this.dropBuf = 0
    this.toAir(false)
  }

  /**
   * 岩面上的“上”和“右”。陡壁上，“上”就是世界的上投到壁面里；面越接近水平，这个投影越靠不住
   * （鼓包的顶、山脊的棱上，它会随便指向一边），这时改成沿用上一步的“上”——人保持原来的去向翻过去。
   */
  private climbFrame(n: THREE.Vector3): void {
    const up = this.cUp
    const t = this.t1.copy(UP).addScaledVector(n, -n.y)
    const tl = t.length()
    const keep = this.t3.copy(up).addScaledVector(n, -up.dot(n))
    const kl = keep.length()
    const w = kl > 0.2 ? smoothstep(0.7, 0.9, n.y) : 0
    if (tl > 1e-3) t.multiplyScalar((1 - w) / tl)
    else t.set(0, 0, 0)
    if (w > 0) t.addScaledVector(keep, w / kl)
    if (t.lengthSq() > 1e-4) up.copy(t).normalize()
    this.cRight.crossVectors(up, n).normalize()
  }

  private stepClimb(dt: number): void {
    const s = this.s
    const q = this.q
    const anchor = this.anchor

    // —— 当前贴着的面 ——
    if (!q.closest(anchor, 1.6, this.cN) || q.cpDist < 0) {
      this.release(false)
      return
    }
    const n = this.cN.copy(q.cpDir)
    const up = this.cUp
    const right = this.cRight
    this.climbFrame(n)
    // 左右按镜头来定：从正面看过去时，推右就是画面里的右
    const cr = right.x * Math.cos(this.camYaw) - right.z * Math.sin(this.camYaw)
    if (cr > 0.3) this.flip = 1
    else if (cr < -0.3) this.flip = -1

    // 挂下去的那一下不接受输入；之后，挂下去时按着的方向要先松开一次
    const hanging = this.hangT < 1
    if (this.hangHold && Math.hypot(this.inX, this.inY) < 0.2) this.hangHold = false
    const inX = hanging ? 0 : this.inX
    const inY = hanging || (this.hangHold && this.inY > 0) ? 0 : this.inY

    // —— 按键 ——
    const ov = this.ov
    if (hanging) {
      this.jumpBuf = 0
      this.dropBuf = 0
    }
    if (ov && ov.noDrop) this.dropBuf = 0
    if (this.dropBuf > 0) {
      this.release(false)
      return
    }
    if (this.jumpBuf > 0 && this.leapT <= 0 && this.leapCool <= 0 && !(ov && ov.noJump)) {
      this.jumpBuf = 0
      if (inY < -0.5 && Math.abs(inX) < 0.5) {
        this.release(true)
        return
      }
      if (s.stamina > 0) {
        const il = Math.hypot(inX, inY)
        this.leapX = il > 0.3 ? (inX * this.flip) / il : 0
        this.leapY = il > 0.3 ? inY / il : 1
        this.leapT = T.leapTime
        // 最后一口气也让跃出去：跃完才力竭（移动修正的耗气倍率也算在上纵上：崖上的墨）
        const leapCost = this.staminaK !== 1 ? T.leapCost * this.staminaK : T.leapCost
        this.leapSpent = s.stamina <= leapCost
        s.stamina = Math.max(0, s.stamina - leapCost)
        this.sinceSpend = 0
        this.g.events.emit('climb:leap', { pos: s.position.clone() })
      }
    }

    // —— 壁面上的速度 ——
    const cv = this.cv
    const il = Math.min(1, Math.hypot(inX, inY))
    if (this.leapT > 0) {
      const u = 1 - this.leapT / T.leapTime
      const sp = ((2 * T.leapDist) / T.leapTime) * (1 - u)
      cv.set(this.leapX * sp, this.leapY * sp)
      this.leapT -= dt
      if (this.leapT <= 0) {
        this.leapCool = 0.14
        cv.multiplyScalar(0.2)
        if (this.leapSpent && !s.exhausted) {
          s.exhausted = true
          this.g.events.emit('player:exhausted', {})
        }
      }
    } else {
      if (s.exhausted) {
        // 没气了：只有够得着崖顶才得救，否则脱手
        if (this.findLedge(s.position.y, true)) this.startMantle(this.ledge)
        else this.release(false)
        return
      }
      // 手脚交替的节奏：一拉一顿，平均速度不变
      const a = 0.28
      const pulse = (1 + a * Math.cos(s.gait * 4 * Math.PI)) / Math.sqrt(1 - a * a)
      let tx = inX * this.flip * T.climbSide * pulse
      let ty = inY * (inY > 0 ? T.climbUp : T.climbDown) * pulse
      // 招式层（啄）：攀爬慢下来或停在壁上；停着不耗气
      const ks = ov && ov.speedScale !== undefined ? ov.speedScale : -1
      if (ks >= 0) {
        tx *= ks
        ty *= ks
      }
      const kk = 1 - Math.exp(-18 * dt)
      cv.x += (tx - cv.x) * kk
      cv.y += (ty - cv.y) * kk
      if (il > 0.1) this.spend(T.climbDrain * il * (ks >= 0 ? ks : 1) * (1 + T.wetClimb * this.g.env.wetness) * dt)
    }

    // —— 沿壁面挪动锚点，再贴回岩面 ——
    this.prevAnchor.copy(anchor)
    if (cv.y > 0 && n.y < 0.6) {
      // 头顶有东西（悬挑、屋檐）：上不去。只认朝下扣着的面——前面迎上来的坡不是屋檐，贴过去就是了
      const reach = H - T.climbAnchor + 0.06
      if (
        q.raycast(anchor.x, anchor.y, anchor.z, up.x, up.y, up.z, reach + cv.y * dt, false) &&
        q.hitNormal.x * up.x + q.hitNormal.y * up.y + q.hitNormal.z * up.z < -0.5
      ) {
        if (dt > 0) cv.y = Math.min(cv.y, Math.max(0, (q.hitDist - reach) / dt)) // dt 为 0（顿）：这一步本来就不动
        if (this.leapT > 0 && this.leapY > 0) this.leapT = 0
      }
    }
    const mv = this.t2.set(0, 0, 0).addScaledVector(right, cv.x).addScaledVector(up, cv.y)
    this.edgeLimit(mv)
    anchor.addScaledVector(mv, dt)
    let blocked = false
    if (!q.closest(anchor, 1.6, this.cN) || q.cpDist < 0 || q.cpDir.y < -0.62) {
      // 那边没有可攀的面（悬空，或倒悬得太厉害）：不过去
      anchor.copy(this.prevAnchor)
      blocked = true
      if (!q.closest(anchor, 1.6, this.cN)) {
        this.release(false)
        return
      }
    }
    const n2 = this.cN.copy(q.cpDir)
    const px = q.cpPoint.x
    const py = q.cpPoint.y
    const pz = q.cpPoint.z
    const off = this.climbOffset(n2.y)
    const ex = px + n2.x * off - anchor.x
    const ey = py + n2.y * off - anchor.y
    const ez = pz + n2.z * off - anchor.z
    const el = Math.hypot(ex, ey, ez)
    // 贴合：差得不多就直接到位，差得多（翻过一道棱）以有限的速度靠过去。
    // 刚抓上去的这一步一下贴到位：这段差距连同脚下的差距一起记进 ease，由临界阻尼平顺地走完
    const adh = this.easePending ? 1 : Math.min(1, (T.climbSettle * dt) / Math.max(el, 1e-6))
    anchor.x += ex * adh
    anchor.y += ey * adh
    anchor.z += ez * adh

    // —— 平滑后的法线决定身体的倾斜和脚的位置 ——
    const sn = s.climbNormal
    const kn = 1 - Math.exp(-8 * dt)
    sn.x += (n2.x - sn.x) * kn
    sn.y += (n2.y - sn.y) * kn
    sn.z += (n2.z - sn.z) * kn
    sn.normalize()
    // 身体的“上”慢半拍地跟着岩面上的“上”转（抓住的那一刻人是直立的，随后才顺着坡面靠过去）
    const bodyUp = this.bUp
    bodyUp.x += (up.x - bodyUp.x) * kn
    bodyUp.y += (up.y - bodyUp.y) * kn
    bodyUp.z += (up.z - bodyUp.z) * kn
    if (bodyUp.lengthSq() > 1e-4) bodyUp.normalize()
    else bodyUp.copy(up)
    const pos = s.position
    pos.copy(anchor).addScaledVector(bodyUp, -T.climbAnchor)
    // 刚抓上来：从原来的位置平顺地过渡到贴壁的姿势
    const ease = this.ease
    const ev = this.easeV
    if (this.easePending) {
      this.easePending = false
      ease.subVectors(this.easeFrom, pos)
      ev.set(0, 0, 0)
    }
    if (ease.lengthSq() > 1e-8 || ev.lengthSq() > 1e-8) {
      pos.add(ease)
      // 临界阻尼的精确解：e(t) = (e0 + (v0 + ωe0)t)·e^(−ωt)，与步长无关
      const w = T.grabEase
      const k = Math.exp(-w * dt)
      const bx = ev.x + w * ease.x
      const by = ev.y + w * ease.y
      const bz = ev.z + w * ease.z
      ease.set((ease.x + bx * dt) * k, (ease.y + by * dt) * k, (ease.z + bz * dt) * k)
      ev.set((ev.x - w * bx * dt) * k, (ev.y - w * by * dt) * k, (ev.z - w * bz * dt) * k)
    } else {
      ease.set(0, 0, 0)
      ev.set(0, 0, 0)
    }
    // 从崖沿上挂下去：水平先走、竖直后走，身体先越过崖沿再往下落，不从崖角里穿过去
    if (hanging) {
      if (this.hangPending) {
        this.hangPending = false
        this.hangOff.subVectors(this.hangFrom, pos)
      }
      this.hangT = Math.min(1, this.hangT + dt / T.hangTime)
      const kh = smoothstep(0, 0.5, this.hangT)
      const kv = smoothstep(0.2, 1, this.hangT)
      pos.x += this.hangOff.x * (1 - kh)
      pos.y += this.hangOff.y * (1 - kv)
      pos.z += this.hangOff.z * (1 - kh)
    }
    const hh = Math.hypot(sn.x, sn.z)
    if (hh > 0.05) s.yaw = dampAngle(s.yaw, Math.atan2(sn.x, sn.z), 14, dt)
    s.climbVel.copy(cv)
    s.velocity.copy(mv)
    s.grounded = false
    if (blocked) cv.multiplyScalar(0.5)
    const moved = cv.length()
    if (moved > 0.1) s.gait += (moved * dt) / T.climbStride

    // —— 脚下的地：往下爬到底就站住；否则脚不穿进地里 ——
    if (!hanging && this.probe(pos.x, pos.y, pos.z, 0.55, 0.08) && this.gY > pos.y - 0.03) {
      if (this.gWalk && (inY < -0.3 || s.exhausted) && this.leapT <= 0) {
        pos.y = this.gY
        s.groundNormal.copy(this.gN)
        s.velocity.set(0, 0, 0)
        s.climbVel.set(0, 0)
        this.noGrab = 0.25
        this.toGround(0)
        return
      }
      // 脚不穿进地里：整个人顺着岩面往上挪（不是竖直抬，那样会和“贴合”互相拉扯）
      const lift = this.gY - pos.y
      if (lift > 0 && lift < 0.6) {
        const k = Math.min(lift / Math.max(up.y, 0.35), T.climbSettle * dt)
        anchor.addScaledVector(up, k)
        pos.addScaledVector(up, k)
      }
    }

    // —— 到顶 ——
    const goingUp = this.leapT > 0 ? this.leapY > 0.3 : inY > 0.2
    if (goingUp && this.findLedge(pos.y, true)) {
      this.startMantle(this.ledge)
      return
    }
    // 坡缓到能站了（圆缓的山肩，没有明确的崖沿）：撑一把站起来
    if (!hanging && n2.y >= 0.72 && this.probe(px, py, pz, 0.4, 0.4) && this.gN.y >= T.walkNy + 0.03) {
      this.ledge.set(px, this.gY, pz)
      if (!q.overlaps(px, this.gY, pz, 0.3, H, R - 0.04)) {
        this.startMantle(this.ledge)
        return
      }
    }
  }

  /**
   * 找够得着的崖顶：在岩面后方不远处从上往下探，要有能站的面、有容身的空间、翻过去的路上没有东西挡着。
   * 找到则写入 this.ledge。需要先有 this.cN（壁面法线）和 this.anchor。
   */
  private findLedge(feetY: number, climbing: boolean): boolean {
    const q = this.q
    const n = this.cN
    const h = Math.hypot(n.x, n.z)
    if (h < 0.25) return false
    const nx = n.x / h
    const nz = n.z / h
    const a = this.anchor
    // 岩面在锚点前方多远（水平）
    if (!q.closest(a, 1.6, n) || q.cpDist < 0) return false
    const wallX = q.cpPoint.x
    const wallZ = q.cpPoint.z
    const top = feetY + T.ledgeReach + 0.3
    for (let i = 0; i < 2; i++) {
      const inset = i === 0 ? 0.38 : 0.72
      const x = wallX - nx * inset
      const z = wallZ - nz * inset
      if (!q.raycast(x, top, z, 0, -1, 0, T.ledgeReach + 0.3 - 0.45, true)) continue
      const y = q.hitPoint.y
      this.standNormal(x, z, y, q.hitNormal, this.t3)
      if (this.t3.y < T.walkNy + (climbing ? 0.03 : 0)) continue
      if (q.overlaps(x, y, z, 0.3, H, R - 0.04)) continue
      // 从胸口往上，再越过崖沿到落脚处，一路没有东西挡着
      const clearY = y + 0.45
      if (clearY > a.y && q.raycast(a.x, a.y, a.z, 0, 1, 0, clearY - a.y, false)) continue
      const dx = x - a.x
      const dz = z - a.z
      const dl = Math.hypot(dx, dz)
      if (dl > 1e-3 && q.raycast(a.x, clearY, a.z, dx / dl, 0, dz / dl, dl, false)) continue
      this.ledge.set(x, y, z)
      return true
    }
    return false
  }

  // ───────────── 翻上崖顶 ─────────────

  private startMantle(to: THREE.Vector3): void {
    const s = this.s
    const wasGliding = s.move === 'glide'
    this.mFrom.copy(s.position)
    this.mTo.copy(to)
    const rise = Math.max(0, to.y - s.position.y)
    const run = Math.hypot(to.x - s.position.x, to.z - s.position.z)
    // 越高越久：矮坎一撑就上，齐头高的崖沿要拉一把
    this.mDur = clamp(0.2 + 0.24 * rise + 0.12 * run, 0.26, 0.72)
    s.mantle = 0
    s.velocity.set(0, 0, 0)
    s.climbVel.set(0, 0)
    s.grounded = false
    s.sprinting = false
    this.leapT = 0
    this.cv.set(0, 0)
    this.pushT = 0
    this.jumping = false
    if (run > 0.05) s.climbNormal.set(-(to.x - s.position.x) / run, 0, -(to.z - s.position.z) / run)
    if (wasGliding) this.g.events.emit('glide:close', {})
    this.setState('mantle')
  }

  private stepMantle(dt: number): void {
    const s = this.s
    const pos = s.position
    const t = Math.min(1, s.mantle + dt / this.mDur)
    s.mantle = t
    // 先上后进：竖直方向先走完，水平方向后半程才跟上，身体划一道越过崖沿的弧
    const ky = 1 - Math.pow(1 - Math.min(1, t / 0.72), 2.2)
    const u = saturate((t - 0.28) / 0.72)
    const kh = u * u * (3 - 2 * u)
    const px = pos.x
    const py = pos.y
    const pz = pos.z
    pos.x = lerp(this.mFrom.x, this.mTo.x, kh)
    pos.z = lerp(this.mFrom.z, this.mTo.z, kh)
    pos.y = lerp(this.mFrom.y, this.mTo.y, ky)
    // dt 为 0 的一步（顿时 paced 的主角拿到 0）不能拿来除：0/0 是 NaN，finish() 会把人送回安全处
    if (dt > 0) s.velocity.set((pos.x - px) / dt, (pos.y - py) / dt, (pos.z - pz) / dt)
    const dx = this.mTo.x - this.mFrom.x
    const dz = this.mTo.z - this.mFrom.z
    if (dx * dx + dz * dz > 0.01) s.yaw = dampAngle(s.yaw, Math.atan2(-dx, -dz), 12, dt)
    if (t >= 1) {
      s.mantle = 0
      // 站上去：推着方向就顺势迈步，不推就站定
      const go = this.wl > 0.3 ? 2.6 : 0
      s.velocity.set(-Math.sin(s.yaw) * go, 0, -Math.cos(s.yaw) * go)
      this.noGrab = 0.2
      if (this.probe(pos.x, pos.y, pos.z, 0.5, 0.5)) s.groundNormal.copy(this.gN)
      this.toGround(0)
    }
  }

  // ───────────── 游泳 ─────────────

  private toSwim(): void {
    const s = this.s
    if (s.move === 'glide') this.g.events.emit('glide:close', {})
    s.grounded = false
    s.sprinting = false
    this.jumping = false
    this.pushT = 0
    this.setState('swim')
  }

  private stepSwim(dt: number): void {
    const s = this.s
    const v = s.velocity
    const pos = s.position
    const level = this.waterLevel
    if (level === -Infinity || level - pos.y < 0.25) {
      this.toAir(false)
      return
    }

    // —— 水平：软一点的加减速，水有阻力 ——
    const wl = this.wl
    const sprint = this.sprintHeld && wl > 0.5 && this.canExert()
    s.sprinting = sprint
    const top = sprint ? T.swimSprint : T.swimSpeed
    const kk = 1 - Math.exp(-(wl > 0.05 ? 3.4 : 2.2) * dt)
    v.x += (this.wx * top - v.x) * kk
    v.z += (this.wz * top - v.z) * kk
    this.edgeLimit(v)
    if (wl > 0.1) {
      this.spend((sprint ? T.swimSprintDrain : T.swimDrain) * wl * dt)
      s.yaw = dampAngle(s.yaw, Math.atan2(-this.wx, -this.wz), 6, dt)
    }

    // —— 竖直：浮力像一根有阻尼的弹簧，落水时会先沉下去再浮上来 ——
    const bob = 0.035 * Math.sin(this.g.time * 2.1)
    const targetY = level - T.floatDepth + bob
    const w0 = 5.5
    v.y += (-2 * 0.8 * w0 * v.y - w0 * w0 * (pos.y - targetY)) * dt

    const ox = pos.x
    const oz = pos.z
    pos.x += v.x * dt
    pos.y += v.y * dt
    pos.z += v.z * dt
    this.q.capsule(pos, T.stepUp, H, R, true, v)
    let wallHit = this.q.wallDepth > 0
    let wallX = this.q.wallN.x
    let wallZ = this.q.wallN.z

    // —— 水底 ——
    // 往下多探一截：水底浅到站起来只没到胸口（比浮起来的门槛浅一截，两边不会来回切），就站起来趟水上岸
    if (this.probe(pos.x, pos.y, pos.z, 0.7, 0.35)) {
      if (this.gWalk && level - this.gY < T.swimStand) {
        // 不瞬移：脚还在底上方时由地面状态的“贴地”平顺地接过去
        s.groundNormal.copy(this.gN)
        s.grounded = true
        v.y = 0
        this.topSpeed = T.walkSpeed
        this.setState('ground')
        return
      }
    }
    if (this.probe(pos.x, pos.y, pos.z, 0.7, 0.05)) {
      // 陡岸：站不住，挡回去（能站、只是还深的水底：脚别穿进去就行）
      const h = this.gWalk ? 0 : Math.hypot(this.gN.x, this.gN.z)
      if (h > 1e-3) {
        const nx = this.gN.x / h
        const nz = this.gN.z / h
        const into = (pos.x - ox) * nx + (pos.z - oz) * nz
        if (into < 0) {
          pos.x -= nx * into
          pos.z -= nz * into
        }
        const vi = v.x * nx + v.z * nz
        if (vi < 0) {
          v.x -= nx * vi
          v.z -= nz * vi
        }
        wallHit = true
        wallX = nx
        wallZ = nz
      }
      if (this.gY > pos.y) pos.y = Math.min(this.gY, pos.y + 2 * dt)
    }

    const moved = Math.hypot(v.x, v.z)
    s.gait += ((moved + 0.25) * dt) / 2.4

    // —— 顶着岸壁：爬上去 ——
    const wh = Math.hypot(wallX, wallZ)
    if (wallHit && wh > 0.3 && wl > 0.5 && -(this.wx * wallX + this.wz * wallZ) / (wh * wl) > 0.5) this.pushT += dt
    else this.pushT = Math.max(0, this.pushT - dt * 3)
    if ((this.pushT > 0.22 || (this.pushT > 0 && this.jumpBuf > 0)) && this.noGrab <= 0 && this.canExert()) {
      this.jumpBuf = 0
      // 在水里身子浮着，手能够到的高度按水面算
      const savedY = pos.y
      pos.y = Math.max(pos.y, level - 0.75)
      const ok = this.tryGrab(true)
      if (!ok) pos.y = savedY
      else return
      this.pushT = 0.1
    }

    // —— 力竭：下沉，然后被送回岸边 ——
    if (s.exhausted && s.stamina <= 0) {
      this.drownT = 0
      this.onDrown?.()
    }
  }

  private stepDrown(dt: number): void {
    const s = this.s
    const v = s.velocity
    s.sprinting = false
    this.drownT += dt
    const drag = Math.exp(-3 * dt)
    v.x *= drag
    v.z *= drag
    v.y = damp(v.y, -0.75, 3, dt)
    s.position.addScaledVector(v, dt)
    if (this.drownT >= T.drownTime) this.respawn()
  }

  /** 送回最近一次站稳的干地。 */
  private respawn(): void {
    const s = this.s
    const to = this.t1
    if (this.hasSafe) to.copy(this.lastSafe)
    else to.copy(this.g.world.layout.spawn.pos)
    // 面朝岸里站起来（背对刚才沉下去的水）：还按着“前”的话，是往岸上走，而不是又走回水里
    let yaw = s.yaw
    const dx = to.x - s.position.x
    const dz = to.z - s.position.z
    if (dx * dx + dz * dz > 1) yaw = Math.atan2(-dx, -dz)
    this.teleport(to, yaw)
    s.stamina = s.staminaMax
    s.exhausted = false
    this.recoverMax = 0.6
    this.recover = 0.6
    this.g.events.emit('player:respawn', { pos: s.position.clone() })
  }

  // ───────────── 每步收尾 ─────────────

  private finish(dt: number): void {
    const s = this.s
    const pos = s.position
    const v = s.velocity
    const ev = this.g.events

    // 数值坏了、掉出世界、钻到地形下面：送回去
    const bad = !(pos.x === pos.x && pos.y === pos.y && pos.z === pos.z && v.x === v.x && v.y === v.y && v.z === v.z)
    if (bad || pos.y < -200 || (s.move !== 'mantle' && pos.y < this.g.world.heightAt(pos.x, pos.z) - 4)) {
      if (bad) v.set(0, 0, 0)
      this.respawn()
      return
    }
    // 世界边缘的硬保险（正常情况下速度上限已经让人到不了这里）
    const lim = this.g.world.layout.playRadius + T.edgeBand + 1.5
    const r = Math.hypot(pos.x, pos.z)
    if (r > lim) {
      pos.x *= lim / r
      pos.z *= lim / r
    }

    this.sampleWater()
    const wet = s.waterDepth > (this.inWater ? 0.02 : 0.08)
    if (wet !== this.inWater) {
      this.inWater = wet
      if (wet) ev.emit('water:enter', { pos: pos.clone(), speed: Math.hypot(v.x, v.y, v.z) })
      else ev.emit('water:exit', { pos: pos.clone() })
    }

    const m = s.move
    const onGround = m === 'ground' || m === 'still' || m === 'slide'
    s.grounded = onGround
    s.airTime = m === 'air' || m === 'glide' ? s.airTime + dt : 0
    s.speed = Math.hypot(v.x, v.z)
    if (m !== 'ground' && m !== 'swim') s.sprinting = false
    if (m !== 'mantle') s.mantle = 0
    if (m !== 'glide' && m !== 'air' && s.glide > 0) s.glide = Math.max(0, s.glide - dt / T.glideCloseTime)
    if (m !== 'glide') this.dive = damp(this.dive, 0, 9, dt)
    s.dive = this.dive < 0.002 ? 0 : this.dive
    s.landing *= Math.exp(-5.5 * dt)
    if (s.landing < 0.004) s.landing = 0

    // dt 为 0 的一步（实时循环的第一帧就是）不能拿来除，否则 turnRate 变成 NaN 并一直传下去
    if (dt > 0) s.turnRate = damp(s.turnRate, angleDelta(this.prevYaw, s.yaw) / dt, 14, dt)
    if (s.yaw > Math.PI) s.yaw -= Math.PI * 2
    else if (s.yaw < -Math.PI) s.yaw += Math.PI * 2
    this.prevYaw = s.yaw

    // 脚步：步态每过半圈一步
    const idx = Math.floor(s.gait * 2)
    if (idx !== this.stepIndex) {
      this.stepIndex = idx
      if (onGround || m === 'climb' || m === 'swim') {
        const surface: SurfaceKind = m === 'swim' ? 'water' : m === 'climb' ? 'rock' : s.surface
        ev.emit('player:step', { pos: pos.clone(), surface, sprint: s.sprinting })
      }
    }

    // 气力：只有站在地上、歇够了才回
    const resting = m === 'ground' || m === 'still' || (m === 'air' && this.wedgeT > 0.35)
    if (resting && this.sinceSpend > T.regenDelay && s.stamina < s.staminaMax) {
      s.stamina = Math.min(s.staminaMax, s.stamina + T.regen * dt)
    }
    if (s.exhausted && s.stamina >= s.staminaMax * T.recoverFrac) s.exhausted = false

    // 记下最近一次站稳的干地（落水力竭、出了岔子时回到这里）
    if ((m === 'ground' || m === 'still') && s.waterDepth <= 0 && s.groundNormal.y > 0.8 && this.edge <= 0) {
      this.safeT += dt
      if (this.safeT > 0.4) {
        this.safeT = 0
        this.lastSafe.copy(pos)
        this.hasSafe = true
      }
    } else this.safeT = 0

    // 世界边缘：告诉界面和声音
    const e = this.edge
    if (Math.abs(e - this.lastEdgeSent) > 0.01 || (e === 0 && this.lastEdgeSent !== 0)) {
      this.lastEdgeSent = e
      ev.emit('edge:near', { amount: e })
    }
  }
}
