// 小生灵：像长卷里那些小小的鸟——几笔就是一只。
//   · 雁：隔几分钟，一行“人”字雁从山谷上空飞过；
//   · 鹤：两三只绕着主峰盘旋，有时落到湖边浅水里站着，旅人走近就振翅飞走（有了朱砂，头顶才是红的）；
//   · 鱼：湖里偶尔跃起一尾，落下一圈涟漪；
//   · 燕：要下雨之前，贴着水面低飞；
//   · 蝶：晴天的白昼，在旅人附近的野花、枫树边飞几只；从不挡在镜头和旅人之间（飞进去就淡掉）。
// 位置都在 CPU 上算（一共二十几只），每帧写进实例属性；画法在片元里按种类画。

import * as THREE from 'three'
import { clamp, damp, mulberry32, smoothstep } from '../../core/math'
import { vnoise2 } from '../../core/noise'
import type { Game, Landmark } from '../../core/types'
import { makeStrokeMaterial } from '../../render/materials'
import type { EnvImpl } from '../index'
import { addRipple, waterInfo } from '../water'
import { FX_VERT_COMMON, fxMesh, instanced, quadGeometry } from './lib'

const GEESE = 11
const CRANES = 3
const SWALLOWS = 5
const BUTTERFLIES = 4
const FISH = 1
const N = GEESE + CRANES + SWALLOWS + BUTTERFLIES + FISH

const T_GOOSE = 0
const T_CRANE_FLY = 1
const T_CRANE_STAND = 2
const T_SWALLOW = 3
const T_BUTTERFLY = 4
const T_FISH = 5

interface Crane {
  mode: 'circle' | 'descend' | 'stand' | 'takeoff'
  pos: THREE.Vector3
  vel: THREE.Vector3
  ang: number
  radius: number
  alt: number
  flap: number
  spot: number
  timer: number
}

/**
 * 鱼跳的去处：near 不为空时（有人撑船），鱼多半跳在它附近、也跳得勤一些。game/boat.ts 每帧写。
 */
export const lifeBias: { near: THREE.Vector3 | null } = { near: null }

export class Life {
  private g: Game
  private rng = mulberry32(31337)
  private aP: THREE.InstancedBufferAttribute
  private aQ: THREE.InstancedBufferAttribute
  private aR: THREE.InstancedBufferAttribute
  private peak = new THREE.Vector3(55, 212, -304)
  private spots: THREE.Vector3[] = []
  // 雁
  private skeinT = 50
  private skein = { on: false, t: 0, dur: 0, from: new THREE.Vector3(), dir: new THREE.Vector3(), count: 9 }
  // 鹤
  private cranes: Crane[] = []
  private landCool = 90
  // 鱼
  private fishT = 12
  private fish = { on: false, t: 0, pos: new THREE.Vector3(), dir: new THREE.Vector2(1, 0), splashed: false }
  // 燕、蝶
  private swallowAmt = 0
  private swallowC = new THREE.Vector3()
  private swallowFresh = true
  private swallowSeek = 0
  private swallowT = new THREE.Vector3()
  private butterAmt = 0
  private butterAnchor = Array.from({ length: BUTTERFLIES }, () => new THREE.Vector3(0, -1e4, 0))
  /** 每只蝶此刻的可见度（挡在镜头和旅人之间、贴着镜头时淡掉） */
  private butterVis = new Float32Array(BUTTERFLIES)
  /** 淡着（看不见）有多久了：久了就换个地方落 */
  private butterHid = new Float32Array(BUTTERFLIES)
  private tmp = new THREE.Vector3()
  private fwd = new THREE.Vector3()
  private tmp2 = new THREE.Vector3()

  constructor(g: Game) {
    this.g = g
    const peak = g.world.layout.landmarks.find((l: Landmark) => l.kind === 'peak')
    if (peak) this.peak.copy(peak.pos)
    this.findSpots()
    const { geo, data } = instanced(quadGeometry(), N, { aP: 4, aQ: 4, aR: 4 })
    this.aP = data.aP
    this.aQ = data.aQ
    this.aR = data.aR
    for (let i = 0; i < CRANES; i++) {
      const c: Crane = {
        mode: 'circle',
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        ang: (i / CRANES) * Math.PI * 2 + this.rng(),
        radius: 70 + 35 * this.rng(),
        alt: this.peak.y - 25 + 40 * this.rng(),
        flap: this.rng() * 10,
        spot: -1,
        timer: 0,
      }
      this.circlePos(c, c.pos)
      this.cranes.push(c)
    }
    // 开局时有一只站在离卷首不远的湖边：走近了，它就飞走
    if (this.spots.length) {
      const c = this.cranes[CRANES - 1]
      c.mode = 'stand'
      c.spot = 0
      c.pos.copy(this.spots[0])
      c.timer = 1e9
    }

    const mat = makeStrokeMaterial({
      name: 'fx-life',
      vertex: /* glsl */ `
attribute vec4 aP;
attribute vec4 aQ;
attribute vec4 aR;
out vec4 vFx;
out vec4 vFx2;
${FX_VERT_COMMON}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  vec3 c = aP.xyz;
  float dist = distance(c, cameraPosition);
  // 远了不小过几个参考像素（远处的鸟是一个小小的墨点“v”）
  float minPx = aQ.w < 0.5 ? 11.0 : aQ.w < 1.5 ? 24.0 : aQ.w < 2.5 ? 15.0 : aQ.w < 3.5 ? 12.0 : aQ.w < 4.5 ? 12.0 : 10.0;
  float s = max(aP.w, fxPx(dist) * minPx);
  vec3 R = fxCamRight();
  vec3 Up = fxCamUp();
  // 侧面画的（鹤、鱼）：朝向在画面上向左还是向右
  float face = dot(vec3(aQ.x, 0.0, aQ.y), R) < 0.0 ? -1.0 : 1.0;
  wp = c + R * position.x * s + Up * position.y * s;
  vFx = vec4(position.x * face, position.y, aQ.z, aQ.w);
  vFx2 = aR;
}
`,
      fragment: /* glsl */ `
in vec4 vFx;
in vec4 vFx2;
float sdSeg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
float sdEll(vec2 p, vec2 r) {
  float k = length(p / r);
  return (k - 1.0) * min(r.x, r.y);
}
// 一笔：两段折线，粗细从 w0 收到 w1
float stroke2(vec2 p, vec2 a, vec2 b, vec2 c, float w0, float w1, float aa) {
  float d1 = sdSeg(p, a, b);
  float d2 = sdSeg(p, b, c);
  float w = d1 < d2 ? mix(w0, (w0 + w1) * 0.5, clamp(dot(p - a, b - a) / dot(b - a, b - a), 0.0, 1.0))
                    : mix((w0 + w1) * 0.5, w1, clamp(dot(p - b, c - b) / dot(c - b, c - b), 0.0, 1.0));
  return 1.0 - smoothstep(w - aa, w + aa, min(d1, d2));
}
float line1(vec2 p, vec2 a, vec2 b, float w, float aa) {
  return 1.0 - smoothstep(w - aa, w + aa, sdSeg(p, a, b));
}
// 三角形的有向距离（蝶的前翅）
float sdTri(vec2 p, vec2 p0, vec2 p1, vec2 p2) {
  vec2 e0 = p1 - p0, e1 = p2 - p1, e2 = p0 - p2;
  vec2 v0 = p - p0, v1 = p - p1, v2 = p - p2;
  vec2 pq0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0.0, 1.0);
  vec2 pq1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0.0, 1.0);
  vec2 pq2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0.0, 1.0);
  float sg = sign(e0.x * e2.y - e0.y * e2.x);
  vec2 d = min(min(vec2(dot(pq0, pq0), sg * (v0.x * e0.y - v0.y * e0.x)),
                   vec2(dot(pq1, pq1), sg * (v1.x * e1.y - v1.y * e1.x))),
                   vec2(dot(pq2, pq2), sg * (v2.x * e2.y - v2.y * e2.x)));
  return -sqrt(d.x) * sign(d.y);
}
vec4 stroke() {
  vec2 p = vFx.xy;
  float kind = vFx.w;
  float f = sin(vFx.z);
  float aa = fwidth(p.x) * 0.9 + 0.01;
  float alpha = vFx2.x;
  float ink = 0.0;
  float white = 0.0;
  float red = 0.0;
  vec3 tint = SILK_LIGHT;
  if (kind < 0.5 || abs(kind - 3.0) < 0.5) {
    // 雁、燕：一个小小的“v”，两翼上下扇
    float sw = kind < 0.5 ? 1.0 : 1.25;
    float tipY = 0.05 + 0.5 * f;
    ink = max(stroke2(p, vec2(0.0, -0.05), vec2(-0.42 * sw, 0.12 + 0.2 * f), vec2(-0.92, tipY), 0.075, 0.02, aa),
              stroke2(p, vec2(0.0, -0.05), vec2(0.42 * sw, 0.12 + 0.2 * f), vec2(0.92, tipY), 0.075, 0.02, aa));
    ink = max(ink, 1.0 - smoothstep(0.07 - aa, 0.07 + aa, length(p - vec2(0.0, -0.06))));
    if (kind > 0.5) {
      // 燕尾
      ink = max(ink, line1(p, vec2(0.0, -0.08), vec2(-0.14, -0.5), 0.03, aa));
      ink = max(ink, line1(p, vec2(0.0, -0.08), vec2(0.14, -0.5), 0.03, aa));
    }
  } else if (kind < 1.5) {
    // 飞鹤（侧面）：长颈向前，长腿拖后，双翼宽，翼尖墨色
    vec2 q = p * 1.1;
    float body = sdEll(q - vec2(0.0, 0.0), vec2(0.26, 0.09));
    white = max(white, 1.0 - smoothstep(-aa, aa, body));
    ink = max(ink, (1.0 - smoothstep(0.0, aa * 2.0, abs(body) - 0.012)) * 0.8);
    ink = max(ink, line1(q, vec2(0.22, 0.03), vec2(0.66, 0.08), 0.022, aa));
    ink = max(ink, line1(q, vec2(0.66, 0.08), vec2(0.84, 0.05), 0.015, aa));
    red = 1.0 - smoothstep(0.03 - aa, 0.03 + aa, length(q - vec2(0.66, 0.11)));
    ink = max(ink, line1(q, vec2(-0.22, -0.02), vec2(-0.86, -0.07), 0.012, aa));
    // 翼：从背上斜出去，扇动；翼尖一截墨
    vec2 tip = vec2(-0.18, 0.12 + 0.7 * f);
    vec2 mid = vec2(-0.02, 0.06 + 0.35 * f);
    float wd = sdSeg(q, vec2(0.05, 0.03), mid);
    float wd2 = sdSeg(q, mid, tip);
    float wing = 1.0 - smoothstep(0.07 - aa, 0.07 + aa, min(wd, wd2));
    float tipK = smoothstep(0.55, 0.75, clamp(dot(q - mid, tip - mid) / dot(tip - mid, tip - mid), 0.0, 1.0)) * step(wd2, wd);
    white = max(white, wing * (1.0 - tipK));
    ink = max(ink, wing * tipK);
    float wr = abs(min(wd, wd2) - 0.07);
    ink = max(ink, (1.0 - smoothstep(0.0, aa * 2.0, wr - 0.008)) * 0.6);
  } else if (kind < 2.5) {
    // 立鹤：白身、黑尾、S 颈、细长腿；低头啄理羽毛时颈弯下去
    float bob = vFx2.y;
    vec2 q = p;
    float body = sdEll(q - vec2(0.0, 0.12), vec2(0.28, 0.13));
    white = max(white, 1.0 - smoothstep(-aa, aa, body));
    ink = max(ink, (1.0 - smoothstep(0.0, aa * 2.0, abs(body) - 0.012)) * 0.8);
    ink = max(ink, 1.0 - smoothstep(-aa, aa, sdEll(q - vec2(-0.26, 0.1), vec2(0.1, 0.07))));
    vec2 n0 = vec2(0.2, 0.2);
    vec2 n1 = mix(vec2(0.32, 0.42), vec2(0.36, 0.2), bob);
    vec2 n2 = mix(vec2(0.26, 0.66), vec2(0.5, 0.0), bob);
    ink = max(ink, stroke2(q, n0, n1, n2, 0.03, 0.022, aa));
    red = 1.0 - smoothstep(0.035 - aa, 0.035 + aa, length(q - n2 - vec2(0.0, 0.035)));
    ink = max(ink, line1(q, n2, n2 + mix(vec2(0.17, -0.03), vec2(0.1, -0.15), bob), 0.014, aa));
    ink = max(ink, line1(q, vec2(-0.02, 0.02), vec2(0.0, -0.92), 0.013, aa));
    ink = max(ink, line1(q, vec2(0.06, 0.02), vec2(0.1, -0.92), 0.013, aa));
  } else if (kind < 4.5) {
    // 蝶：前翅尖、往前上方斜出去（翅尖一点墨），后翅小而圆；一圈清楚的墨线。开合时翅膀横向收窄
    float open = abs(cos(vFx.z));
    float ok = max(open, 0.12);
    vec2 q = vec2(abs(p.x) / ok, p.y);
    float fore = sdTri(q, vec2(0.03, 0.16), vec2(0.86, 0.66), vec2(0.5, -0.06)) - 0.025;
    // 后翅：小，往下收成一个钝尖（不是圆片，免得远看成一对“O”）
    float hind = min(sdEll(q - vec2(0.2, -0.17), vec2(0.17, 0.13)), sdTri(q, vec2(0.04, -0.06), vec2(0.34, -0.12), vec2(0.13, -0.42)) - 0.02);
    float wing = min(fore, hind) * ok;
    white = max(white, 1.0 - smoothstep(-aa, aa, wing));
    ink = max(ink, 1.0 - smoothstep(0.0, aa * 1.5, abs(wing) - 0.022));
    // 前翅尖的一点墨
    ink = max(ink, (1.0 - smoothstep(-aa, aa, (length(q - vec2(0.76, 0.56)) - 0.13) * ok)) * step(fore, 0.0));
    // 身子、触须
    ink = max(ink, line1(p, vec2(0.0, -0.36), vec2(0.0, 0.3), 0.045, aa));
    ink = max(ink, line1(p, vec2(0.0, 0.3), vec2(-0.13, 0.58), 0.014, aa));
    ink = max(ink, line1(p, vec2(0.0, 0.3), vec2(0.13, 0.58), 0.014, aa));
    // 翅膀的颜色：按找到的颜料
    float pick = vFx2.y;
    tint = SILK_LIGHT;
    tint = mix(tint, C_OCHRE_PALE, pigCov(PIG_OCHRE, vWorldPos) * step(pick, 0.4));
    tint = mix(tint, C_AZURITE_PALE, pigCov(PIG_BLUE, vWorldPos) * step(0.4, pick) * step(pick, 0.7));
    tint = mix(tint, C_CINNABAR_PALE, pigCov(PIG_RED, vWorldPos) * step(0.7, pick));
  } else {
    // 鱼：一尾弯弯的墨
    vec2 q = p;
    float bend = vFx2.y;
    q.y -= bend * (q.x * q.x - 0.2);
    float body = sdEll(q - vec2(0.05, 0.0), vec2(0.5, 0.14));
    ink = max(ink, 1.0 - smoothstep(-aa, aa, body));
    ink = max(ink, line1(q, vec2(-0.45, 0.0), vec2(-0.75, 0.18), 0.05, aa));
    ink = max(ink, line1(q, vec2(-0.45, 0.0), vec2(-0.75, -0.18), 0.05, aa));
    white = max(white, (1.0 - smoothstep(-aa, aa, sdEll(q - vec2(0.12, -0.05), vec2(0.3, 0.05)))) * 0.6);
  }
  float a = max(ink, white) * alpha;
  if (a <= 0.003) return vec4(0.0);
  vec3 col = mix(tint, C_WHITE, step(kind, 2.5) * step(0.5, kind));
  col = mix(col, INK_WARM, ink);
  // 丹顶：有了朱砂才红
  col = mix(col, C_CINNABAR, red * pigCov(PIG_RED, vWorldPos));
  return vec4(col, a);
}
`,
    })
    g.scene.add(fxMesh(geo, mat, 'fx-life', 7))
  }

  /** 湖边几处可以站鹤的浅水：离岸 0.6..2 米，彼此分开 */
  private findSpots(): void {
    const g = this.g
    const spawn = g.world.layout.spawn.pos
    const cands: { p: THREE.Vector3; d: number }[] = []
    const r = mulberry32(77)
    for (let i = 0; i < 4000 && cands.length < 400; i++) {
      const x = (r() - 0.5) * 520
      const z = (r() - 0.5) * 520
      const sd = waterInfo.shoreDist(x, z)
      if (sd < 0.7 || sd > 1.8) continue
      const lvl = g.world.waterLevelAt(x, z)
      if (lvl !== g.world.layout.waters[0]?.level) continue
      if (waterInfo.channel(x, z) > 0.1) continue
      const d = Math.hypot(x - spawn.x, z - spawn.z)
      if (d < 45) continue
      cands.push({ p: new THREE.Vector3(x, lvl, z), d })
    }
    cands.sort((a, b) => a.d - b.d)
    for (const c of cands) {
      if (this.spots.every((s) => s.distanceTo(c.p) > 80)) this.spots.push(c.p)
      if (this.spots.length >= 5) break
    }
  }

  private circlePos(c: Crane, out: THREE.Vector3): THREE.Vector3 {
    return out.set(
      this.peak.x + Math.cos(c.ang) * c.radius,
      c.alt + 6 * Math.sin(c.ang * 2.3 + c.radius),
      this.peak.z + Math.sin(c.ang) * c.radius,
    )
  }

  private set(i: number, x: number, y: number, z: number, size: number, hx: number, hz: number, phase: number, kind: number, alpha: number, pose = 0): void {
    const p = this.aP.array as Float32Array
    const q = this.aQ.array as Float32Array
    const r = this.aR.array as Float32Array
    p[i * 4] = x
    p[i * 4 + 1] = y
    p[i * 4 + 2] = z
    p[i * 4 + 3] = size
    q[i * 4] = hx
    q[i * 4 + 1] = hz
    q[i * 4 + 2] = phase
    q[i * 4 + 3] = kind
    r[i * 4] = alpha
    r[i * 4 + 1] = pose
  }

  private hide(i: number): void {
    ;(this.aR.array as Float32Array)[i * 4] = 0
  }

  /**
   * 给一只蝶找个落处：旅人四周 4..14 米、平缓的草地，不在镜头—旅人这条线两侧 2.2 米以内（线一直延到旅人身后 5 米），
   * 离镜头至少 3 米；野花丛边（与 cover.ts 撒花的同一段噪声）、枫林里优先，旅人前方稍优先。找不到返回 false。
   */
  private butterSpot(out: THREE.Vector3, me: THREE.Vector3, cam: THREE.Vector3): boolean {
    const w = this.g.world
    const lx = me.x - cam.x
    const lz = me.z - cam.z
    const ll = Math.hypot(lx, lz) || 1
    const ux = lx / ll
    const uz = lz / ll
    let best = -Infinity
    for (let k = 0; k < 18; k++) {
      const ang = this.rng() * Math.PI * 2
      const d = 4 + this.rng() * 10
      const x = me.x + Math.cos(ang) * d
      const z = me.z + Math.sin(ang) * d
      const h = w.heightAt(x, z)
      if (h <= w.waterLevelAt(x, z) + 0.3 || w.slopeAt(x, z) > 0.25) continue
      // 离镜头—旅人这条线（沿线从镜头到旅人身后 5 米）多远
      const along = (x - cam.x) * ux + (z - cam.z) * uz
      const lat = Math.abs((x - cam.x) * uz - (z - cam.z) * ux)
      if (along > -1 && along < ll + 5 && lat < 2.2) continue
      if (Math.hypot(x - cam.x, z - cam.z) < 3) continue
      let sc = this.rng() * 0.8
      const n = vnoise2(x * 0.045, z * 0.045, 17)
      if (n > 0.48 && n < 0.6 && w.surfaceAt(x, z) === 'grass') sc += 2
      for (const f of w.layout.forests) {
        if (f.kind === 'maple' && Math.hypot(x - f.center.x, z - f.center.y) < f.radius + 6) sc += 3
      }
      // 旅人前方（离镜头比旅人远）的看得见
      if (along > ll) sc += 0.6
      if (sc > best) {
        best = sc
        out.set(x, h, z)
      }
    }
    return best > -Infinity
  }

  /** 这只蝶此刻该有多显（0..1）：画面上落在旅人身上又比旅人近 → 0；离镜头不到 2.5 米 → 0 */
  private butterClear(x: number, y: number, z: number, me: THREE.Vector3, cam: THREE.Vector3): number {
    const dc = Math.hypot(x - cam.x, y - cam.y, z - cam.z)
    let k = smoothstep(2.5, 3.6, dc)
    // 镜头 → 旅人胸口这一段上的锥：越靠近旅人越宽（旅人的身形再放宽 15%，加上蝶自己的翅展）
    const px = me.x - cam.x
    const py = me.y + 1.0 - cam.y
    const pz = me.z - cam.z
    const pl2 = px * px + py * py + pz * pz
    const tt = ((x - cam.x) * px + (y - cam.y) * py + (z - cam.z) * pz) / Math.max(pl2, 1e-6)
    if (tt > 0 && tt < 1.15) {
      const qx = x - (cam.x + px * tt)
      const qy = y - (cam.y + py * tt)
      const qz = z - (cam.z + pz * tt)
      // 竖直方向人高 1.9 米（胸口上下各 1 米），横向半宽 0.45；按 tt 缩到这一处
      const lat = Math.hypot(qx, qz)
      const rh = (0.45 * 1.15 + 0.25) * tt + 0.2
      const rv = (1.0 * 1.15 + 0.25) * tt + 0.2
      const e = Math.max(lat / rh, Math.abs(qy) / rv)
      k = Math.min(k, smoothstep(1.0, 1.5, e))
    }
    return k
  }

  update(dt: number): void {
    const g = this.g
    if (!g.player) return
    const env = g.env as EnvImpl
    const t = g.time
    const me = g.player.state.position
    const cam = g.camera.position
    g.camera.getWorldDirection(this.fwd)
    let slot = 0

    // ── 雁 ──
    const sk = this.skein
    this.skeinT -= dt
    if (!sk.on && this.skeinT <= 0 && env.rain < 0.3) {
      // 从画面前方横穿过去，衬着天：试几条路线，每条都飞在它身后山脊线之上一点（这样是衬着天的），取在画面里最低的一条
      const f = this.tmp.set(this.fwd.x, 0, this.fwd.z).normalize()
      let best = Infinity
      for (let k = 0; k < 8; k++) {
        const side = this.rng() < 0.5 ? -1 : 1
        const dx = -f.z * side + f.x * (this.rng() - 0.5) * 0.6
        const dz = f.x * side + f.z * (this.rng() - 0.5) * 0.6
        const dl = Math.hypot(dx, dz)
        const d = 140 + 140 * this.rng()
        const mx = me.x + f.x * d
        const mz = me.z + f.z * d
        // 身后的山脊线：画面左右各三十来度之内，往外看出去的最大仰角
        let sky = -0.2
        for (let b = -0.6; b <= 0.61; b += 0.04) {
          const bx = f.x * Math.cos(b) - f.z * Math.sin(b)
          const bz = f.x * Math.sin(b) + f.z * Math.cos(b)
          for (let s = 60; s <= 900; s += 15) {
            const h = g.world.heightAt(cam.x + bx * s, cam.z + bz * s)
            sky = Math.max(sky, (h - cam.y) / s)
          }
        }
        // 沿途不撞山
        let top = me.y
        for (let s = -400; s <= 400; s += 40) top = Math.max(top, g.world.heightAt(mx + (dx / dl) * s, mz + (dz / dl) * s))
        const y = Math.max(cam.y + d * (sky + 0.05 + 0.05 * this.rng()), top + 25)
        const elev = (y - cam.y) / d
        if (elev < best) {
          best = elev
          sk.dir.set(dx / dl, 0, dz / dl)
          this.tmp2.set(mx, y, mz)
        }
      }
      sk.from.copy(this.tmp2).addScaledVector(sk.dir, -650)
      sk.dur = 1300 / 14
      sk.t = 0
      sk.on = true
      sk.count = 7 + Math.floor(this.rng() * 5)
    }
    if (sk.on) {
      sk.t += dt
      const fade = smoothstep(0, 6, sk.t) * (1 - smoothstep(sk.dur - 6, sk.dur, sk.t)) * (1 - env.night * 0.6)
      for (let i = 0; i < GEESE; i++) {
        if (i >= sk.count) {
          this.hide(slot + i)
          continue
        }
        // 人字：领头在前，两翼往后斜排开
        const arm = i === 0 ? 0 : i % 2 ? 1 : -1
        const k = Math.ceil(i / 2)
        const back = k * 8 + Math.sin(t * 0.7 + i) * 0.6
        const lat = arm * k * 6.5
        const px = sk.from.x + sk.dir.x * (sk.t * 14 - back) - sk.dir.z * lat
        const pz = sk.from.z + sk.dir.z * (sk.t * 14 - back) + sk.dir.x * lat
        const py = sk.from.y + Math.sin(t * 0.5 + i * 0.7) * 0.6 - k * 0.3
        const flap = t * 5.2 + i * 0.9
        this.set(slot + i, px, py, pz, 0.9, sk.dir.x, sk.dir.z, flap, T_GOOSE, fade * 0.9)
      }
      if (sk.t > sk.dur) {
        sk.on = false
        this.skeinT = 150 + 160 * this.rng()
      }
    } else for (let i = 0; i < GEESE; i++) this.hide(slot + i)
    slot += GEESE

    // ── 鹤 ──
    this.landCool -= dt
    for (let i = 0; i < CRANES; i++) {
      const c = this.cranes[i]
      this.updateCrane(c, dt, me, i)
      const standing = c.mode === 'stand'
      const sp = c.vel.length()
      const hx = sp > 0.1 ? c.vel.x / sp : 1
      const hz = sp > 0.1 ? c.vel.z / sp : 0
      // 盘旋时扇几下、滑一阵
      const glideK = c.mode === 'circle' ? smoothstep(0.2, 0.6, Math.sin(t * 0.4 + i * 2.1)) : 0
      const phase = standing ? 0 : c.flap
      const pose = standing ? smoothstep(0.6, 0.95, Math.sin(t * 0.35 + i * 3.0)) : 0
      const alpha = 1 - env.night * 0.5
      if (!standing && glideK > 0.5) {
        // 滑翔：翅膀平展
        this.set(slot + i, c.pos.x, c.pos.y, c.pos.z, 1.5, hx, hz, 0.15, T_CRANE_FLY, alpha)
      } else {
        this.set(slot + i, c.pos.x, c.pos.y + (standing ? 1.2 : 0), c.pos.z, standing ? 1.25 : 1.5, hx, hz, phase, standing ? T_CRANE_STAND : T_CRANE_FLY, alpha, pose)
      }
    }
    slot += CRANES

    // ── 燕：要下雨之前贴着水面飞 ──
    const nearWater = waterInfo.shoreDist(me.x, me.z) > -60
    const want = (env.rainSoon || (env.rain > 0.02 && env.rain < 0.35)) && nearWater && env.night < 0.5 ? 1 : 0
    this.swallowAmt = clamp(this.swallowAmt + (want ? dt / 4 : -dt / 6), 0, 1)
    if (this.swallowAmt > 0) {
      // 中心跟着旅人前方的水面走（隔一会儿往前找第一处开阔些的水；刚出现时直接放到那儿）
      this.swallowSeek -= dt
      if (this.swallowSeek <= 0 || this.swallowFresh) {
        this.swallowSeek = 1.5
        const fl = Math.hypot(this.fwd.x, this.fwd.z) || 1
        this.swallowT.set(me.x + (this.fwd.x / fl) * 25, 0, me.z + (this.fwd.z / fl) * 25)
        for (let d = 15; d <= 80; d += 8) {
          const x = me.x + (this.fwd.x / fl) * d
          const z = me.z + (this.fwd.z / fl) * d
          if (waterInfo.shoreDist(x, z) > 5) {
            this.swallowT.set(x + (this.fwd.x / fl) * 6, 0, z + (this.fwd.z / fl) * 6)
            break
          }
        }
      }
      const cx = this.swallowT.x
      const cz = this.swallowT.z
      if (this.swallowFresh) {
        this.swallowC.set(cx, 0, cz)
        this.swallowFresh = false
      }
      this.swallowC.x += (cx - this.swallowC.x) * Math.min(1, dt * 0.5)
      this.swallowC.z += (cz - this.swallowC.z) * Math.min(1, dt * 0.5)
      for (let i = 0; i < SWALLOWS; i++) {
        const a = t * (0.9 + 0.17 * i) + i * 1.9
        const rad = 13 + 7 * Math.sin(t * 0.31 + i)
        const x = this.swallowC.x + Math.cos(a) * rad + Math.sin(a * 2.7 + i) * 3
        const z = this.swallowC.z + Math.sin(a * 1.3) * rad
        const ground = Math.max(g.world.heightAt(x, z), g.world.waterLevelAt(x, z))
        const y = ground + 1.3 + 1.0 * Math.sin(a * 1.7 + i)
        const vx = -Math.sin(a) * rad
        const vz = Math.cos(a * 1.3) * rad * 1.3
        const l = Math.hypot(vx, vz) || 1
        this.set(slot + i, x, y, z, 0.32, vx / l, vz / l, t * 11 + i, T_SWALLOW, this.swallowAmt * 0.95)
      }
    } else {
      this.swallowFresh = true
      for (let i = 0; i < SWALLOWS; i++) this.hide(slot + i)
    }
    slot += SWALLOWS

    // ── 蝶：晴天白昼，旅人附近的野花、枫树边 ──
    const fair = env.night < 0.15 && env.rain < 0.05 && env.mist < 0.7 && me.y > g.world.waterLevelAt(me.x, me.z) + 0.3
    this.butterAmt = clamp(this.butterAmt + (fair ? dt / 3 : -dt / 3), 0, 1)
    for (let i = 0; i < BUTTERFLIES; i++) {
      const an = this.butterAnchor[i]
      if (an.distanceTo(me) > 34 || an.y < -1e3 || this.butterHid[i] > 3) {
        this.butterHid[i] = 0
        if (!this.butterSpot(an, me, cam)) an.set(0, -1e4, 0)
      }
      if (an.y < -1e3 || this.butterAmt <= 0) {
        this.hide(slot + i)
        continue
      }
      const a = t * (0.6 + 0.13 * i) + i * 2.3
      const x = an.x + Math.sin(a) * 1.6 + Math.sin(a * 2.9) * 0.5
      const z = an.z + Math.cos(a * 0.8) * 1.6
      const y = g.world.heightAt(x, z) + 0.5 + 0.35 * Math.sin(a * 2.2) + 0.3 * Math.abs(Math.sin(a * 5.1))
      // 挡在镜头和旅人之间（画面上落在人身上）、或贴着镜头：淡掉
      const vis = this.butterClear(x, y, z, me, cam)
      this.butterVis[i] = damp(this.butterVis[i], vis, vis < this.butterVis[i] ? 14 : 3, dt)
      this.butterHid[i] = this.butterVis[i] < 0.05 ? this.butterHid[i] + dt : 0
      const alpha = this.butterAmt * this.butterVis[i]
      if (alpha < 0.004) this.hide(slot + i)
      else this.set(slot + i, x, y, z, 0.17, 1, 0, t * 15 + i * 1.3, T_BUTTERFLY, alpha, (i * 0.37 + 0.2) % 1)
    }
    slot += BUTTERFLIES

    // ── 鱼 ──
    const fs = this.fish
    this.fishT -= dt
    if (!fs.on && this.fishT <= 0) {
      const nb = lifeBias.near
      this.fishT = (14 + this.rng() * 26) * (nb ? 0.55 : 1)
      // 在镜头前方的开阔水面上找一处；有人撑船时多半在船边几米
      const byBoat = nb !== null && this.rng() < 0.7
      for (let k = 0; k < 8; k++) {
        const d = byBoat ? 3.5 + this.rng() * 6 : 9 + this.rng() * 18
        const ang = Math.atan2(this.fwd.z, this.fwd.x) + (this.rng() - 0.5) * (byBoat ? 2.4 : 0.9)
        const x = (byBoat ? nb.x : cam.x) + Math.cos(ang) * d
        const z = (byBoat ? nb.z : cam.z) + Math.sin(ang) * d
        if (waterInfo.shoreDist(x, z) < 4 || waterInfo.channel(x, z) > 0.2) continue
        fs.pos.set(x, g.world.waterLevelAt(x, z), z)
        const fa = this.rng() * Math.PI * 2
        fs.dir.set(Math.cos(fa), Math.sin(fa))
        fs.on = true
        fs.t = 0
        fs.splashed = false
        addRipple(x, fs.pos.y, z, t)
        break
      }
    }
    if (fs.on) {
      fs.t += dt
      const T = 0.85
      const s = fs.t / T
      const x = fs.pos.x + fs.dir.x * s * 1.5
      const z = fs.pos.z + fs.dir.y * s * 1.5
      const y = fs.pos.y + 4 * 0.75 * s * (1 - s) - 0.1
      if (s >= 0.92 && !fs.splashed) {
        fs.splashed = true
        addRipple(x, fs.pos.y, z, t)
      }
      // 身子随着弧线翻：起跳时头朝上，落下时头朝下（用弯曲近似）
      this.set(slot, x, y, z, 0.6, fs.dir.x, fs.dir.y, 0, T_FISH, s < 1 ? 0.9 : 0, (s - 0.5) * 0.8)
      if (s >= 1) fs.on = false
    } else this.hide(slot)
    slot += FISH

    this.aP.needsUpdate = true
    this.aQ.needsUpdate = true
    this.aR.needsUpdate = true
  }

  private updateCrane(c: Crane, dt: number, me: THREE.Vector3, i: number): void {
    const prevX = c.pos.x
    const prevY = c.pos.y
    const prevZ = c.pos.z
    const target = this.tmp
    switch (c.mode) {
      case 'circle': {
        c.ang += (dt * 9) / c.radius
        this.circlePos(c, c.pos)
        c.flap += dt * 4.2
        // 偶尔有一只落到湖边
        if (this.landCool <= 0 && this.spots.length && i < CRANES - 1 && !this.cranes.some((o) => o.mode !== 'circle')) {
          this.landCool = 120 + this.rng() * 140
          let best = -1
          let bd = Infinity
          for (let k = 0; k < this.spots.length; k++) {
            const d = this.spots[k].distanceTo(me)
            if (d > 50 && d < 400 && d < bd) {
              bd = d
              best = k
            }
          }
          if (best >= 0) {
            c.mode = 'descend'
            c.spot = best
          }
        }
        break
      }
      case 'descend': {
        const sp = this.spots[c.spot]
        target.copy(sp)
        const d = c.pos.distanceTo(target)
        const speed = Math.min(12, 2 + d * 0.15)
        c.pos.addScaledVector(target.sub(c.pos).normalize(), Math.min(d, speed * dt))
        c.flap += dt * (d < 15 ? 7 : 3.5)
        if (d < 0.3) {
          c.mode = 'stand'
          c.timer = 70 + this.rng() * 90
          addRipple(sp.x, sp.y, sp.z, this.g.time)
        }
        break
      }
      case 'stand': {
        c.timer -= dt
        // 旅人走近，或者站够了：飞走
        if (c.pos.distanceTo(me) < 24 || c.timer <= 0) {
          c.mode = 'takeoff'
          c.timer = 0
          c.vel.set(c.pos.x - me.x, 0, c.pos.z - me.z).normalize()
          addRipple(c.pos.x, c.pos.y, c.pos.z, this.g.time)
        }
        break
      }
      case 'takeoff': {
        c.timer += dt
        // 背着旅人，先急急地扇着爬升，再兜回主峰去
        const away = c.vel
        const climb = 3 + c.timer * 1.5
        c.pos.x += away.x * Math.min(10, 3 + c.timer * 3) * dt
        c.pos.z += away.z * Math.min(10, 3 + c.timer * 3) * dt
        c.pos.y += climb * dt
        c.flap += dt * 7.5
        if (c.timer > 6) {
          // 回到盘旋的圈上：从现在的位置算一个角度
          c.mode = 'descend'
          c.spot = -1
        }
        if (c.mode === 'descend' && c.spot === -1) {
          c.ang = Math.atan2(c.pos.z - this.peak.z, c.pos.x - this.peak.x)
          c.mode = 'circle'
          // 慢慢并到圈上（下一帧 circlePos 直接设置会跳，这里先把半径、高度对上）
          c.radius = clamp(Math.hypot(c.pos.x - this.peak.x, c.pos.z - this.peak.z), 60, 400)
          c.alt = c.pos.y
        }
        break
      }
    }
    // 盘旋圈太大/太低时慢慢收回来
    if (c.mode === 'circle') {
      c.radius += (85 - c.radius) * Math.min(1, dt * 0.02)
      c.alt += (this.peak.y - 10 - c.alt) * Math.min(1, dt * 0.02)
    }
    if (dt > 0) c.vel.set((c.pos.x - prevX) / dt, (c.pos.y - prevY) / dt, (c.pos.z - prevZ) / dt)
    if (c.mode === 'takeoff') c.vel.y = 0
  }
}
