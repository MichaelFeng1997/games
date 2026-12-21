// 山石的脉络线：把 terrainMaps 找出来的沟线、脊线画成一笔一笔的墨线。
//
// 山水画里，一座山不是一个轮廓，而是许多块山石叠出来的，每块石头都有自己的勾线。
// 高度图本身是光滑的，光靠外轮廓看不出这些；所以这里沿着真实的沟和脊落笔。
// 线是贴在地形上的窄带，宽度按“画面上的粗细”算（远近一样粗，这是画的逻辑），
// 有提按、有飞白、起笔收笔出锋；找到泥金以后，山头的脊线旁边再勾一道金。
// 它们用笔触材质画在成画之后，自己对着景物深度判断遮挡。

import * as THREE from 'three'
import { makeStrokeMaterial } from './materials'

export interface InkLine {
  /** 折线的顶点（世界坐标 xyz 连续排列） */
  points: Float32Array
  /** 主次 0..1：1 是最主要的几条，远看只画它们 */
  rank: number
  /** 脊线（true）还是沟线（false） */
  ridge: boolean
}

let material: THREE.ShaderMaterial | null = null

function inkMaterial(): THREE.ShaderMaterial {
  if (material) return material
  material = makeStrokeMaterial({
    name: 'terrain-ink',
    night: false,
    vertex: /* glsl */ `
in vec4 aInk;
out vec4 vInk;
out float vHalf;
void vertWorld(inout vec3 wp, inout vec3 wn) {
  vec3 tang = normalize(normal);
  vec3 view = wp - uCamPos;
  float dist = length(view);
  view /= max(dist, 1e-3);
  vec3 side = cross(tang, view);
  side /= max(length(side), 1e-3);
  // 一个“参考像素”（900 线高的画面上的一个像素）在这个距离上有多宽
  float unit = dist * uLodScale * 0.001084;
  // 画面上的半宽：近处 2 个像素出头，远处收细
  float halfPx = mix(3.0, 2.3, smoothstep(15.0, 80.0, dist));
  halfPx = mix(halfPx, 1.2, smoothstep(120.0, 900.0, dist)) * (aInk.w > 0.5 ? 0.8 : 1.0);
  vHalf = halfPx;
  wp += side * uv.x * halfPx * unit * 2.2;
  // 往镜头方向提一点，免得被自己贴着的山坡挡住
  wp -= view * (0.35 + dist * 0.012);
  vInk = aInk;
}
`,
    fragment: /* glsl */ `
in vec4 vInk;
in float vHalf;
vec4 stroke() {
  // 窄带比墨线宽 2.2 倍：中间是墨线，一侧留给金线
  float side = vUv.x * 2.2;
  float s = vUv.y;
  float t = vInk.x;
  float seed = vInk.y;
  float ridge = vInk.w;

  float rank = vInk.z;
  float dist = distance(vWorldPos, uCamPos) * uLodScale;

  // 主次：远看只留主要的几笔，走近了细的才一条条出来——画面上的疏密因此大致不变
  float need = smoothstep(30.0, 460.0, dist) * 0.80;
  float show = smoothstep(need - 0.08, need + 0.04, rank);
  if (show <= 0.0) discard;
  // 主要的线粗而实，次要的细而淡
  float major = smoothstep(need, need + 0.35, rank);

  // 提按：沿线的粗细起伏，钉在世界上
  float p1 = texture(uNoiseTex, vec2(s * 0.009 + seed * 7.3, seed * 3.1)).r;
  float p2 = texture(uNoiseTex, vec2(s * 0.05 + seed * 1.7, seed * 5.9)).g;
  // 近看时再加一层快的提按（几米一起伏），不然贴着石壁看是一根粗细不变的铁线
  float p3 = texture(uNoiseTex, vec2(s * 0.011 + seed * 4.1, seed * 2.3)).b;
  float nearL = 1.0 - smoothstep(20.0, 90.0, dist);
  float press = clamp(0.5 + (p1 - 0.5) * 1.7 + (p2 - 0.5) * 0.7 + (p3 - 0.5) * 1.1 * nearL, 0.0, 1.0);
  // 落笔一顿，往下越走越轻，最后出锋
  float ends = smoothstep(0.0, 0.05, t) * (1.0 - smoothstep(0.30, 1.0, t) * 0.92);
  float w = mix(0.22, 1.0, press) * (0.15 + 0.85 * ends) * mix(0.45, 1.0, major);
  float aa = fwidth(side) * 0.9 + 0.02;
  float a = 1.0 - smoothstep(w - aa, w + aa, abs(side));

  // 飞白：按得轻的地方笔是干的，被绢纹吃掉一些；偶尔整个断开
  float grain = texture(uBrushTex, vec2(side * 0.04 + seed * 9.0, s * 0.07)).a;
  float dry = smoothstep(0.55, 0.2, press) + smoothstep(0.5, 1.0, t) * 0.5;
  a *= mix(1.0, smoothstep(0.32, 0.6, grain), clamp(dry, 0.0, 1.0) * 0.85);
  a *= smoothstep(0.12, 0.24, p1 + ends * 0.12);
  // 浓淡：按得重墨也浓；次要的线、脊线淡
  a *= mix(0.50, 0.92, press) * mix(0.9, 0.66, ridge) * mix(0.55, 1.0, major) * show;

  // 山脚：线收住，没入烟霭（陡崖脚下汇水处会冒出一排平行的短沟线，像一圈毛刺）
  float footN = texture(uNoiseTex, vWorldPos.xz * 0.013 + seed).r - 0.5;
  a *= smoothstep(4.0, 30.0, vWorldPos.y - uLakeLevel + footN * 14.0);
  // 贴得很近时（攀爬、站在崖边）这些长线是一根根铁丝似的细线，横穿过石面的分面；让给石面自己的勾线（rockFacets）
  a *= smoothstep(10.0, 32.0, dist);
  // 世界边缘之外的远山不画沟脊线：山体已经化进空气，只剩外轮廓，这些长线会浮在绢上
  a *= 1.0 - smoothstep(20.0, 160.0, length(vWorldPos.xz) - uPlayRadius);

  vec3 col = mix(INK, lbNightLine(), uNight);

  // 泥金：山高处的脊线旁再勾一道细细的金线（只在金色晕到的地方）
  float gold = ridge * pigCov(PIG_GOLD, vWorldPos) * lbPainted(vWorldPos) * smoothstep(55.0, 110.0, vWorldPos.y - uLakeLevel);
  if (gold > 0.01) {
    float gw = 0.34 * (0.5 + 0.5 * ends);
    float ga = 1.0 - smoothstep(gw - aa, gw + aa, abs(side - 1.45));
    ga *= gold * (0.55 + 0.45 * p2) * ends;
    col = mix(col, mix(C_GOLD, C_GOLD_BRIGHT, uNight), ga / max(a + ga, 1e-3));
    a = max(a, ga);
  }
  return vec4(col, a);
}
`,
  })
  return material
}

/** 把折线们拼成一个网格（一次绘制调用）。没有线时返回 null。 */
export function buildTerrainInk(lines: InkLine[]): THREE.Mesh | null {
  let verts = 0
  let quads = 0
  for (const l of lines) {
    const m = l.points.length / 3
    if (m < 2) continue
    verts += m * 2
    quads += m - 1
  }
  if (verts === 0) return null
  const pos = new Float32Array(verts * 3)
  const tan = new Float32Array(verts * 3)
  const uv = new Float32Array(verts * 2)
  const ink = new Float32Array(verts * 4)
  const idx = new Uint32Array(quads * 6)
  let v = 0
  let q = 0
  let lineNo = 0
  for (const l of lines) {
    const p = l.points
    const m = p.length / 3
    if (m < 2) continue
    lineNo++
    // 伪随机种子：每条线的提按、飞白各不相同
    const seed = (Math.sin(lineNo * 12.9898) * 43758.5453) % 1
    let total = 0
    const arc = new Float32Array(m)
    for (let k = 1; k < m; k++) {
      total += Math.hypot(p[k * 3] - p[k * 3 - 3], p[k * 3 + 1] - p[k * 3 - 2], p[k * 3 + 2] - p[k * 3 - 1])
      arc[k] = total
    }
    for (let k = 0; k < m; k++) {
      const a = Math.max(0, k - 1)
      const b = Math.min(m - 1, k + 1)
      let tx = p[b * 3] - p[a * 3]
      let ty = p[b * 3 + 1] - p[a * 3 + 1]
      let tz = p[b * 3 + 2] - p[a * 3 + 2]
      const tl = Math.hypot(tx, ty, tz) || 1
      tx /= tl
      ty /= tl
      tz /= tl
      for (let sgn = -1; sgn <= 1; sgn += 2) {
        pos[v * 3] = p[k * 3]
        pos[v * 3 + 1] = p[k * 3 + 1]
        pos[v * 3 + 2] = p[k * 3 + 2]
        tan[v * 3] = tx
        tan[v * 3 + 1] = ty
        tan[v * 3 + 2] = tz
        uv[v * 2] = sgn
        uv[v * 2 + 1] = arc[k]
        // t = 0 是落笔处：沟线从上往下画，脊线从山头往下画（追踪时是反着走的，这里翻过来）
        const t = total > 0 ? arc[k] / total : 0
        ink[v * 4] = l.ridge ? 1 - t : t
        ink[v * 4 + 1] = Math.abs(seed)
        ink[v * 4 + 2] = l.rank
        ink[v * 4 + 3] = l.ridge ? 1 : 0
        v++
      }
      if (k < m - 1) {
        const i0 = v - 2
        idx[q++] = i0
        idx[q++] = i0 + 1
        idx[q++] = i0 + 2
        idx[q++] = i0 + 1
        idx[q++] = i0 + 3
        idx[q++] = i0 + 2
      }
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(tan, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  geo.setAttribute('aInk', new THREE.BufferAttribute(ink, 4))
  geo.setIndex(new THREE.BufferAttribute(idx, 1))
  const mesh = new THREE.Mesh(geo, inkMaterial())
  mesh.name = 'terrain-ink'
  mesh.frustumCulled = false
  mesh.matrixAutoUpdate = false
  return mesh
}
