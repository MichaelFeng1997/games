// 地形的画法：勾、皴、擦、染、点。
//
// 青绿山水的规矩：
//   · 墨稿在先：淡墨分出阴阳向背（三层），陡处见皴——坡是披麻皴（长而柔的线），崖是斧劈皴（侧锋劈出来的面）；
//     皴笔挨着沟线落在背光的一侧，受光的凸面留白；脊上、形与形交接处点苔。
//   · 颜色在后：每个山头各有各的“头”，石青或石绿染在头上（相邻的山头一青一绿），顺着凸起的石棱往下走，
//     褪成赭石，山脚化进绢色；平顶、缓坡是淡淡的三青三绿，大片留白。
// 用到的都是一般性的量（高度、坡度、法线、距离，以及由高度图推出来的“山形图”），不认具体哪座山。
// 勾线不在这里：外轮廓由合成阶段勾，山石内部的脉络线见 render/terrainInk.ts。

import * as THREE from 'three'
import { makePaintMaterial } from '../render/materials'
import { U } from '../render/uniforms'
import { NEAR_RADIUS, surfaceHint } from './heightfield'

/** 地面图的分辨率（覆盖整个世界，约 2 米一格；路宽五六米，够了，边上再用噪声打毛） */
const SURF_RES = 512

/**
 * 地面图：世界系统的 surfaceHint() 说这里是土（山路、红土台）还是沙（河滩），烘成一张贴图。
 *   R 土  G 沙（0..1，模糊过一格，边是软的）
 * 高度取自 U.uHeightTex（世界系统在建材质之前写好）；没有高度图时返回 null，着色器里当作全是 0。
 */
export function bakeSurfaceMap(): THREE.DataTexture | null {
  const tex = U.uHeightTex.value
  const img = tex?.image as { data?: ArrayLike<number>; width?: number } | undefined
  if (!img || !img.data || !img.width) return null
  const hs = img.data
  const hn = img.width
  const size = U.uWorldSize.value
  const half = size / 2
  const hcell = size / (hn - 1)
  const n = SURF_RES
  const cell = size / n
  const raw = new Float32Array(n * n * 2)
  for (let iz = 0; iz < n; iz++) {
    const z = -half + (iz + 0.5) * cell
    const hz = Math.min(hn - 1, Math.max(0, Math.round((z + half) / hcell)))
    for (let ix = 0; ix < n; ix++) {
      const x = -half + (ix + 0.5) * cell
      const hx = Math.min(hn - 1, Math.max(0, Math.round((x + half) / hcell)))
      const k = surfaceHint(x, z, hs[hz * hn + hx])
      if (k === 'earth') raw[(iz * n + ix) * 2] = 1
      else if (k === 'sand') raw[(iz * n + ix) * 2 + 1] = 1
    }
  }
  // 3×3 抹一遍：边是软的，双线性取出来不是一格格的台阶
  const out = new Uint8Array(n * n * 4)
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      let e = 0
      let sd = 0
      for (let dz = -1; dz <= 1; dz++) {
        const zz = Math.min(n - 1, Math.max(0, iz + dz))
        for (let dx = -1; dx <= 1; dx++) {
          const j = (zz * n + Math.min(n - 1, Math.max(0, ix + dx))) * 2
          const w = (dx === 0 ? 2 : 1) * (dz === 0 ? 2 : 1)
          e += raw[j] * w
          sd += raw[j + 1] * w
        }
      }
      const o = (iz * n + ix) * 4
      out[o] = Math.round((e / 16) * 255)
      out[o + 1] = Math.round((sd / 16) * 255)
      out[o + 3] = 255
    }
  }
  const t = new THREE.DataTexture(out, n, n, THREE.RGBAFormat, THREE.UnsignedByteType)
  t.minFilter = THREE.LinearFilter
  t.magFilter = THREE.LinearFilter
  t.wrapS = THREE.ClampToEdgeWrapping
  t.wrapT = THREE.ClampToEdgeWrapping
  t.needsUpdate = true
  return t
}

export function createTerrainMaterial() {
  const surf = bakeSurfaceMap()
  return makePaintMaterial({
    name: 'terrain',
    id: 2,
    uniforms: { uRockOn: { value: 1 }, uSurfaceMap: { value: surf }, uSurfaceOn: { value: surf ? 1 : 0 } },
    fragment: /* glsl */ `
uniform sampler2D uTerrainMapA;
uniform sampler2D uTerrainMapB;
uniform float uTerrainMapOn;
// 地面图（见上面的 bakeSurfaceMap）：R 土（山路、红土台）G 沙（河滩）
uniform sampler2D uSurfaceMap;
uniform float uSurfaceOn;
// 近看山石分面的总开关（1 开 0 关）：量帧时做对照用（tools/scenarios/look-perf.mjs --ab）
uniform float uRockOn;

// 画师心里的光：从左上方来。墨稿的阴阳向背按它定，不跟着太阳走——墨是干了的，皴笔不会随日头挪地方。
const vec3 L_PAINT = vec3(-0.545, 0.640, 0.542);

void paint(inout vec3 col, inout float line, vec3 N) {
  vec3 wp = vWorldPos;
  float dist = distance(wp, uCamPos);
  float h = wp.y - uLakeLevel;
  float slope = 1.0 - N.y;

  // ── 山形图：这一点属于哪个山头、离山头多近、大形朝哪边、离沟和脊多远 ──
  vec2 muv = wp.xz / uWorldSize + 0.5;
  float inMap = uTerrainMapOn * step(max(abs(muv.x - 0.5), abs(muv.y - 0.5)), 0.497);
  vec4 ma = texture(uTerrainMapA, muv);
  vec4 mb = texture(uTerrainMapB, muv);
  float big = tfbm(wp.xz * 0.012);
  float crown = mix(smoothstep(70.0, 170.0, h + big * 50.0), ma.r, inMap);
  float which = mix(smoothstep(0.44, 0.56, tfbm(wp.xz * 0.004 + 3.0)), ma.g, inMap);
  float ridgeD = mix(1.0, ma.b, inMap);
  float convex = mix(0.5, ma.a, inMap);
  float valley = mix(0.5, mb.b, inMap);
  float gullyD = mix(1.0, mb.a, inMap);
  vec2 bxz = mb.rg * 2.0 - 1.0;
  vec3 Nbig = mix(N, normalize(vec3(bxz.x, sqrt(max(1.0 - dot(bxz, bxz), 0.03)), bxz.y)), inMap);
  // 皴笔的方向：近处跟着眼前的坡，远处跟着大形（不然远山上的笔触会乱成一片）
  vec3 Ns = normalize(mix(N, Nbig, smoothstep(25.0, 130.0, dist)));

  float steep = smoothstep(0.10, 0.36, slope);     // 坡
  float cliff = smoothstep(0.42, 0.72, slope);     // 崖
  float flat_ = 1.0 - smoothstep(0.02, 0.09, slope);
  float far = smoothstep(500.0, 1400.0, dist);

  float wob = surfNoise(wp, 20.0) - 0.5;           // 水色边缘的不匀（大）
  float fine = surfNoise(wp + 3.0, 3.5) - 0.5;     // 水色边缘的不匀（小）
  float patchy = surfNoise(wp + 37.0, 34.0);       // 笔墨的聚散
  float nearGully = 1.0 - gullyD;
  float nearRidge = 1.0 - ridgeD;

  // ── 染：淡墨分阴阳，三层，一层层罩上去（每层有自己的边）。背光的石面、沟边深，凸起受光的石面留白 ──
  float litL = dot(N, L_PAINT) * 0.5 + 0.5;
  float litB = dot(Nbig, L_PAINT) * 0.5 + 0.5;
  // 眼前这块石面相对于整座山是朝光还是背光：一道道石棱因此一面亮一面暗
  float turn = litL - litB;
  float form = 0.74 + turn * 1.7 + (convex - 0.5) * 1.0 + (litB - 0.62) * 0.40 - (valley - 0.5) * 0.22
             - nearGully * nearGully * 0.20 * steep + wob * 0.14 + fine * 0.07;
  vec2 w1 = washEdge(form, 0.32, 0.42);
  vec2 w2 = washEdge(form, 0.58, 0.69);
  float tone = 0.5 * w1.x + 0.5 * w2.x;
  float rim = max(w1.y, w2.y);
  // ── 近看的山石：分成几块大的面，每块一个朝向，面与面之间勾棱，斧劈挂在棱下，石台外沿点苔 ──
  float rockW = smoothstep(0.30, 0.55, slope) * (1.0 - smoothstep(40.0, 95.0, dist)) * uRockOn;
  LbRock rk;
  rk.lit = 0.5; rk.line = 0.0; rk.cun = 0.0; rk.moss = 0.0; rk.dark = 0.0; rk.under = 0.0; rk.top = 0.0; rk.crown = 0.0; rk.pima = 0.0;
  rk.edge = 9.0; rk.Np = N; rk.upY = N.y; rk.cell = wp; rk.cellB = wp; rk.blend = 0.0;
  vec4 maC = ma;
  if (rockW > 0.01) {
    // 近崖的章法：岩层朝一个方向斜着叠，层略厚；横的石台勾一大半，竖缝勾一半（一块块斜着的大石面，不是一级级台阶）；
    // 棱下的侧锋减半、长短不一，棱下另垂几束披麻；青绿只上在几道石台和朝上的面上——
    // 越近越少（贴着崖壁时几乎只剩墨和赭），远一些多几道（石台在画面上小了，青绿的头才成章法）
    lbRockDip = vec2(0.19, 0.10);
    lbRockLayerK = 1.4;
    lbRockDraw = vec2(0.50, 0.30);
    lbRockDrip = 0.5;
    lbRockLedge = mix(0.72, 0.30, smoothstep(15.0, 50.0, dist));
    lbRockPima = 0.9;
    rk = rockCells(wp, N, 8.0);
    // 每块面的“底”法线用大形法线（二十来米上抹平过的，一块面里几乎不变）：一块面就是一整片平的水色，
    // 明暗的边落在石棱上。（取代表点处的大形不行：代表点是空间里的点，常常落在崖顶或崖脚的平地上）
    // 山形图按块取（青绿按块上），邻块也取一份，没勾线的交界处两边化开
    maC = mix(texture(uTerrainMapA, rk.cell.xz / uWorldSize + 0.5), texture(uTerrainMapA, rk.cellB.xz / uWorldSize + 0.5), rk.blend);
    // 大形法线比崖壁缓；按眼前的坡陡一陡，块的明暗才像崖壁上的
    vec3 NA0 = normalize(vec3(Nbig.x, Nbig.y * mix(1.0, 0.55, steep), Nbig.z));
    vec3 NB0 = NA0;
    rockShade(rk, NA0, NB0, wp, dist, 8.0, L_PAINT, 1.0);
    float fl = rk.lit + (convex - 0.5) * 0.4 + wob * 0.10;
    float ft = 0.5 * washEdge(fl, 0.40, 0.48).x + 0.5 * washEdge(fl, 0.58, 0.66).x;
    tone = mix(tone, ft, rockW);
    rim = mix(rim, max(washEdge(fl, 0.40, 0.48).y, washEdge(fl, 0.58, 0.66).y), rockW);
  }
  // 贴着石壁（攀爬时，十来米内）：石面以墨和赭为主，青绿收掉，只剩疏疏的苔点
  float closeR = (1.0 - smoothstep(8.0, 20.0, dist)) * rockW;
  // 石面上颜料、皴笔的聚散（四米来大的一片片）
  float oPatch = surfNoise(wp + 47.0, 4.0);
  // 峭壁（近中景）：石青石绿退到石台和朝上的面上，壁面是赭和墨——峡谷不再是一个蓝色的池子
  // （按大形的坡算：二十来米上抹平过，壁脚的过渡是一大片渐变，不会在坡折处留下一道色带）
  float wallK = smoothstep(0.40, 0.72, 1.0 - Nbig.y * mix(1.0, 0.55, steep)) * (1.0 - smoothstep(130.0, 280.0, dist)) * (1.0 - rk.crown * rockW);
  // ── 坎：缓坡上一级级的台地、路边的坎、平台的外沿——上沿一道淡墨线，坎面上半截一带淡墨（坎面朝哪边都一样，不跟着光走）──
  float kan = 0.0;
  float kanLine = 0.0;
  float nearG = (1.0 - smoothstep(40.0, 75.0, dist)) * (1.0 - rockW);
  if (nearG > 0.01 && slope > 0.012 && slope < 0.45) {
    // 坡度在屏幕上的变化：坎线 = 坡度刚要变陡的那道等值线，而且是“上平下陡”的那一侧（往下走坡度变大）
    vec2 gS = vec2(dFdx(slope), dFdy(slope));
    vec2 gH = vec2(dFdx(wp.y), dFdy(wp.y));
    float mpp = sqrt(length(dFdx(wp)) * length(dFdy(wp))) + 1e-5;
    // 每米坡度变了多少：台地的坎是一道干脆的折，自然的坡是慢慢变的
    float sharp = length(gS) / mpp;
    float lipSide = smoothstep(0.0, -0.2, dot(normalize(gS + 1e-7), normalize(gH + 1e-7)));
    float s0 = 0.045 + fine * 0.02;
    float dpx = abs(slope - s0) / max(length(gS), 1e-6);
    float press = tnoise(wp.xz * 0.9 + 3.3);
    float hwpx = max((0.03 + 0.06 * press * press) / mpp, 0.6);
    float lineK = 1.0 - smoothstep(hwpx - 0.6, hwpx + 0.6, dpx);
    lineK *= smoothstep(0.30, 0.50, tnoise(wp.xz * 2.3 + 7.0) + press * 0.3);
    kanLine = lineK * lipSide * smoothstep(0.035, 0.09, sharp) * nearG;
    // 坎面：坡在 0.1～0.4 之间，往上两到五米是平的（台面）
    vec2 dn = normalize(N.xz + vec2(1e-6, 0.0));
    float cellH = uWorldSize / (float(textureSize(uHeightTex, 0).x) - 1.0);
    vec2 hb = wp.xz / cellH + 0.5 * (uWorldSize / cellH) + 0.5;
    float hInv = 1.0 / float(textureSize(uHeightTex, 0).x);
    float hu1 = texture(uHeightTex, (hb - dn * (2.0 / cellH)) * hInv).r;
    float hu2 = texture(uHeightTex, (hb - dn * (5.0 / cellH)) * hInv).r;
    float tUp = abs(hu2 - hu1) / 3.0;
    kan = smoothstep(0.08, 0.15, slope) * (1.0 - smoothstep(0.38, 0.48, slope)) * (1.0 - smoothstep(0.10, 0.22, tUp)) * nearG;
    kan *= washEdge(kan + wob * 0.4, 0.35, 0.55).x;
  }
  // ── 山路（地面图里的“土”）：一条淡赭的带子，比四周干净（是走出来的）；下坡一侧的路沿断断续续一道淡墨，路边偶有碎石 ──
  float path = 0.0;
  float pathRim = 0.0;
  float pathLine = 0.0;
  if (uSurfaceOn > 0.5) {
    float earth = texture(uSurfaceMap, muv).r;
    if (earth > 0.004) {
      float ef = earth + wob * 0.35 + fine * 0.25;
      vec2 pw = washEdge(ef, 0.42, 0.58);
      path = pw.x * (1.0 - rockW);
      pathRim = pw.y * (1.0 - rockW);
      vec2 gE = vec2(dFdx(ef), dFdy(ef));
      vec2 gH = vec2(dFdx(wp.y), dFdy(wp.y));
      float mpp = sqrt(length(dFdx(wp)) * length(dFdy(wp))) + 1e-5;
      // 往下坡走出了路：土往上坡方向增加
      float downSide = smoothstep(0.0, 0.35, dot(normalize(gE + 1e-7), normalize(gH + 1e-7))) * smoothstep(0.02, 0.07, slope);
      float dpx = abs(ef - 0.5) / max(length(gE), 1e-6);
      float press = tnoise(wp.xz * 0.7 + 11.0);
      float hwpx = max((0.025 + 0.05 * press) / mpp, 0.55);
      pathLine = (1.0 - smoothstep(hwpx - 0.6, hwpx + 0.6, dpx)) * smoothstep(0.32, 0.55, tnoise(wp.xz * 1.6 + 2.0) + press * 0.25);
      pathLine *= mix(0.35, 1.0, downSide) * (1.0 - smoothstep(30.0, 70.0, dist)) * (1.0 - rockW);
    }
  }
  // ── 沙脚：水边的平沙上两三道断续的淡墨横线（顺着等高走，像退潮留下的痕），只在近处 ──
  float sandLine = 0.0;
  {
    float nearS = (1.0 - smoothstep(35.0, 70.0, dist)) * (1.0 - smoothstep(0.06, 0.14, slope));
    if (nearS > 0.01 && h > 0.05 && h < 2.6) {
      float hl = h + wob * 0.5 + fine * 0.12;
      float k = floor(hl / 0.75 + 0.5);
      float off = abs(hl - k * 0.75);
      float gh = length(vec2(dFdx(hl), dFdy(hl))) + 1e-6;
      float mpp = sqrt(length(dFdx(wp)) * length(dFdy(wp))) + 1e-5;
      float press = tnoise(wp.xz * 0.5 + k * 7.0);
      float hwpx = max((0.02 + 0.04 * press) / mpp, 0.5);
      sandLine = (1.0 - smoothstep(hwpx - 0.6, hwpx + 0.6, off / gh));
      // 一段一段的，大半是空的
      sandLine *= smoothstep(0.55, 0.72, tnoise(wp.xz * vec2(0.35, 0.35) + k * 3.1) + press * 0.2) * nearS * step(0.5, k) * step(k, 3.5);
    }
  }
  float shade = (1.0 - tone) * steep;
  // 颜色里的阴阳：背光的一面颜料深，受光的一面浅（缓坡上也要有，不然山头是一整块平涂）
  float modl = (1.0 - tone) * (1.0 - flat_);
  // 缓坡上的墨只是淡淡一层（不然低洼处积成一团灰，像污渍；夜里更成了一块黑洞）
  float v = mix(mix(0.75, 0.98, tone) - rim * 0.035, 0.99, max(flat_ * 0.9, (1.0 - steep) * 0.55));
  // 近看的石面：块与块的明暗拉得开，折角处积墨
  v = mix(v, mix(0.80, 0.985, tone) - rim * 0.03 - rk.dark * 0.20 - rk.under * 0.11, rockW);
  // 山脚虚：越往下墨越淡，像是没入烟霭
  v -= kan * 0.12;
  // 路面干净：坡上的淡墨让开，路沿积一点
  v = mix(v, 0.985, path * 0.85) - pathRim * 0.03;
  float foot = smoothstep(2.0, 26.0, h + wob * 10.0);
  v = mix(0.985, v, mix(0.35, 1.0, foot));
  // 水边一带洇湿
  float wetBand = smoothstep(1.6, 0.0, h) * smoothstep(-1.5, 0.2, h);
  v -= wetBand * 0.10;
  col = inkWash(v);

  // ── 皴笔先取出来（颜色里的笔痕也要用它的飞白）。皴挨着沟线、落在背光的一侧最密，受光的凸面上疏疏几笔 ──
  // 山脚：皴笔收住，没入烟霭（不然沟口汇聚的地方会长出一圈毛刺）
  float footInk = smoothstep(4.0, 34.0, h + wob * 12.0);
  float gather = clamp((1.0 - tone) * 0.75 + nearGully * 0.50 * footInk + (0.5 - convex) * 0.6, 0.0, 1.0);
  float dens = steep * (0.22 + 0.95 * gather) * (0.50 + 0.50 * patchy) * mix(0.12, 1.0, footInk) * (1.0 - 0.8 * kan) * (1.0 - 0.9 * path);
  // 点苔：只点在脊上、石头的顶上，一簇一簇；石面中间、沟里不点
  float cluster = smoothstep(0.50, 0.72, surfNoise(wp + 5.0, 13.0));
  float crest = nearRidge * nearRidge * smoothstep(0.40, 0.60, convex + 0.1);
  // 近处的崖面上，苔点跟着斧劈的石棱走（见斧劈图），这里就不另点了，免得石面中间一片乱点
  float nearCliff = cliff * (1.0 - smoothstep(60.0, 160.0, dist));
  // （簇外不点：零零星星的两三点落在一个圆顶上，远看就是一张脸）
  float dM = crest * steep * cluster * footInk * (1.0 - 0.85 * nearCliff);
  // 苔点贴着轮廓点（画里的苔点压在石头的外轮廓上）：正对着我们的石面中间少点
  float edgeOn = 1.0 - abs(dot(N, normalize(uCamPos - wp)));
  dM *= smoothstep(0.50, 0.85, edgeOn);
  // 近处山头上的缓坡（站在山顶时的脚下）：也要有笔，不然是一大片平涂的颜色
  float nearTop = (1.0 - smoothstep(30.0, 150.0, dist)) * smoothstep(0.35, 0.8, crown + wob * 0.2) * (1.0 - steep);
  dens = max(dens, nearTop * (0.06 + 0.22 * patchy));
  dM = max(dM, nearTop * cluster * 0.55);
  // 远近：斧劈是近看石壁的笔法，远了只剩一块块灰斑（像脏），收掉；披麻远处略加密，细线才不被 mipmap 吃光
  float midFar = smoothstep(120.0, 520.0, dist);
  float fupiNear = 1.0 - smoothstep(160.0, 320.0, dist);
  // 苔点远了也收一些：远处一簇簇的点看上去像脏斑
  // 近看的崖面：斧劈一片一片的，片与片之间留出空的石面（不然满墙都是，像墙纸）
  float fupiGroup = mix(1.0, 0.2 + 1.1 * smoothstep(0.32, 0.68, surfNoise(wp + 91.0, 8.0)), 1.0 - smoothstep(40.0, 130.0, dist));
  // 圆顶（凸处）上斧劈不带苔点：两三粒落在一个圆顶上就成了一张脸
  lbFupiMoss = 1.0 - 0.9 * smoothstep(0.52, 0.68, convex);
  // （近看的石面上，披麻顺着眼前的坡往下走，背光处密：一块块石面里有笔，不是平涂的纸）
  vec4 cs = cunInk(wp, Ns, dist, vec3(dens * (1.0 - cliff * 0.75 * fupiNear) * (1.0 + 0.35 * midFar) * (1.0 - rockW) + rockW * 0.85 * (0.25 + 0.75 * (1.0 - tone)) * (0.5 + 0.5 * patchy), dens * cliff * fupiNear * fupiGroup * (1.0 - rockW), dM * (1.0 - 0.55 * midFar) * (1.0 - rockW)));
  // 刷痕：颜色是一笔笔顺着坡刷上去的，厚薄跟着笔毛走
  // （近看时刷痕收一些，不然像木纹）
  float streak = mix(1.0, 0.72 + 0.56 * cs.a, steep * mix(0.45, 1.0, smoothstep(15.0, 60.0, dist)));

  // ── 颜料 ──
  // 赭石：山石的本色。背光处、沟里深，受光的石面淡得近乎绢色；越往山头越少；水边是沙
  float ochre = steep * (0.24 + 0.40 * (1.0 - tone) + 0.10 * nearGully) * (1.0 - 0.5 * crown) * mix(0.45, 1.0, foot) * streak;
  // 近看的石面：立面是赭石（棱下、背光处深），石台外沿上面让给青绿
  // （一层薄的底色，绢透出来；背光的面、棱下、折角里深，一片片厚薄不匀）
  float rockOchre = (0.10 + 0.34 * (1.0 - tone) + 0.30 * rk.under + 0.30 * rk.dark) * mix(0.65, 1.2, oPatch) * (1.0 - 0.75 * rk.crown);
  ochre = mix(ochre, (rockOchre + 0.12 * closeR) * mix(0.45, 1.0, foot), rockW);
  ochre = max(ochre, wallK * (0.22 + 0.25 * (1.0 - tone)) * streak * mix(0.45, 1.0, foot));
  ochre += (1.0 - steep) * smoothstep(0.52, 0.70, valley + wob * 0.16) * 0.26;
  // 坎面是土：淡淡一层赭；路面淡赭，路沿略深
  ochre = max(ochre, kan * 0.32);
  ochre = max(ochre * (1.0 - 0.5 * path), path * 0.22 + pathRim * 0.12);
  float sand = smoothstep(3.0, 0.5, h + wob * 1.5);
  ochre = max(ochre, sand * 0.46);
  vec3 ocol = mix(C_OCHRE_PALE, C_OCHRE, clamp((steep * 0.25 + (1.0 - tone) * 0.5) * (1.0 - 0.35 * rockW) + (rk.under + rk.dark) * 0.4 * rockW, 0.0, 1.0) * (1.0 - 0.7 * path));
  col = layPigment(col, granulate(ocol, wp, dist), ochre, PIG_OCHRE, wp);

  // 山头：从顶上往下染，顺着凸起的石棱走得远些，沟里褪得早；下缘是一道水色的边
  float cr = crown + wob * 0.18 + fine * 0.05 + (convex - 0.5) * 0.45 - nearGully * 0.07;
  vec2 cw = washEdge(cr, 0.12, 0.50);
  float deepen = smoothstep(0.40, 0.92, cr);
  // 平顶和缓坡上只是薄薄一层（三青三绿），陡面上才厚
  float body = mix(0.50, 1.0, steep) * mix(1.0, 0.82, cliff * (1.0 - deepen));
  // 走近了（站在山顶、贴着山腰），整座山的“山头”已经大过了画面，染出来是一整片平涂。
  // 这时改按眼前这一块山石自己的头来染：比四周高出来的鼓包、凸起的石棱从上往下染，
  // 往下褪成薄薄一层再到绢色；凹处、沟里不上。
  float nearRock = 1.0 - smoothstep(80.0, 330.0, dist);
  float onCrown = smoothstep(0.15, 0.5, crown);
  float lc = (0.5 - valley) * 2.4 + (convex - 0.5) * 0.9 + nearRidge * 0.15 - nearGully * 0.10 + wob * 0.16 + fine * 0.06;
  vec2 lw = washEdge(lc, 0.0, 0.62) * onCrown;
  cw = mix(cw, lw, nearRock);
  deepen = mix(deepen, smoothstep(0.45, 1.0, lc) * onCrown, nearRock);
  body = mix(body, mix(0.55, 1.0, steep), nearRock);
  // 颜料厚薄不匀：薄处透出底下的墨稿和绢色
  float thin = smoothstep(0.22, 0.62, surfNoise(wp + 11.0, 7.0));
  float head = cw.x * body * mix(0.66, 1.0, thin) * mix(1.0, streak, 0.6) * (1.0 - 0.7 * path);
  // 近看的石面：颜色按块上——每块面取它代表点处的山头程度，颜色的边因此落在石棱上（不是一团团的云斑）；
  // 另外每一级石台各有各的“头”，青绿染在外沿上面那一带，挨着棱最厚
  // 脚下的平顶（站在山顶上）：只是薄薄一层三青三绿，一片一片的，中间露出绢——不是一整块深色的平涂
  float flatNear = (1.0 - steep) * (1.0 - smoothstep(30.0, 110.0, dist)) * (1.0 - rockW);
  vec2 topPatch = washEdge(surfNoise(wp + 23.0, 9.0) + fine * 0.15, 0.42, 0.52);
  head *= mix(1.0, 0.30 + 0.30 * topPatch.x + 0.15 * topPatch.y, flatNear);
  deepen *= 1.0 - 0.85 * flatNear;
  float whichR = which;
  if (rockW > 0.01) {
    float crC = crown + wob * 0.18 + (convex - 0.5) * 0.45;
    // 近看的石壁上，整片的青绿让给赭石，青绿主要落在石台外沿和朝上的面上（立面只留一层淡的）
    // 整片的青绿只在朝上、偏上的石面上（朝下、朝外的立面上不上），一片片薄厚不匀
    float headF = washEdge(crC, 0.12, 0.50).x * mix(0.25, 0.55, 1.0 - tone) * smoothstep(-0.10, 0.40, rk.upY) * mix(0.6, 1.0, oPatch);
    float headR = max(rk.crown * mix(0.7, 0.95, onCrown), headF) * mix(0.8, 1.0, thin);
    head = mix(head, headR, rockW);
    head *= 1.0 - 0.85 * closeR;
    deepen = mix(deepen, max(rk.crown * (1.0 - smoothstep(0.0, 3.0, rk.edge)), headF * 0.5 * (1.0 - tone)), rockW);
    whichR = mix(which, mix(which, maC.g, inMap), rockW);
  }

  // 石绿：绿头的山头；青头的山腰（青头绿腰）；缓坡平地上淡淡的三绿，一片一片，中间留白
  float gHead = head * (1.0 - whichR) * (1.0 - 0.55 * wallK);
  float waist = mix(washEdge(cr, 0.02, 0.2).x, washEdge(lc, -0.40, 0.05).x * onCrown, nearRock);
  float gWaist = which * waist * (1.0 - cw.x) * (1.0 - cliff * 0.6) * 0.5 * mix(0.6, 1.0, thin) * streak * (1.0 - path);
  vec2 mw = washEdge(surfNoise(wp + 71.0, 46.0) + (0.5 - valley) * 0.5 - sand * 0.4 + fine * 0.05, 0.47, 0.56);
  float meadow = (1.0 - steep) * smoothstep(1.0, 4.0, h) * (mw.x * 0.40 + mw.y * 0.12) * (1.0 - 0.6 * onCrown * nearRock) * (1.0 - path);
  // 近处的平地：三绿是一笔笔刷上去的，厚薄跟着笔毛走（不然脚边是一整片平涂的薄荷色）
  float nearM = 1.0 - smoothstep(25.0, 90.0, dist);
  if (nearM > 0.01 && meadow > 0.01) meadow *= mix(1.0, 0.62 + 0.62 * planBrush(wp.xz, dist).a, nearM);
  float green = max(max(gHead, gWaist), meadow);
  vec3 gcol = mix(C_MALACHITE_PALE, C_MALACHITE, clamp(gHead * (0.5 + 0.8 * deepen) + gWaist * 0.5, 0.0, 1.0));
  gcol = mix(gcol, C_MALACHITE_DEEP, clamp(modl * 0.75 + deepen * 0.3, 0.0, 1.0) * gHead * (1.0 - 0.6 * rockW));
  col = layPigment(col, granulate(gcol, wp, dist), green, PIG_GREEN, wp);

  // 石青：青头
  float blue = head * whichR * (1.0 - 0.75 * wallK);
  vec3 bcol = mix(C_AZURITE_PALE, C_AZURITE, clamp(0.3 + 0.9 * deepen + steep * 0.2, 0.0, 1.0));
  bcol = mix(bcol, C_AZURITE_DEEP, clamp(modl * 0.75 + deepen * 0.25, 0.0, 1.0) * (1.0 - 0.6 * rockW));
  col = layPigment(col, granulate(bcol, wp, dist), blue, PIG_BLUE, wp);
  // 颜色下缘的积色
  col *= 1.0 - cw.y * 0.14 * body * step(0.001, uPigRadius[PIG_GREEN] + uPigRadius[PIG_BLUE]);

  // ── 皴、擦、点：压在颜色上 ──
  // 飞白：笔干的地方露出底色
  float dryB = mix(1.0, smoothstep(0.22, 0.66, cs.a), 0.6);
  // 斧劈图自己带着枯笔，不再叠一层飞白
  float cun = max(cs.r * 0.76 * dryB, cs.g * 0.9 * mix(1.0, dryB, 0.25));
  // 擦：干笔卧着蹭出来的毛涩调子，只在最暗的一层里
  float rub = smoothstep(0.55, 0.9, cs.a) * shade * shade * (0.3 + 0.7 * patchy) * 0.20;
  // 平地上疏疏几簇苔点：只在坡坎的边上（缓坡刚要变陡的地方），大片平地留白
  float bank = smoothstep(0.03, 0.10, slope) * (1.0 - steep);
  float dG = bank * cluster * 0.45 * smoothstep(0.5, 2.5, h);
  // 路边的碎石：沿着路沿，一簇一簇
  dG = max(dG, pathRim * cluster * 0.5 * (1.0 - smoothstep(25.0, 60.0, dist)));
  float moss = max(cs.b, planInk(wp.xz, dist, vec3(0.0, 0.0, dG)).b * 0.7);

  // 近处平地上疏疏几簇草：给地面一点尺度，走起来脚下有东西往后退
  float grassy = (1.0 - smoothstep(0.06, 0.16, slope)) * smoothstep(1.2, 3.0, h) * lbPainted(wp) * (1.0 - path);
  float tick = grassTicks(wp, N, 1.7, 0.30 * grassy, 34.0);
  cun = max(cun, max(rk.cun * 0.85, rk.pima * 0.8) * rockW);
  moss = max(moss, rk.moss * rockW);
  // 世界边缘之外的远山不皴：远处的山体本身化进了空气，只剩轮廓线和一层淡色，
  // 皴笔若还在，就是一撮撮浮在绢上、不挨着任何山形的斜线
  float outR = length(wp.xz) - uPlayRadius;
  float farRange = smoothstep(20.0, 180.0, outR);
  float inkAmt = max(max(max(max(max(cun, rub), moss * 0.88), rk.line * rockW * 0.9), max(max(kanLine * 0.7, pathLine * 0.5), sandLine * 0.42)) * (1.0 - far * 0.7) * (1.0 - farRange), tick * 0.72);
  col = mix(col, mix(INK, col * 0.5, 0.3), inkAmt);

  lbLineN = vec3(0.0, 1.0, 0.0);
  // 世界边缘外的平地不勾轮廓：不然地平线是一道尺子画的直线；地面就这样化进雾和绢里。远山（高出地面的）照样勾
  line = mix(1.0, smoothstep(14.0, 60.0, h), smoothstep(20.0, 140.0, outR));
  // 近处网格和远处网格的接缝（远处那一圈压低了一点免得打架）：深度上有个小台阶，低头走到边上时
  // 会被当成轮廓勾出一道正圆的线——从里面看就是一条尺子画的横线。接缝上的缓坡不勾
  // （远处那一圈在接缝外 4.5 米内从压低处爬回原高：这一小段斜面和后面的平地之间也会被当成断开）
  float seam = 1.0 - smoothstep(7.0, 16.0, abs(length(wp.xz) - ${NEAR_RADIUS.toFixed(1)}));
  line *= 1.0 - seam * (1.0 - 0.8 * steep);
}
`,
  })
}
