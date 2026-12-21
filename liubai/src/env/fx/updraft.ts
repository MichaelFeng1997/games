// 上升气流：一柱慢慢往上卷的云纹笔触。中心密、外围疏，从底下淡入、到顶上散掉，
// 每一笔是一个往里卷的钩（画里的“风纹”），面朝镜头，绕着柱子的轴螺旋上升。
// 二百米外也认得出来：笔画有最小的屏幕宽度。

import { makeStrokeMaterial } from '../../render/materials'
import { mulberry32 } from '../../core/math'
import type { Game } from '../../core/types'
import { FX_VERT_COMMON, fxMesh, instanced, ribbonGeometry } from './lib'

export function createUpdrafts(g: Game): void {
  const ups = g.world.layout.updrafts
  if (!ups.length) return
  const rng = mulberry32(4441)
  const per = ups.map((u) => Math.round(Math.min(60, Math.max(14, u.height / 2.2))))
  const total = per.reduce((a, b) => a + b, 0)
  const { geo, data } = instanced(ribbonGeometry(20), total, { aCol: 4, aCol2: 4, aStk: 4 })
  const col = data.aCol.array as Float32Array
  const col2 = data.aCol2.array as Float32Array
  const stk = data.aStk.array as Float32Array
  let k = 0
  // 底下是水、旁边有瀑布落下来的：那是水沫托起来的气流，画成白的
  const falls = g.world.layout.landmarks.filter((l) => l.kind === 'waterfall' && l.end)
  ups.forEach((u, ui) => {
    const spray = falls.some((f) => Math.hypot(f.end!.x - u.pos.x, f.end!.z - u.pos.z) < u.radius + 2) ? 1 : 0
    for (let i = 0; i < per[ui]; i++, k++) {
      col.set([u.pos.x, u.pos.y, u.pos.z, u.radius], k * 4)
      col2.set([u.height, u.strength, spray, 0], k * 4)
      // 均匀地排开相位，免得一团一团地上来
      stk.set([(i + 0.5 * rng()) / per[ui], rng() * Math.PI * 2, Math.pow(rng(), 1.7), rng()], k * 4)
    }
  })

  const mat = makeStrokeMaterial({
    name: 'fx-updraft',
    vertex: /* glsl */ `
attribute vec4 aCol;
attribute vec4 aCol2;
attribute vec4 aStk;
out vec4 vFx;
${FX_VERT_COMMON}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  float H = aCol2.x;
  float rnd = aStk.w;
  // 看上去比真实的气流慢得多（画里的风是缓的）
  float rise = 1.6 + 0.12 * aCol2.y;
  float f = fract(aStk.x + uTime * rise / H);
  float rf = aStk.z;
  float spin = rnd > 0.5 ? 1.0 : -1.0;
  float th = aStk.y + spin * f * 6.2831853 * (0.9 + 0.8 * rnd);
  float r = aCol.w * (0.08 + 0.8 * rf) * (0.85 + 0.35 * f);
  vec3 c = vec3(aCol.x + cos(th) * r, aCol.y + 1.0 + f * H, aCol.z + sin(th) * r);

  // 一笔：先往上斜斜地升（略带 S 弯），到头往里卷一个钩。在面朝镜头的平面里画
  float u = position.x;
  // 远了笔画放大一些（画面上的笔触大小大致不变），二百米外也看得出是一柱
  float camD = distance(vec3(aCol.x, aCol.y + 0.5 * H, aCol.z), cameraPosition);
  float size = aCol.w * mix(0.22, 0.4, fract(rnd * 7.3)) * mix(1.2, 0.8, rf) * (0.85 + 0.3 * f) * (1.0 + smoothstep(60.0, 260.0, camD) * 0.8);
  float split = 0.5;
  vec2 q;
  vec2 tq;
  float sweep = 3.4 + 1.6 * fract(rnd * 3.1);
  float cr = size * 0.42;
  if (u < split) {
    float s = u / split;
    // 升起的一段：竖着往上，微微摆
    q = vec2(sin(s * 3.1416) * size * 0.18, s * size * 1.1);
    tq = vec2(cos(s * 3.1416) * size * 0.18 * 3.1416, size * 1.1) / split;
  } else {
    float s = (u - split) / (1.0 - split);
    // 卷：从竖直向上开始，往里打一个收紧的旋
    float ang = s * sweep;
    float rad = cr * (1.0 - 0.6 * s);
    // 圆心在起点的左边
    vec2 o = vec2(-cr, size * 1.1);
    q = o + vec2(cos(ang), sin(ang)) * rad;
    tq = (vec2(-sin(ang), cos(ang)) * rad * sweep + vec2(cos(ang), sin(ang)) * (-0.6 * cr)) / (1.0 - split);
  }
  q.x *= spin;
  tq.x *= spin;
  vec2 nq = normalize(vec2(-tq.y, tq.x));
  vec3 R = fxCamRight();
  vec3 Up = vec3(0.0, 1.0, 0.0);
  float dist = distance(c, cameraPosition);
  // 起笔重、收笔细；远处不细过一个多参考像素
  float w = max(size * 0.06 * (1.0 - 0.7 * u) * (0.5 + 0.5 * smoothstep(0.0, 0.15, u)), fxPx(dist) * (1.9 - 0.9 * u));
  wp = c + R * (q.x + nq.x * w * position.y) + Up * (q.y + nq.y * w * position.y);
  // 底下淡入、顶上散开；中心的笔重一些
  float life = smoothstep(0.0, 0.12, f) * (1.0 - smoothstep(0.62, 0.98, f));
  float a = life * mix(0.8, 0.45, rf) * (1.0 + 0.25 * smoothstep(80.0, 220.0, camD));
  vFx = vec4(u, position.y, a, rnd + floor(aCol2.z) * 2.0);
}
`,
    fragment: /* glsl */ `
in vec4 vFx;
vec4 stroke() {
  float u = vFx.x;
  // 水沫托起的那一柱（瀑布潭上）是白的云气，边上一线淡墨；其余是墨
  float white = step(1.5, vFx.w);
  float edge = 1.0 - smoothstep(0.45, 1.0, abs(vFx.y));
  // 飞白：笔末发枯
  float dry = texture(uBrushTex, vec2(u * 3.0 + vFx.w * 7.0, vFx.y * 0.15 + vFx.w)).a;
  float body = smoothstep(0.0, 0.05, u) * (1.0 - smoothstep(0.85, 1.0, u));
  float a = edge * body * vFx.z * mix(1.0, smoothstep(0.25, 0.6, dry), smoothstep(0.4, 1.0, u));
  vec3 c = mix(INK_WARM, mix(C_WHITE, INK_WARM, smoothstep(0.55, 0.95, abs(vFx.y)) * 0.6), white);
  return vec4(c, a * mix(0.8, 0.9, white));
}
`,
  })
  g.scene.add(fxMesh(geo, mat, 'fx-updraft'))
}
