// 风线：阵风过处，旅人身边偶尔掠过一两笔长长的、末梢打个卷的墨线（画里的“风纹”）。
// 一笔自己写出来：笔头先走，笔尾跟上，整笔随风漂一点，写完就散。同时最多四笔，屏幕上通常一两笔。

import * as THREE from 'three'
import { makeStrokeMaterial } from '../../render/materials'
import { mulberry32 } from '../../core/math'
import type { Game } from '../../core/types'
import type { EnvImpl } from '../index'
import { FX_VERT_COMMON, fxMesh, instanced, ribbonGeometry } from './lib'

const MAX = 4

export class WindLines {
  private g: Game
  private rng = mulberry32(9917)
  private start = Array.from({ length: MAX }, () => new THREE.Vector4(0, -1e4, 0, -100))
  private axis = Array.from({ length: MAX }, () => new THREE.Vector4(1, 0, 0, 10))
  private shape = Array.from({ length: MAX }, () => new THREE.Vector4(1, 0, 3, 1))
  private cool = 2
  private next = 0
  private tmp = new THREE.Vector3()
  private fwd = new THREE.Vector3()
  private tmp2 = new THREE.Vector3()

  constructor(g: Game) {
    this.g = g
    const { geo, data } = instanced(ribbonGeometry(64), MAX, { aIdx: 1 })
    const ia = data.aIdx.array as Float32Array
    for (let i = 0; i < MAX; i++) ia[i] = i
    const mat = makeStrokeMaterial({
      name: 'fx-wind',
      uniforms: {
        uWS: { value: this.start },
        uWA: { value: this.axis },
        uWE: { value: this.shape },
      },
      vertex: /* glsl */ `
attribute float aIdx;
uniform vec4 uWS[${MAX}];
uniform vec4 uWA[${MAX}];
uniform vec4 uWE[${MAX}];
out vec4 vFx;
${FX_VERT_COMMON}
// 笔的路径（在笔自己的平面里，x 顺风，y 朝上），u 0..1
vec2 windPath(float u, vec4 e, float L) {
  float k = 0.72;
  if (u < k) {
    float s = u / k;
    return vec2(s * L * 0.82, L * 0.05 * sin(s * 4.2 + e.y * 6.0) * e.x + L * 0.04 * s * s);
  }
  // 末梢往上卷一个收紧的旋
  float s = (u - k) / (1.0 - k);
  float cr = L * 0.075;
  vec2 end0 = vec2(L * 0.82, L * 0.05 * sin(4.2 + e.y * 6.0) * e.x + L * 0.04);
  float ang = -1.5708 + s * (3.6 + 1.2 * e.w);
  float rad = cr * (1.0 - 0.55 * s);
  return end0 + vec2(0.0, cr) + vec2(cos(ang), sin(ang)) * rad;
}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  int i = int(aIdx + 0.5);
  vec4 S = uWS[i];
  vec4 A = uWA[i];
  vec4 E = uWE[i];
  float age = (uTime - S.w) / E.z;
  float L = A.w;
  // 写的过程：笔头先走，笔尾随后
  float head = smoothstep(0.0, 0.55, age);
  float tail = smoothstep(0.32, 1.0, age);
  float s = position.x;
  float u = mix(tail, head, s);
  float du = 0.004;
  vec2 q = windPath(u, E, L);
  vec2 q2 = windPath(min(u + du, 1.0), E, L);
  vec2 q1 = windPath(max(u - du, 0.0), E, L);
  vec2 tq = normalize(q2 - q1 + 1e-5);
  vec2 nq = vec2(-tq.y, tq.x);
  vec3 R = A.xyz;
  vec3 Up = vec3(0.0, 1.0, 0.0);
  // 随风漂
  vec3 o = S.xyz + vec3(uWind.x, 0.0, uWind.y) * (uTime - S.w) * 2.0;
  vec3 c = o + R * q.x + Up * q.y;
  float dist = distance(c, cameraPosition);
  // 笔肚粗、两头尖
  float taper = sin(clamp(s, 0.0, 1.0) * 3.1416);
  float w = max(0.05 * E.w * taper, fxPx(dist) * 1.1 * taper);
  wp = c + (R * nq.x + Up * nq.y) * w * position.y;
  float alive = step(0.0, age) * step(age, 1.0) * step(0.002, head - tail);
  vFx = vec4(s, position.y, alive, u);
}
`,
      fragment: /* glsl */ `
in vec4 vFx;
vec4 stroke() {
  if (vFx.z <= 0.0) return vec4(0.0);
  float edge = 1.0 - smoothstep(0.4, 1.0, abs(vFx.y));
  // 飞白：顺着笔走的枯笔
  float dry = texture(uBrushTex, vec2(vFx.w * 5.0, vFx.y * 0.08 + 0.3)).a;
  float a = edge * mix(1.0, smoothstep(0.3, 0.65, dry), 0.6) * 0.5;
  return vec4(INK_WARM, a);
}
`,
    })
    g.scene.add(fxMesh(geo, mat, 'fx-wind'))
  }

  private spawn(): void {
    const g = this.g
    const cam = g.camera
    const i = this.next
    this.next = (this.next + 1) % MAX
    const r = this.rng
    cam.getWorldDirection(this.fwd)
    this.fwd.y = 0
    if (this.fwd.lengthSq() < 1e-4) this.fwd.set(0, 0, -1)
    this.fwd.normalize()
    const right = this.tmp.set(-this.fwd.z, 0, this.fwd.x)
    const env = g.env as EnvImpl
    // 笔顺着风在画面上的方向走
    const side = Math.sign(right.x * env.windDir.x + right.z * env.windDir.y) || 1
    const dist = 10 + r() * 24
    const lat = (r() - 0.5) * 2 * dist * 0.55
    const L = 7 + r() * 9
    const p = cam.position
    // 起点在画面中央偏上风的一侧，这样整笔落在画面里
    const x = p.x + this.fwd.x * dist + right.x * (lat - side * L * 0.45)
    const z = p.z + this.fwd.z * dist + right.z * (lat - side * L * 0.45)
    const ground = Math.max(g.world.heightAt(x, z), g.world.waterLevelAt(x, z))
    // 高低落在画面中部（视线上下各几度），但总在地面以上
    cam.getWorldDirection(this.tmp2)
    const pitch = this.tmp2.y / Math.max(0.2, Math.hypot(this.tmp2.x, this.tmp2.z)) + (r() - 0.6) * 0.1
    const y = Math.max(ground + 1.2 + r() * 2, p.y + pitch * dist)
    this.start[i].set(x, y, z, g.time)
    this.axis[i].set(right.x * side, 0, right.z * side, L)
    this.shape[i].set(r() < 0.5 ? 1 : -1, r(), 2.4 + r() * 0.9, 0.7 + r() * 0.6)
  }

  update(dt: number): void {
    const g = this.g
    const env = g.env as EnvImpl
    if (!g.player) return
    const pos = g.player.state.position
    const gust = env.gustAt(pos.x, pos.z)
    const s = env.windStrength
    const air = g.player.state.move === 'glide' ? 1.6 : 1
    this.cool -= dt
    // 阵风正过、风不小：隔一会儿添一笔
    if (this.cool <= 0 && gust > 0.45 && s > 0.3 && env.rain < 0.5) {
      this.spawn()
      this.cool = (1.4 + this.rng() * 2.6) / (air * (0.6 + s))
    } else if (this.cool <= 0) {
      this.cool = 0.5
    }
  }
}
