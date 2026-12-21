// 萤火：夜里，水边和草地上一点点慢慢明灭的光。还没找到泥金时是淡淡的银白，找到之后是金的。
// 加色混合。每只萤火有个“家”（岸边几米内、平缓的低处），在家附近慢慢游；
// 离相机远了、或者活够了，CPU 就在相机附近另找一处合适的岸边给它（只改它那一格，不分配内存）。

import * as THREE from 'three'
import { mulberry32 } from '../../core/math'
import type { Game } from '../../core/types'
import { makeStrokeMaterial } from '../../render/materials'
import type { EnvImpl } from '../index'
import { waterInfo } from '../water'
import { FX_VERT_COMMON, fxMesh, instanced, quadGeometry, touch } from './lib'

const COUNT = 120
const RANGE = 46

export class Fireflies {
  private g: Game
  private rng = mulberry32(6061)
  private aHome: THREE.InstancedBufferAttribute
  private until = new Float32Array(COUNT)
  private cursor = 0
  private fwd = new THREE.Vector3()

  constructor(g: Game) {
    this.g = g
    const { geo, data } = instanced(quadGeometry(), COUNT, { aHome: 4, aF: 4 })
    this.aHome = data.aHome
    const h = data.aHome.array as Float32Array
    const f = data.aF.array as Float32Array
    for (let i = 0; i < COUNT; i++) {
      h.set([0, -1e4, 0, -100], i * 4)
      f.set([this.rng(), this.rng(), this.rng(), this.rng()], i * 4)
    }
    const mat = makeStrokeMaterial({
      name: 'fx-fireflies',
      additive: true,
      vertex: /* glsl */ `
attribute vec4 aHome;
attribute vec4 aF;
out vec4 vFx;
${FX_VERT_COMMON}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  vec3 cam = cameraPosition;
  float t = uTime;
  // 在家附近慢慢游
  vec2 xz = aHome.xz + vec2(sin(t * 0.31 + aF.x * 6.0) + 0.5 * sin(t * 0.73 + aF.y * 4.0), cos(t * 0.27 + aF.y * 6.0) + 0.5 * cos(t * 0.61 + aF.z * 5.0)) * 1.8;
  float y = aHome.y + 0.5 * sin(t * 0.45 + aF.w * 6.0) + 0.25 * sin(t * 1.1 + aF.x * 9.0);
  vec3 c = vec3(xz.x, y, xz.y);
  float dist = distance(c, cam);
  float night = smoothstep(0.45, 0.85, uNight) * (1.0 - smoothstep(0.2, 0.6, uRain));
  // 慢慢亮、慢慢灭
  float blink = smoothstep(0.15, 0.95, 0.5 + 0.5 * sin(t * (0.5 + 0.5 * aF.y) + aF.x * 30.0));
  float age = t - aHome.w;
  float a = night * blink * smoothstep(0.0, 2.0, age) * (1.0 - smoothstep(${(RANGE - 8).toFixed(1)}, ${(RANGE + 4).toFixed(1)}, dist));
  float s = max(0.1, fxPx(dist) * 4.0);
  wp = c + (fxCamRight() * position.x + fxCamUp() * position.y) * s * 3.0;
  vFx = vec4(position.xy, a, aF.z);
}
`,
      fragment: /* glsl */ `
in vec4 vFx;
vec4 stroke() {
  if (vFx.z <= 0.003) return vec4(0.0);
  float r = length(vFx.xy);
  // 一个亮点，外面一圈淡淡的晕
  float core = 1.0 - smoothstep(0.08, 0.26, r);
  float halo = 1.0 - smoothstep(0.15, 1.0, r);
  vec3 pale = mix(C_SILVER, vec3(0.86, 0.92, 0.78), 0.5);
  vec3 col = mix(pale, C_GOLD_BRIGHT, smoothstep(0.0, 60.0, uPigRadius[PIG_GOLD]));
  return vec4(col, (core + halo * halo * 0.3) * vFx.z);
}
`,
    })
    g.scene.add(fxMesh(geo, mat, 'fx-fireflies', 7))
  }

  /** 在相机附近找一处岸边（离水 0..14 米的陆上），找不到就过一会儿再找 */
  private place(i: number): void {
    const g = this.g
    const cam = g.camera.position
    const h = this.aHome.array as Float32Array
    g.camera.getWorldDirection(this.fwd)
    const yaw = Math.atan2(this.fwd.z, this.fwd.x)
    for (let k = 0; k < 8; k++) {
      // 多数放在镜头前方，少数放在四周（转身时也有）
      const a = this.rng() < 0.75 ? yaw + (this.rng() - 0.5) * 2.0 : this.rng() * Math.PI * 2
      const d = 6 + Math.sqrt(this.rng()) * (RANGE - 8)
      const x = cam.x + Math.cos(a) * d
      const z = cam.z + Math.sin(a) * d
      const sd = waterInfo.shoreDist(x, z)
      // 岸上近水处最多；草地上（低处、平缓）也有零星几只
      const ground = g.world.heightAt(x, z)
      const lake = g.world.waterLevelAt(x, z)
      const nearWater = sd > -14 && sd < 1.5
      const meadow = ground > lake + 0.3 && ground < 40 && g.world.slopeAt(x, z) < 0.2 && this.rng() < 0.25
      if (!nearWater && !meadow) continue
      const y = Math.max(ground, lake) + 0.5 + 1.5 * this.rng()
      // 被近处的山坡挡住的就不放（粗略地沿视线取几个点看地面）
      let hidden = false
      for (let s = 1; s < 6 && !hidden; s++) {
        const f = s / 6
        if (g.world.heightAt(cam.x + (x - cam.x) * f, cam.z + (z - cam.z) * f) > cam.y + (y - cam.y) * f) hidden = true
      }
      if (hidden) continue
      h[i * 4] = x
      h[i * 4 + 1] = y
      h[i * 4 + 2] = z
      h[i * 4 + 3] = g.time
      touch(this.aHome, i)
      this.until[i] = g.time + 25 + 30 * this.rng()
      return
    }
    h[i * 4 + 1] = -1e4
    touch(this.aHome, i)
    this.until[i] = g.time + 2 + 3 * this.rng()
  }

  update(): void {
    const g = this.g
    const env = g.env as EnvImpl
    if (env.night < 0.3) return
    const cam = g.camera.position
    const h = this.aHome.array as Float32Array
    // 每帧看几只：走远了、活够了的，换个地方
    for (let n = 0; n < 6; n++) {
      const i = this.cursor
      this.cursor = (this.cursor + 1) % COUNT
      const dx = h[i * 4] - cam.x
      const dz = h[i * 4 + 2] - cam.z
      if (g.time > this.until[i] || dx * dx + dz * dz > (RANGE + 6) * (RANGE + 6)) this.place(i)
    }
  }
}
