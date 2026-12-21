// 濠梁观鱼：在九曲桥中间那几折上站定，看水。
//
// 站稳两三秒，先有一尾从远处滑过来，水面上拖着一道淡淡的 V；随后六七尾墨鱼跟来，
// 在栏杆外一两米处松松地绕成一圈，懒懒地游。偶尔一尾浮上来吻一下水面（一圈涟漪、一声轻响）。
// 鱼眼是八大山人的眼：一个圈，眼珠顶在圈边上，朝着桥上的人翻上去。
// 人一挪步，鱼就散了（甩尾、一圈圈水纹）；一跳、一跑，立刻没了。
// 第一次走过这几折桥时，有一尾跟着人的影子游一段。
//
// 题字：头一回看够了，题「子非鱼，安知鱼之乐？」；下一回再来，题「子非我，安知我不知鱼之乐？」（《庄子·秋水》）。
//
// 8 个实例的平躺四边形（一次绘制）。鱼不真的画在水下——水面写了深度，水下的东西会被挡掉——
// 而是贴着水面画，按“在水下多深”调淡、调虚：0.2 米清楚，0.6 米只剩一个影子。
// 墨的画法与 life.ts 里跳起来的那尾鱼同一路（椭圆的身子、两笔尾），只是这里从上往下看。
// 夜里由描边材质自动换成泥金线；找到朱砂以后，有两尾是朱红的。

import * as THREE from 'three'
import { angleDelta, clamp, damp, mulberry32 } from '../../core/math'
import type { Game } from '../../core/types'
import { bridgePath } from '../../props/buildings'
import { makeStrokeMaterial } from '../../render/materials'
import { isUiExt } from '../../ui/index'
import { LAKE_LEVEL } from '../../world/heightfield'
import { addRipple } from '../water'
import { FX_VERT_COMMON, fxMesh, instanced, quadGeometry } from './lib'

const N = 8
/** 桥面半宽（buildings.ts 的九曲桥） */
const DECK_HW = 0.9
/** 鱼绕圈的地方：离栏杆 1.5..3 米 */
const BAND0 = DECK_HW + 1.55
const BAND1 = DECK_HW + 2.95
const BAND_MID = (BAND0 + BAND1) / 2
/** 站在桥上（离桥中线多近）、站多久 */
const ON_BRIDGE = 1.2
const STILL_T = 2.5
/** 九曲桥中间那几折（桥上的点） */
const MID_FALLBACK: [number, number][] = [
  [4.62, 37.99],
  [-2.47, 35.29],
  [-6.53, 41.71],
  [-13.62, 39.01],
]
const VERSE1 = '子非鱼，安知鱼之乐？'
const VERSE2 = '子非我，安知我不知鱼之乐？'

type FishMode = 'off' | 'in' | 'ring' | 'out' | 'follow'

interface Fish {
  mode: FishMode
  x: number
  z: number
  a: number
  sp: number
  /** 在水下多深（米）：0.2 清楚，0.6 只剩影子 */
  depth: number
  alpha: number
  tail: number
  bend: number
  size: number
  delay: number
  slot: number
  wob: number
  red: number
  v: number
}

/** 离折线最近的一点 */
interface Near {
  d: number
  x: number
  z: number
  /** 法线（指向 side = +1 那边） */
  nx: number
  nz: number
  /** 沿桥的方向 */
  tx: number
  tz: number
  /** 在哪一侧：法线方向为 +1 */
  side: number
  seg: number
  u: number
}

export class School {
  private g: Game
  private aF: THREE.InstancedBufferAttribute
  private aG: THREE.InstancedBufferAttribute
  private aH: THREE.InstancedBufferAttribute
  private rng = mulberry32(8128)
  private fish: Fish[] = []
  private path: [number, number][] = []
  private near: Near = { d: 0, x: 0, z: 0, nx: 0, nz: 0, tx: 0, tz: 0, side: 1, seg: 0, u: 0 }
  private tmpNear: Near = { d: 0, x: 0, z: 0, nx: 0, nz: 0, tx: 0, tz: 0, side: 1, seg: 0, u: 0 }
  /** 'idle' 没鱼；'gather' 围着；'scatter' 散开 */
  mode: 'idle' | 'gather' | 'scatter' = 'idle'
  private stillT = 0
  private gatherT = 0
  private kissT = 3
  private ringA = 0
  /** 围着的那一圈：中心、沿桥方向、往外的法线 */
  private cx = 0
  private cz = 0
  private tx = 1
  private tz = 0
  private nx = 0
  private nz = 1
  private anchorX = 0
  private anchorZ = 0
  private count = 7
  private inscribed = false
  private looking = false
  private followDone = false
  private followOn = false
  /** 跟着人的那尾在桥的哪一边（相对整座桥的走向：+1 / -1） */
  private followSide = 1
  private mainNx = 0
  private mainNz = 1
  private lookAt = new THREE.Vector3()
  /** 桥上人的头：鱼眼朝它翻上去 */
  private eye = new THREE.Vector3()
  private kissAt = new THREE.Vector3()
  private camDir = new THREE.Vector3()
  /** 测试读：散了以后（2 秒内）每尾离人多远等 */
  readonly debug = { kisses: 0, inscribed: '' as string, lastScatter: '' as string }

  constructor(g: Game) {
    this.g = g
    const bp = bridgePath()
    // 中间几折：取桥上离上面四点最近的那几个点
    if (bp.length >= 4) {
      const pick = (x: number, z: number) => {
        let best = 0
        let bd = Infinity
        bp.forEach((p, i) => {
          const d = Math.hypot(p.x - x, p.z - z)
          if (d < bd) {
            bd = d
            best = i
          }
        })
        return bd < 1.5 ? best : -1
      }
      const i0 = pick(MID_FALLBACK[0][0], MID_FALLBACK[0][1])
      const i1 = pick(MID_FALLBACK[3][0], MID_FALLBACK[3][1])
      if (i0 >= 0 && i1 >= 0) {
        const lo = Math.min(i0, i1)
        const hi = Math.max(i0, i1)
        for (let i = lo; i <= hi; i++) this.path.push([bp[i].x, bp[i].z])
      }
    }
    if (this.path.length < 2) this.path = MID_FALLBACK.map((p) => [p[0], p[1]])
    {
      const a = this.path[0]
      const b = this.path[this.path.length - 1]
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
      this.mainNx = -(b[1] - a[1]) / L
      this.mainNz = (b[0] - a[0]) / L
    }

    for (let i = 0; i < N; i++) {
      this.fish.push({
        mode: 'off',
        x: 0,
        z: 0,
        a: 0,
        sp: 0,
        depth: 0.6,
        alpha: 0,
        tail: this.rng() * 6,
        bend: 0,
        size: 0.78 + this.rng() * 0.3,
        delay: 0,
        slot: i,
        wob: this.rng() * 6,
        // 朱砂以后：两尾是红的
        red: i === 2 || i === 5 ? 1 : 0,
        v: 0,
      })
    }

    const { geo, data } = instanced(quadGeometry(), N, { aF: 4, aG: 4, aH: 4 })
    this.aF = data.aF
    this.aG = data.aG
    this.aH = data.aH
    const mat = makeStrokeMaterial({
      name: 'fx-school',
      night: false,
      uniforms: { uSchoolLevel: { value: LAKE_LEVEL }, uSchoolEye: { value: this.eye } },
      vertex: /* glsl */ `
attribute vec4 aF;
attribute vec4 aG;
attribute vec4 aH;
uniform float uSchoolLevel;
out vec4 vS;
out vec4 vS2;
out vec4 vS3;
${FX_VERT_COMMON}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  if (aG.x <= 0.002) { wp = vec3(0.0, -1e5, 0.0); vS = vec4(0.0); vS2 = vec4(0.0); vS3 = vec4(0.0); return; }
  // 平躺在水面上：x 顺着鱼身（头朝 +x），y 横过去；留出拖在身后的那道 V
  vec2 d = vec2(cos(aF.z), sin(aF.z));
  vec2 n = vec2(-d.y, d.x);
  float L = aF.w;
  vec2 q = vec2(position.x * 1.25 - 0.15, position.y * 0.6);
  vec2 c = aF.xy + d * q.x * L + n * q.y * L;
  wp = vec3(c.x, uSchoolLevel + 0.012, c.y);
  vS = vec4(q, aG.y, aG.z);
  vS2 = vec4(aG.x, aG.w, aH.x, aH.y);
  vS3 = vec4(d, aH.z, L);
}
`,
      fragment: /* glsl */ `
in vec4 vS;
in vec4 vS2;
in vec4 vS3;
uniform vec3 uSchoolEye;
float sSeg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
float sEll(vec2 p, vec2 r) {
  float k = length(p / r);
  return (k - 1.0) * min(r.x, r.y);
}
vec4 stroke() {
  vec2 p = vS.xy;
  float tail = vS.z;
  float bend = vS.w;
  float alpha = vS2.x;
  float vee = vS2.y;
  float depth = vS2.z;
  float red = vS2.w;
  // 越深越虚：笔边软开
  float aa = fwidth(p.x) * 0.9 + 0.006 + depth * 0.05;
  // 身子顺着游的样子弯一点，尾巴左右摆
  vec2 q = p;
  float sw = sin(tail) * 0.09 + bend;
  q.y -= sw * (q.x - 0.32) * (q.x - 0.32) * 1.6 * step(q.x, 0.32);
  float ink = 0.0;
  // 身子：头圆、身后收细（八大的鱼，一笔下去，墨从头到尾淡开）
  float taper = mix(0.07, 0.16, smoothstep(-0.42, 0.18, q.x));
  float body = sEll(q - vec2(0.02, 0.0), vec2(0.42, taper));
  float bodyK = 1.0 - smoothstep(-aa, aa, body);
  // 飞白：沿着身子的干笔丝
  float dry = smoothstep(0.25, 0.6, vnoise(vec2(q.x * 9.0, q.y * 60.0 + tail * 0.1)));
  float headInk = mix(0.62, 1.0, smoothstep(-0.3, 0.3, q.x));
  ink = max(ink, bodyK * headInk * mix(1.0, 0.7, dry * smoothstep(0.1, -0.35, q.x)));
  // 尾：两笔
  vec2 tb = vec2(-0.40, 0.0);
  float ts = sin(tail + 0.6) * 0.1;
  float tl = 1.0 - smoothstep(0.03 - aa, 0.03 + aa, sSeg(q, tb, vec2(-0.6, 0.12 + ts)));
  float tr = 1.0 - smoothstep(0.03 - aa, 0.03 + aa, sSeg(q, tb, vec2(-0.6, -0.12 + ts)));
  ink = max(ink, max(tl, tr) * 0.85);
  // 胸鳍：两小撇
  float fin = 1.0 - smoothstep(0.014 - aa, 0.014 + aa, min(sSeg(q, vec2(0.12, 0.08), vec2(0.02, 0.17)), sSeg(q, vec2(0.12, -0.08), vec2(0.02, -0.17))));
  ink = max(ink, fin * 0.55);
  // 眼：一个圈，眼珠顶在圈边，朝桥上的人翻上去
  vec2 toEye = uSchoolEye.xz - vWorldPos.xz;
  vec2 dd = vS3.xy;
  vec2 lookL = normalize(vec2(dot(toEye, dd), dot(toEye, vec2(-dd.y, dd.x))) + 1e-4);
  float side = lookL.y >= 0.0 ? 1.0 : -1.0;
  vec2 eye = vec2(0.3, 0.052 * side);
  float er = 0.036;
  float ring = 1.0 - smoothstep(0.006, 0.006 + aa, abs(length(q - eye) - er));
  float inside = 1.0 - smoothstep(er - aa, er, length(q - eye));
  vec2 pup = eye + lookL * er * 0.55;
  float pupil = 1.0 - smoothstep(0.014, 0.014 + aa, length(q - pup));
  // 眼白：留出绢色
  float clearK = inside * (1.0 - pupil);
  ink = max(ink * (1.0 - clearK * 0.92), max(ring, pupil));
  // 头一尾游过来时，水面上一道淡淡的 V
  float v = 0.0;
  if (vee > 0.01) {
    vec2 h = vec2(0.42, 0.0);
    float vl = sSeg(p, h, vec2(-1.35, 0.5));
    float vr = sSeg(p, h, vec2(-1.35, -0.5));
    float k = clamp((0.42 - p.x) / 1.77, 0.0, 1.0);
    v = (1.0 - smoothstep(0.004, 0.012 + aa, min(vl, vr))) * (1.0 - k) * vee * 0.55;
  }
  float depthA = mix(0.9, 0.32, clamp((depth - 0.2) / 0.4, 0.0, 1.0));
  float a = max(ink * depthA, v) * alpha;
  // 夜里：沉在青纸里的一个暗影，描一圈泥金（找到泥金之前是银）
  float edge = (1.0 - smoothstep(0.0, aa * 2.5, abs(body) - 0.004)) * step(q.x, 0.45);
  float nightLine = max(max(edge, max(tl, tr) * 0.8), max(ring, pupil));
  float nightA = max(max(bodyK * 0.45, nightLine), v) * mix(1.0, 0.55, clamp((depth - 0.2) / 0.4, 0.0, 1.0)) * alpha;
  a = mix(a, nightA, uNight);
  if (a <= 0.004) return vec4(0.0);
  vec3 col = INK_WARM;
  col = mix(col, C_CINNABAR, red * pigCov(PIG_RED, vWorldPos) * step(v, ink * depthA) * (1.0 - max(ring, pupil)));
  vec3 nc = mix(lbNight(col) * 0.8, lbNightLine(), max(nightLine, v));
  col = mix(col, nc, uNight);
  return vec4(col, a);
}
`,
    })
    const mesh = fxMesh(geo, mat, 'fx-school', 6)
    mesh.userData.school = this
    g.scene.add(mesh)
  }

  /** 离中间几折最近的一点 */
  private nearest(x: number, z: number, out: Near): Near {
    let bd = Infinity
    const P = this.path
    for (let i = 0; i + 1 < P.length; i++) {
      const [ax, az] = P[i]
      const [bx, bz] = P[i + 1]
      const ux = bx - ax
      const uz = bz - az
      const L2 = ux * ux + uz * uz
      const u = clamp(((x - ax) * ux + (z - az) * uz) / L2, 0, 1)
      const px = ax + ux * u
      const pz = az + uz * u
      const d = Math.hypot(x - px, z - pz)
      if (d < bd) {
        bd = d
        const L = Math.sqrt(L2)
        out.d = d
        out.x = px
        out.z = pz
        out.tx = ux / L
        out.tz = uz / L
        out.nx = -uz / L
        out.nz = ux / L
        out.side = (x - px) * out.nx + (z - pz) * out.nz >= 0 ? 1 : -1
        out.seg = i
        out.u = u
      }
    }
    return out
  }

  /** 桥上的人此刻能不能看鱼：不在过场里、不在研色、不在船上 */
  private quiet(): boolean {
    const g = this.g
    const ui = isUiExt(g.ui) ? g.ui : null
    if (ui && (ui.cinematic || ui.overlayOpen || ui.title.visible)) return false
    if (g.interact?.busy) return false
    if (g.boat?.aboard) return false
    return true
  }

  /** 自己记下的（ui/hints.ts 存档时会把 save.hints 整个换成它认得的那些：每帧补回去） */
  private known = new Set<string>()

  private learn(id: string): void {
    this.known.add(id)
    this.keepHints()
  }

  private keepHints(): void {
    const h = (this.g.save.data.hints ??= [])
    for (const id of h) if (id.startsWith('haoliang')) this.known.add(id)
    for (const id of this.known) if (!h.includes(id)) h.push(id)
  }

  private hint(id: string): boolean {
    return this.known.has(id) || (this.g.save.data.hints?.includes(id) ?? false)
  }

  /** 围成一圈：中心在人脚下那一点往镜头看得见的那边挪出去 */
  private startGather(): void {
    const g = this.g
    const s = g.player.state
    const nr = this.near
    // 镜头看着哪一边：那边的水才看得见
    g.camera.getWorldDirection(this.camDir)
    let side = Math.sign(this.camDir.x * nr.nx + this.camDir.z * nr.nz)
    if (Math.abs(this.camDir.x * nr.nx + this.camDir.z * nr.nz) < 0.15) {
      side = Math.sign(-Math.sin(s.yaw) * nr.nx - Math.cos(s.yaw) * nr.nz) || 1
    }
    if (side === 0) side = 1
    this.nx = nr.nx * side
    this.nz = nr.nz * side
    this.tx = nr.tx
    this.tz = nr.tz
    this.cx = nr.x + this.nx * BAND_MID
    this.cz = nr.z + this.nz * BAND_MID
    this.anchorX = s.position.x
    this.anchorZ = s.position.z
    this.mode = 'gather'
    this.gatherT = 0
    this.kissT = 3 + this.rng() * 2
    this.inscribed = false
    this.ringA = this.rng() * Math.PI * 2
    this.count = this.rng() < 0.5 ? 7 : 8
    const r = this.rng
    for (let i = 0; i < N; i++) {
      const f = this.fish[i]
      if (i >= this.count) {
        if (f.mode !== 'off') f.mode = 'out'
        continue
      }
      f.slot = i
      if (f.mode === 'follow' || f.mode === 'ring' || f.mode === 'in') {
        // 跟着人的那尾就地入圈
        f.mode = 'in'
        f.delay = 0
        f.v = 0
        continue
      }
      // 从栏杆外六七米的深处来，头一尾先到
      const off = (r() - 0.5) * 9
      const out = 6.5 + r() * 2
      f.x = this.cx + this.tx * off + this.nx * out
      f.z = this.cz + this.tz * off + this.nz * out
      f.a = Math.atan2(this.cz - f.z, this.cx - f.x)
      f.sp = 1.8
      f.depth = 0.6
      f.alpha = 0
      f.mode = 'in'
      f.delay = i === 0 ? 0 : 0.6 + i * 0.2 + r() * 0.3
      f.v = i === 0 ? 1 : 0
    }
  }

  private scatter(fast: boolean): void {
    const s = this.g.player.state
    const r = this.rng
    let flicks = 0
    for (const f of this.fish) {
      if (f.mode === 'off') continue
      // 背着人逃开
      const ax = f.x - s.position.x
      const az = f.z - s.position.z
      f.a = Math.atan2(az, ax) + (r() - 0.5) * 1.1
      f.sp = fast ? 11 : 5.5 + r() * 1.5
      f.mode = 'out'
      f.delay = 0
      f.v = 0
      if (f.alpha > 0.3 && flicks < 3) {
        // 甩尾的那一下：一圈水纹
        addRipple(f.x, LAKE_LEVEL, f.z, this.g.time + flicks * 0.07)
        flicks++
      }
    }
    if (this.looking) {
      this.g.player.lookHint(null)
      this.looking = false
    }
    this.debug.lastScatter = fast ? 'fast' : 'walk'
    this.mode = 'scatter'
    this.stillT = 0
  }

  update(dt: number): void {
    if (dt <= 0) return
    this.keepHints()
    const g = this.g
    const s = g.player.state
    const p = s.position
    const nr = this.nearest(p.x, p.z, this.near)
    const quiet = this.quiet()
    const onBridge = nr.d < ON_BRIDGE && p.y > 0.4 && p.y < 1.6 && (s.move === 'ground' || s.move === 'still') && !g.player.carrying
    const still = onBridge && s.move === 'ground' && s.speed < 0.2 && s.control && quiet

    // —— 站定 → 鱼来 ——
    this.stillT = still ? this.stillT + dt : 0
    if (this.mode !== 'gather' && this.stillT >= STILL_T) this.startGather()

    // —— 第一次走过这几折：一尾鱼跟着人影 ——
    const walking = onBridge && quiet && s.speed > 0.3 && !s.sprinting
    if (this.mode === 'idle' && !this.followDone && !this.hint('haoliang1') && walking) {
      const f = this.fish[0]
      if (f.mode === 'off') {
        g.camera.getWorldDirection(this.camDir)
        this.followSide = Math.sign(this.camDir.x * this.mainNx + this.camDir.z * this.mainNz) || 1
        const side = this.followSide * (Math.sign(nr.nx * this.mainNx + nr.nz * this.mainNz) || 1)
        f.x = nr.x + nr.nx * side * 3.2 + Math.sin(s.yaw) * 1.2
        f.z = nr.z + nr.nz * side * 3.2 + Math.cos(s.yaw) * 1.2
        f.a = -Math.PI / 2 - s.yaw
        f.sp = 1.2
        f.depth = 0.6
        f.alpha = 0
        f.mode = 'follow'
        f.v = 0
        f.delay = 0
        this.followOn = true
      }
    }
    if (this.followOn && this.mode === 'idle') {
      const f = this.fish[0]
      if (f.mode === 'follow' && (!onBridge || !quiet || s.sprinting)) {
        f.mode = 'out'
        f.sp = 2.5
        this.followDone = true
        this.followOn = false
      }
    }

    // —— 围着的时候：人一动就散；跳、跑立刻没了；过场、研色、上船：悄悄沉下去 ——
    if (this.mode === 'gather') {
      this.gatherT += dt
      const moved = Math.hypot(p.x - this.anchorX, p.z - this.anchorZ)
      if (!quiet) {
        for (const f of this.fish) if (f.mode !== 'off') f.mode = 'out'
        this.mode = 'scatter'
        if (this.looking) {
          g.player.lookHint(null)
          this.looking = false
        }
      } else if (s.move === 'air' || s.sprinting || s.move === 'glide' || s.move === 'swim' || s.move === 'climb') {
        this.scatter(true)
      } else if (s.speed > 0.45 || moved > 0.9 || !onBridge) {
        this.scatter(false)
      }
    }

    // —— 一尾尾地游 ——
    const t = g.time
    this.ringA += dt * 0.11
    let cxSum = 0
    let czSum = 0
    let nIn = 0
    let alive = 0
    for (let i = 0; i < N; i++) {
      const f = this.fish[i]
      if (f.mode === 'off') continue
      alive++
      if (f.delay > 0) {
        f.delay -= dt
        continue
      }
      let tx = f.x
      let tz = f.z
      let vmax = 1.6
      let wantDepth = 0.35
      if (f.mode === 'in' || f.mode === 'ring') {
        // 圈上的位子：沿桥拉长的椭圆，各自慢慢转
        const th = this.ringA + (f.slot / this.count) * Math.PI * 2 + Math.sin(t * 0.3 + f.wob) * 0.25
        const along = Math.cos(th) * 2.8
        const out = Math.sin(th) * 0.55
        tx = this.cx + this.tx * along + this.nx * out
        tz = this.cz + this.tz * along + this.nz * out
        const dd = Math.hypot(tx - f.x, tz - f.z)
        vmax = f.mode === 'in' ? 2.3 : 0.55
        if (f.mode === 'in' && dd < 0.8) f.mode = 'ring'
        wantDepth = f.mode === 'ring' ? 0.24 + 0.14 * (0.5 + 0.5 * Math.sin(t * 0.4 + f.wob)) : 0.45
        if (f.mode === 'ring') {
          cxSum += f.x
          czSum += f.z
          nIn++
        }
      } else if (f.mode === 'follow') {
        // 跟着人影：在人身侧的栏杆外一米多，稍稍落后（一直在桥的同一边）
        const side = this.followSide * (Math.sign(nr.nx * this.mainNx + nr.nz * this.mainNz) || 1)
        // 瞄着人半秒后的位置
        tx = nr.x + nr.nx * side * (DECK_HW + 1.55) + s.velocity.x * 0.5
        tz = nr.z + nr.nz * side * (DECK_HW + 1.55) + s.velocity.z * 0.5
        vmax = Math.max(1.8, s.speed * 1.9)
        wantDepth = 0.3
      }

      if (f.mode === 'out') {
        // 散开：一直往前，越游越深、越淡，慢下来
        f.sp = damp(f.sp, 1.2, 1.4, dt)
        f.depth = Math.min(0.6, f.depth + dt * 0.5)
        f.alpha = Math.max(0, f.alpha - dt * (f.sp > 8 ? 3.2 : 0.9))
        f.tail += dt * (6 + f.sp * 4)
        f.bend = damp(f.bend, 0, 4, dt)
        if (f.alpha <= 0) {
          f.mode = 'off'
          f.sp = 0
        }
      } else {
        const dx = tx - f.x
        const dz = tz - f.z
        const dd = Math.hypot(dx, dz)
        const want = Math.atan2(dz, dx)
        const err = angleDelta(f.a, want)
        const rate = f.mode === 'follow' ? 4 : 2.4
        const turn = clamp(err, -rate * dt, rate * dt)
        f.a += turn
        f.bend = damp(f.bend, clamp(-turn / dt * 0.05, -0.12, 0.12), 6, dt)
        // 跟人的那尾：人走多快它就游多快（再加上落下的那一截）
        const lead = f.mode === 'follow' ? dd * 1.2 + s.speed * 0.95 : dd * 0.9 + 0.2
        const goal = Math.min(vmax, lead) * Math.max(0.25, Math.cos(err))
        f.sp = damp(f.sp, goal, 2.2, dt)
        f.depth = damp(f.depth, wantDepth, 1.2, dt)
        f.alpha = Math.min(1, f.alpha + dt * 0.7)
        f.tail += dt * (2.2 + f.sp * 5)
        // 头一尾游近了，V 淡下去
        f.v = f.mode === 'in' ? f.v : damp(f.v, 0, 1.5, dt)
      }
      f.x += Math.cos(f.a) * f.sp * dt
      f.z += Math.sin(f.a) * f.sp * dt

      // 不钻到桥底下、不游上岸：离桥中线至少一米多，水至少 0.8 米深
      if (f.mode !== 'off') {
        const fn = this.nearest(f.x, f.z, this.tmpNear)
        const keep = f.mode === 'ring' ? BAND0 : DECK_HW + 0.5
        const wantSide =
          f.mode === 'follow'
            ? this.followSide * (Math.sign(fn.nx * this.mainNx + fn.nz * this.mainNz) || 1)
            : this.mode === 'gather'
              ? Math.sign(fn.nx * this.nx + fn.nz * this.nz) || 1
              : fn.side
        const sideNow = fn.side
        const wrong = sideNow !== wantSide && f.mode !== 'out'
        if (fn.d < keep && !wrong && fn.d > 1e-3) {
          // 太贴桥了：从最近那一点径直推开（拐角外侧也绕得过去）
          f.x = fn.x + ((f.x - fn.x) / fn.d) * keep
          f.z = fn.z + ((f.z - fn.z) / fn.d) * keep
        } else if ((fn.d < keep || (wrong && fn.d < BAND1)) && f.mode !== 'out') {
          f.x = fn.x + fn.nx * wantSide * keep
          f.z = fn.z + fn.nz * wantSide * keep
        } else if (fn.d < keep) {
          f.x = fn.x + fn.nx * sideNow * keep
          f.z = fn.z + fn.nz * sideNow * keep
        }
        if (f.mode === 'ring' && fn.d > BAND1) {
          f.x = fn.x + fn.nx * fn.side * BAND1
          f.z = fn.z + fn.nz * fn.side * BAND1
        }
        const depthHere = g.world.waterLevelAt(f.x, f.z) - g.world.heightAt(f.x, f.z)
        if (!(depthHere > 0.8)) {
          f.x -= Math.cos(f.a) * f.sp * dt
          f.z -= Math.sin(f.a) * f.sp * dt
          f.a += Math.PI * 0.5 * dt
          if (f.mode === 'out') f.alpha = Math.max(0, f.alpha - dt * 2)
        }
      }
    }
    if (this.mode === 'scatter' && alive === 0) this.mode = 'idle'
    if (this.mode === 'idle' && alive === 0 && this.followOn) this.followOn = false

    // —— 围好了：看鱼、偶尔吻水、题字 ——
    if (this.mode === 'gather') {
      if (nIn >= 2) {
        this.lookAt.set(cxSum / nIn, LAKE_LEVEL, czSum / nIn)
        g.player.lookHint(this.lookAt)
        this.looking = true
        // 镜头也跟着慢慢低下头，看得见栏杆外的水（玩家自己转镜头时压得过它）
        const rig = g.player.rig
        if (nIn >= 3 && rig.pitch > -0.52) rig.pitch = damp(rig.pitch, -0.52, 0.5, dt)
      } else {
        this.lookAt.set(this.cx, LAKE_LEVEL, this.cz)
      }
      this.kissT -= dt
      if (nIn >= 3 && this.kissT <= 0) {
        this.kissT = 2.5 + this.rng() * 4
        const k = Math.floor(this.rng() * N)
        const f = this.fish[k]
        if (f.mode === 'ring') {
          const hx = f.x + Math.cos(f.a) * f.size * 0.4
          const hz = f.z + Math.sin(f.a) * f.size * 0.4
          addRipple(hx, LAKE_LEVEL, hz, t)
          f.depth = 0.12
          g.audio.play('water.kiss', { pos: this.kissAt.set(hx, LAKE_LEVEL, hz), volume: 0.5 })
          this.debug.kisses++
        }
      }
      // 站定算起十二三秒
      if (!this.inscribed && nIn >= 4 && this.gatherT >= 9.5) {
        this.inscribed = true
        const ui = isUiExt(g.ui) ? g.ui : null
        if (!this.hint('haoliang1')) {
          this.learn('haoliang1')
          ui?.inscribe(VERSE1, 4.5, 'right')
          this.debug.inscribed = VERSE1
        } else if (!this.hint('haoliang2')) {
          this.learn('haoliang2')
          ui?.inscribe(VERSE2, 5, 'right')
          this.debug.inscribed = VERSE2
        }
      }
    }
    this.eye.set(p.x, p.y + 1.5, p.z)

    // —— 写给 GPU ——
    const F = this.aF.array as Float32Array
    const G = this.aG.array as Float32Array
    const H = this.aH.array as Float32Array
    for (let i = 0; i < N; i++) {
      const f = this.fish[i]
      const on = f.mode !== 'off' && f.delay <= 0
      F[i * 4] = f.x
      F[i * 4 + 1] = f.z
      F[i * 4 + 2] = f.a
      F[i * 4 + 3] = f.size
      G[i * 4] = on ? f.alpha : 0
      G[i * 4 + 1] = f.tail
      G[i * 4 + 2] = f.bend
      G[i * 4 + 3] = f.v
      H[i * 4] = f.depth
      H[i * 4 + 1] = f.red
      H[i * 4 + 2] = 0
      H[i * 4 + 3] = 0
    }
    this.aF.needsUpdate = true
    this.aG.needsUpdate = true
    this.aH.needsUpdate = true
  }

  /** 测试读：每尾鱼此刻在哪、看不看得见 */
  snapshot(): { x: number; z: number; alpha: number; mode: string; depth: number }[] {
    return this.fish.map((f) => ({ x: f.x, z: f.z, alpha: f.mode === 'off' || f.delay > 0 ? 0 : f.alpha, mode: f.mode, depth: f.depth }))
  }
}
