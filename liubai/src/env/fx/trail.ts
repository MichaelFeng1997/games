// 旅人带起来的东西：陡坡滑落时脚下扬起的一团团土气；在草地上冲刺时踢起的草叶；
// 撑伞滑得快时，伞的两边拖出的两道细细的风线。
// （落地的尘团、入水的水花、水上的涟漪和尾迹是主角自己画的，这里不重复。）
// 一个环形缓冲，新的一笔覆盖最老的一笔；只改那一格，不分配内存。

import * as THREE from 'three'
import { mulberry32 } from '../../core/math'
import type { Game } from '../../core/types'
import { makeStrokeMaterial } from '../../render/materials'
import { FX_VERT_COMMON, fxMesh, instanced, quadGeometry, touch } from './lib'

const COUNT = 96
const K_DUST = 0
const K_BLADE = 1
const K_STREAK = 2

export class Trail {
  private g: Game
  private rng = mulberry32(8080)
  private aP: THREE.InstancedBufferAttribute
  private aV: THREE.InstancedBufferAttribute
  private next = 0
  private dustT = 0
  private streakT = 0
  private side = new THREE.Vector3()

  constructor(g: Game) {
    this.g = g
    const { geo, data } = instanced(quadGeometry(), COUNT, { aP: 4, aV: 4 })
    this.aP = data.aP
    this.aV = data.aV
    const p = data.aP.array as Float32Array
    for (let i = 0; i < COUNT; i++) p.set([0, -1e4, 0, -100], i * 4)
    const mat = makeStrokeMaterial({
      name: 'fx-trail',
      vertex: /* glsl */ `
attribute vec4 aP;
attribute vec4 aV;
out vec4 vFx;
out vec4 vFx2;
${FX_VERT_COMMON}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  float age = uTime - aP.w;
  float kind = floor(aV.w);
  float seed = fract(aV.w);
  vec3 c = aP.xyz;
  vec3 R = fxCamRight();
  vec3 Up = fxCamUp();
  vec2 q = position.xy;
  float a = 0.0;
  float life = 1.0;
  if (kind < 0.5) {
    // 土气：顺着滑下的方向慢慢漂、胀开、淡去
    life = 1.1;
    c += aV.xyz * (1.0 - exp(-age * 2.5)) * 0.4 + vec3(0.0, 0.35 * age, 0.0);
    float s = 0.35 + 0.9 * sqrt(max(age, 0.0)) * (0.8 + 0.4 * seed);
    wp = c + (R * q.x * 1.3 + Up * q.y * 0.8) * s;
    a = 0.55 * (1.0 - smoothstep(0.2, life, age));
  } else if (kind < 1.5) {
    // 草叶：往后上方踢起，翻着落下
    life = 0.9;
    c += aV.xyz * age + vec3(0.0, -4.5, 0.0) * age * age;
    float sp = age * (9.0 + 6.0 * seed) + seed * 6.28;
    vec2 r = vec2(cos(sp), sin(sp));
    vec2 qq = vec2(q.x * 0.035, q.y * 0.11);
    qq = vec2(r.x * qq.x - r.y * qq.y, r.y * qq.x + r.x * qq.y);
    wp = c + R * qq.x + Up * qq.y;
    a = 0.9 * (1.0 - smoothstep(0.6, life, age));
  } else {
    // 伞边的风线：在原处拉成一道，顺着来的方向
    life = 0.55;
    vec3 dir = normalize(aV.xyz + 1e-5);
    float L = length(aV.xyz) * 0.075;
    vec3 toCam = normalize(cameraPosition - c);
    vec3 side = normalize(cross(dir, toCam) + 1e-5);
    float dist = distance(c, cameraPosition);
    float w = max(0.012, fxPx(dist) * 0.9);
    wp = c - dir * (q.x * 0.5 + 0.5) * L + side * q.y * w;
    a = 0.5 * (1.0 - smoothstep(0.0, life, age));
  }
  a *= step(0.0, age) * step(age, life);
  vFx = vec4(q, a, kind);
  vFx2 = vec4(seed, age, 0.0, 0.0);
}
`,
      fragment: /* glsl */ `
in vec4 vFx;
in vec4 vFx2;
vec4 stroke() {
  if (vFx.z <= 0.003) return vec4(0.0);
  vec2 q = vFx.xy;
  float kind = vFx.w;
  if (kind < 0.5) {
    // 一团淡淡的干笔：边被噪声吃掉，中间也有飞白
    float n = tfbm(q * 1.6 + vFx2.x * 9.0 + vFx2.y * 0.3);
    float r = length(q);
    float body = 1.0 - smoothstep(0.3 + 0.4 * n, 1.0, r);
    float dry = smoothstep(0.3, 0.6, tfbm2(q * 4.0 + vFx2.x * 5.0));
    vec3 col = mix(INK_WARM, C_OCHRE, 0.35 * pigCov(PIG_OCHRE, vWorldPos));
    return vec4(col, body * dry * vFx.z * 0.6);
  } else if (kind < 1.5) {
    float r = length(q * vec2(1.0, 1.0));
    float body = 1.0 - smoothstep(0.6, 1.0, r);
    vec3 col = mix(INK_WARM, C_MALACHITE, 0.55 * pigCov(PIG_GREEN, vWorldPos));
    return vec4(col, body * vFx.z);
  }
  // 风线：两头尖，枯笔
  float u = q.x * 0.5 + 0.5;
  float taper = sin(u * 3.1416);
  float edge = 1.0 - smoothstep(taper * 0.6, taper, abs(q.y));
  float dry = smoothstep(0.25, 0.55, texture(uBrushTex, vec2(u * 2.0 + vFx2.x * 3.0, q.y * 0.1 + 0.5)).a);
  return vec4(INK_WARM, edge * mix(1.0, dry, 0.5) * vFx.z);
}
`,
    })
    g.scene.add(fxMesh(geo, mat, 'fx-trail', 6))

    g.events.on('player:step', (e) => {
      const s = g.player?.state
      if (!s || !e.sprint) return
      if (e.surface === 'sand' || e.surface === 'earth') {
        // 沙地、土路上：蹬起一小团土气
        if (this.rng() < 0.5) this.emit(e.pos.x, e.pos.y + 0.05, e.pos.z, -s.velocity.x * 0.3, 0, -s.velocity.z * 0.3, K_DUST)
        return
      }
      if (e.surface !== 'grass') return
      // 往后上方踢起一两片草叶
      const n = this.rng() < 0.6 ? 1 : 2
      for (let k = 0; k < n; k++) {
        const back = 1.2 + this.rng() * 1.2
        const vx = -s.velocity.x * 0.12 * back + (this.rng() - 0.5) * 1.2
        const vz = -s.velocity.z * 0.12 * back + (this.rng() - 0.5) * 1.2
        this.emit(e.pos.x, e.pos.y + 0.1, e.pos.z, vx, 2.2 + this.rng() * 1.6, vz, K_BLADE)
      }
    })
  }

  private emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, kind: number): void {
    const i = this.next
    this.next = (this.next + 1) % COUNT
    const p = this.aP.array as Float32Array
    const v = this.aV.array as Float32Array
    p[i * 4] = x
    p[i * 4 + 1] = y
    p[i * 4 + 2] = z
    p[i * 4 + 3] = this.g.time
    v[i * 4] = vx
    v[i * 4 + 1] = vy
    v[i * 4 + 2] = vz
    v[i * 4 + 3] = kind + this.rng() * 0.98
    touch(this.aP, i)
    touch(this.aV, i)
  }

  update(dt: number): void {
    const s = this.g.player?.state
    if (!s) return
    const p = s.position
    const vel = s.velocity
    // 滑落：每隔一会儿在脚下扬起一团
    if (s.move === 'slide' && s.speed > 2) {
      this.dustT -= dt
      if (this.dustT <= 0) {
        this.dustT = 0.09 + 0.05 * this.rng()
        this.emit(p.x + (this.rng() - 0.5) * 0.5, p.y + 0.15, p.z + (this.rng() - 0.5) * 0.5, vel.x * 0.5, 0, vel.z * 0.5, K_DUST)
      }
    }
    // 撑伞滑得快：伞的两边各拖出一道风线
    const v = vel.length()
    if (s.move === 'glide' && s.glide > 0.8 && v > 11.5) {
      this.streakT -= dt
      if (this.streakT <= 0) {
        this.streakT = 0.045
        const h = Math.hypot(vel.x, vel.z) || 1
        this.side.set(-vel.z / h, 0, vel.x / h)
        for (let k = -1; k <= 1; k += 2) {
          const r = 0.95 + 0.1 * this.rng()
          this.emit(p.x + this.side.x * r * k, p.y + 2.05, p.z + this.side.z * r * k, vel.x, vel.y, vel.z, K_STREAK)
        }
      }
    }
  }
}
