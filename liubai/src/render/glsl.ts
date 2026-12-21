// 所有“画”出来的材质共用的 GLSL 片段：噪声、调色盘、颜料晕染模型、笔法工具。
// 这是整个游戏画风的单一来源：改这里的颜色常量，所有东西一起变。
//
// 给写材质的人的速查（都可以在 paint() / stroke() 里直接用）：
//
//   噪声      tnoise(p) tfbm(p) tfbm2(p)       贴图噪声，一次采样，优先用这些
//             vnoise(p) fbm(p) hash12(p) …     现算的噪声，贵，只在顶点着色器或确实需要时用
//   墨        inkWash(v)                       墨的浓淡：0 浓墨 … 1 留白
//             washRamp(x)                      三层淡墨的软台阶，画体积用（代替连续的明暗渐变）
//             softLight(N)                     半兰伯特受光 0..1
//   笔触      cunInk(wp, N, dist, density)     顺着坡势的皴笔，按疏密取好的墨：.r 披麻 .g 斧劈 .b 点苔 .a 飞白
//             planInk(xz, dist, density)       俯视贴在地上的同一套笔触（平地上的苔点、碎笔）
//             grassTicks(wp, N, cell, dens, far)  平地上疏疏几簇立着的草（正对镜头，会挡住后面的地）
//             cunStrokes / planBrush           上面两个的“原料”版（没取阈值），配 strokeInk(v, density) 用
//             surfNoise(wp, size)              哪个朝向的面上都不拉条的噪声（水色的边、聚散、厚薄）
//             lbFupiMoss = 0..1                调 cunInk() 之前设：斧劈组上沿自带的苔点点多少（默认 1）
//   近看山石  rockFacets(wp, N, dist, size, L, density) → LbRock
//                                              把石面分成一块块大的面（一列列竖缝 × 一层层石台），每块一个朝向：
//                                              .lit 受光（自己过 washRamp / washEdge 分层）、.line 石棱勾线、.cun 棱下斧劈、
//                                              .under 棱下一带淡墨、.dark 折角积墨、.moss 石台外沿苔点、.crown 该上青绿的一带、
//                                              .top 整块朝上的面、.upY 化开后的块法线 y（判断“真朝上”用）、
//                                              .blend 邻块化开的比例（按块取的值用 mix(A, B, .blend)）。
//                                              size 是一块的大小（米）：近崖 8，巨石 2～3，石柱 3～5。只在几十米内用。
//             rockCells(wp, N, size) + rockShade(R, NA0, NB0, wp, dist, size, L, density)
//                                              上面那个拆成两步：先分块，自己按 R.cell / R.cellB 取东西（比如每块的底法线），再画
//             lbRockDip / lbRockLayerK / lbRockDraw / lbRockDrip / lbRockLedge / lbRockPima
//                                              调 rockShade 之前可设的全局旋钮（岩层倾角、层厚、勾线多少、棱下滴墨、
//                                              哪些石台外沿上青绿、面上披麻）；默认值见声明处
//             hash33(p)                        三维 → 三维的哈希
//             washEdge(x, lo, hi)              一块罩染和它边上的积色
//   颜料      layPigment(under, pig, mask, PIG_*, wp)   罩一层颜料（自动处理晕染进度、湿边、世界边缘）
//             pigCov(i, wp) pigFront(i, wp)    铺色程度 / 前锋水线
//             pigWater(i, wp)                  晕染进行时的“水”：vec3(湿, 水线, 洇)，晕染前后都是 0（合成已对全画面做过）
//             granulate(col, wp, dist)         矿物颜料的厚薄不匀
//             lbPainted(wp)                    这里“画完了没有”（世界边缘之外为 0）
//   夜        lbNight(col)                     白天的颜色 → 磁青纸泥金的夜色（合成阶段自动做，一般不用自己调）
//             lbTurn(day, night, u)            昼夜之间的过渡：先罩暖（琥珀 → 玫瑰），再落进夜色，不走一段灰（u = uNight）
//   空气      lbAir(wp, cam)                   空气透视 / 留白 / 云气（合成阶段自动做；笔触材质自动按它变淡）
//
// 另外，paint() 里可以写两个全局量（见 render/materials.ts）：
//   lbGlow   0..1  这块颜色“自己发亮”：夜里不变暗、远处少被雾吃掉（颜料矿点、金线用）
//   lbLineN  vec3  给勾线看的法线。默认等于 N；把它设成常量就不会勾出折线（地形就是这么做的）

/** 共享 uniform 的声明（与 render/uniforms.ts 一一对应） */
export const GLSL_UNIFORMS = /* glsl */ `
uniform float uTime;
uniform vec3 uPlayerPos;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform float uNight;
uniform float uDusk;
uniform float uWet;
uniform float uRain;
uniform float uMist;
uniform vec4 uWind;
uniform vec3 uPigCenter[5];
uniform float uPigRadius[5];
uniform sampler2D uHeightTex;
uniform float uWorldSize;
uniform float uPlayRadius;
uniform float uLakeLevel;
uniform sampler2D uNoiseTex;
uniform sampler2D uBrushTex;
uniform sampler2D uFupiTex;
uniform sampler2D uRockTex;
uniform vec3 uCamPos;
uniform float uLodScale;
// 坐看的延时（见 render/uniforms.ts 的 uDrift）
uniform vec4 uDrift;
`

export const GLSL_NOISE = /* glsl */ `
float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float vnoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i);
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
    mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
    f.z
  );
}
float fbm(vec2 p) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < 4; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + vec2(17.1, 9.2);
    a *= 0.5;
  }
  return s / 0.9375;
}
float fbm3(vec3 p) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < 3; i++) {
    s += a * vnoise3(p);
    p = p * 2.03 + vec3(17.1, 9.2, 5.3);
    a *= 0.5;
  }
  return s / 0.875;
}

// ── 贴图噪声：一次采样顶替十几次哈希。远处自动走 mipmap，不闪。──
/** ≈ vnoise(p)：每个单位一格的平滑噪声（每 32 个单位重复） */
float tnoise(vec2 p) { return texture(uNoiseTex, p * 0.03125).b; }
/** ≈ fbm(p)：四层分形噪声，均值 0.5（每 8 个单位重复；要铺很大的范围时把 p 缩小再取） */
float tfbm(vec2 p) { return texture(uNoiseTex, p * 0.125).r; }
/** 与 tfbm 不相关的另一张 */
float tfbm2(vec2 p) { return texture(uNoiseTex, p * 0.125 + vec2(0.37, 0.61)).g; }
`

/**
 * 调色盘与颜料模型。
 *
 * 画法：先有绢底（SILK），上面是墨的底稿（inkWash），然后一层层罩染矿物颜料（layPigment）。
 * 每种颜料只有在被找到之后才会从发现处晕开；pigCov() 返回某处该颜料已铺到的程度。
 */
export const GLSL_PAINT = /* glsl */ `
#define PIG_GREEN 0
#define PIG_OCHRE 1
#define PIG_BLUE 2
#define PIG_RED 3
#define PIG_GOLD 4

// 绢底与墨
const vec3 SILK = vec3(0.871, 0.812, 0.667);
const vec3 SILK_LIGHT = vec3(0.925, 0.882, 0.765);
const vec3 SILK_DARK = vec3(0.745, 0.667, 0.510);
const vec3 INK = vec3(0.118, 0.102, 0.094);
const vec3 INK_WARM = vec3(0.235, 0.188, 0.153);

// 矿物颜料
const vec3 C_MALACHITE = vec3(0.243, 0.561, 0.455);      // 石绿
const vec3 C_MALACHITE_DEEP = vec3(0.133, 0.396, 0.341);
const vec3 C_MALACHITE_PALE = vec3(0.553, 0.729, 0.584); // 三绿
const vec3 C_OCHRE = vec3(0.682, 0.447, 0.259);          // 赭石
const vec3 C_OCHRE_PALE = vec3(0.808, 0.647, 0.451);
const vec3 C_OCHRE_DEEP = vec3(0.467, 0.278, 0.176);
const vec3 C_AZURITE = vec3(0.176, 0.373, 0.616);        // 石青
const vec3 C_AZURITE_DEEP = vec3(0.106, 0.224, 0.447);
const vec3 C_AZURITE_PALE = vec3(0.459, 0.624, 0.757);   // 三青
const vec3 C_CINNABAR = vec3(0.729, 0.224, 0.165);       // 朱砂
const vec3 C_CINNABAR_PALE = vec3(0.855, 0.478, 0.380);
const vec3 C_GOLD = vec3(0.831, 0.659, 0.318);           // 泥金
const vec3 C_GOLD_BRIGHT = vec3(0.957, 0.847, 0.541);
const vec3 C_WHITE = vec3(0.949, 0.933, 0.878);          // 蛤粉

// 夜：磁青纸与没有金时的银白线
const vec3 PAPER_NIGHT = vec3(0.066, 0.094, 0.186);
const vec3 PAPER_NIGHT_LIGHT = vec3(0.110, 0.150, 0.262);
const vec3 C_SILVER = vec3(0.725, 0.760, 0.810);
// 昼夜之交（晨昏的那一分钟）：乘在白天颜色上的暮色——先是琥珀，再晚一点偏玫瑰、略暗，然后才沉进磁青
const vec3 C_DUSK_AMBER = vec3(1.0, 0.82, 0.64);
const vec3 C_DUSK_ROSE = vec3(0.85, 0.63, 0.67);

/** 铺色半径到这个数就算铺满（比 uniforms.ts 的 PIG_FULL_RADIUS 略小，留一点余量） */
const float PIG_FULL = 2590.0;

/** 墨的浓淡：v = 0 浓墨，v = 1 留白（绢底） */
vec3 inkWash(float v) {
  v = clamp(v, 0.0, 1.0);
  vec3 mid = mix(INK_WARM, SILK_DARK, 0.55);
  return v < 0.5 ? mix(INK, mid, v * 2.0) : mix(mid, SILK, v * 2.0 - 1.0);
}

/**
 * 三层淡墨的软台阶：输入 0..1 的受光，输出 0 / 0.5 / 1 三个层次，层与层之间是晕开的软边。
 * 画里的体积是一遍遍罩出来的，不是连续渐变——用它代替直接拿 softLight 去 mix。
 */
float washRamp(float x) {
  return 0.5 * smoothstep(0.30, 0.42, x) + 0.5 * smoothstep(0.58, 0.72, x);
}

/** 一块罩染：x 从 lo 到 hi 铺满。返回 vec2(铺色程度, 边缘积色)——水色干了以后边上那一圈更深。 */
vec2 washEdge(float x, float lo, float hi) {
  float t = clamp((x - lo) / (hi - lo), 0.0, 1.0);
  float fill = t * t * (3.0 - 2.0 * t);
  float rim = fill * (1.0 - fill) * 4.0;
  return vec2(fill, rim * rim * (1.0 - fill * 0.5));
}

/** 半兰伯特受光 0..1，画里不要硬阴影 */
float softLight(vec3 n) {
  vec3 l = normalize(mix(uSunDir, uMoonDir, uNight));
  return dot(n, l) * 0.5 + 0.5;
}

// ───────────────────────────── 世界边缘 ─────────────────────────────

/**
 * 这里画师画到了没有：1 = 画完了，0 = 还没落笔（可游玩范围之外）。
 * 边界不是一个圆，而是一笔没铺完的水色的边。layPigment 会自动乘上它。
 */
float lbPainted(vec3 wp) {
  float d = length(wp.xz) - uPlayRadius;
  if (d < -75.0) return 1.0;
  if (d > 110.0) return 0.0;
  float n = texture(uNoiseTex, wp.xz * 0.0034).r;
  float n2 = texture(uNoiseTex, wp.xz * 0.019 + 0.4).g;
  d += (n - 0.5) * 130.0 - (abs(n2 - 0.5) * 2.0 - 0.5) * 22.0;
  return 1.0 - smoothstep(-14.0, 22.0, d);
}

// ───────────────────────────── 颜料晕染 ─────────────────────────────

/**
 * 晕染前锋后面那条“还湿着”的色带有多宽（米）：刚晕开时几米，铺到远山时上百米。
 * 另外按前锋走得多快封顶：前锋过去一秒来钟，那里就该干了（两三秒后是平常那种有颗粒、有笔痕的颜色），
 * 不然研色时脚边那一片要湿好几秒，近景里是一整片平涂的颜色。
 * 前锋的速度由半径推回去（与 game/pigments.ts 的 bloomRadius 一致：先“渗”每秒三四米，再“奔”越来越快）。
 */
float lbWetWidth(float r) {
  float speed = max(3.5, 487.5 * pow(max(r - 11.0, 0.0) / 2589.0, 0.63));
  return min(10.0 + r * 0.11, max(2.5, speed * 0.85));
}

/**
 * 到第 i 种颜料晕染前锋的带符号距离（米）：负 = 颜色已经到了，正 = 还没到。
 * 前锋不是圆：大的起伏像水在绢上走得快慢不一，小的是一瓣一瓣往外鼓的水渍边（里面尖、外面圆）。
 */
float pigEdge(int i, vec3 wp) {
  float r = uPigRadius[i];
  vec3 c = uPigCenter[i];
  float s = distance(wp.xz, c.xz) + abs(wp.y - c.y) * 0.3 - r;
  float amp = 5.0 + r * 0.075;
  // 远离前锋处省掉噪声。里侧的界要放得够远：湿色带（见 lbWashWet）在那里还没褪完，截断会留下一圈接缝
  if (s > amp * 1.25 || s < -amp * 1.6 - 4.0 * lbWetWidth(r)) return s;
  float f = 1.0 / (16.0 + r * 0.10);
  vec2 q = wp.xz * f + float(i) * 0.713;
  // 起伏的“坡度”要小于 1（噪声的振幅 / 尺度）：不然前锋前面会冒出一堆脱开的小岛，远看像撒了一把沙
  float lobes = texture(uNoiseTex, q * 0.27).r - 0.5;
  float scal = abs(texture(uNoiseTex, q * 1.3 + 0.31).g - 0.5);
  float fringe = texture(uNoiseTex, wp.xz * 0.16 + float(i) * 0.29).r - 0.5;
  // 离镜头远了，细碎的水渍边只剩下一个个像素大的斑点（从山顶望下去像撒了一把沙）：远处收掉细的，只留大的起伏
  float fineK = 1.0 - smoothstep(120.0, 520.0, distance(wp, uCamPos));
  return s + lobes * 1.5 * amp - (scal * 2.0 - 0.45) * amp * mix(0.25, 0.55, fineK) + fringe * (1.6 + amp * 0.08) * fineK;
}

/** 某处第 i 种颜料已铺到的程度 0..1 */
float pigCov(int i, vec3 wp) {
  float r = uPigRadius[i];
  if (r <= 0.0) return 0.0;
  if (r >= PIG_FULL) return 1.0;
  return 1.0 - smoothstep(-(1.0 + r * 0.008), 0.0, pigEdge(i, wp));
}

/** 晕染前锋处的“水线”：颜料被水推到边上，积成更深的一圈，0..1 */
float pigFront(int i, vec3 wp) {
  float r = uPigRadius[i];
  if (r <= 0.0 || r >= PIG_FULL) return 0.0;
  float s = pigEdge(i, wp);
  float w = 0.35 + r * 0.0045;
  return smoothstep(-w * 3.2, -w * 0.9, s) * (1.0 - smoothstep(-w * 0.9, 0.0, s));
}

/**
 * 第 i 种颜料晕染前锋附近的“水”（晕染进行时才有，前后都是 0）：
 *   x 湿：刚铺到、还没干的程度 0..1（紧跟在前锋后面最湿，往里渐渐干）
 *   y 水线：前锋处被水推过去积成的一圈深色 0..1
 *   z 洇：前锋外面已经被水打湿、还没上色的绢 0..1
 * 合成阶段已经用它给整个画面做了一遍（湿色、水线、洇），一般材质不用自己调；
 * 想让自己的东西在晕染经过时有额外的反应（比如水面泛起颜色）可以用。
 */
vec3 pigWater(int i, vec3 wp) {
  float r = uPigRadius[i];
  if (r <= 0.0 || r >= PIG_FULL) return vec3(0.0);
  float s = pigEdge(i, wp);
  float inside = 1.0 - smoothstep(-(1.0 + r * 0.008), 0.0, s);
  float wet = inside * exp(min(s, 0.0) / lbWetWidth(r));
  // 水线的宽度也随离镜头的远近放宽一点：从山顶望下去也要看得见那一圈
  float w = 0.35 + r * 0.0045 + distance(wp, uCamPos) * 0.005;
  float rim = smoothstep(-w * 3.2, -w * 0.9, s) * (1.0 - smoothstep(-w * 0.9, 0.0, s));
  float damp = (1.0 - smoothstep(0.0, 2.0 + w * 9.0, s)) * step(0.0, s);
  return vec3(wet, rim, damp);
}

/**
 * 在底色上罩一层颜料。mask 是这块地方本来该上多少这种颜色（0..1）。
 * 自动乘上这种颜料晕开的进度；刚铺到的地方还是湿的（更深更艳），前锋有一圈积色；世界边缘之外不上色。
 */
vec3 layPigment(vec3 under, vec3 pig, float mask, int i, vec3 wp) {
  float r = uPigRadius[i];
  if (r <= 0.0) return under;
  float m = clamp(mask, 0.0, 1.0) * lbPainted(wp);
  if (r >= PIG_FULL) return mix(under, pig, m);
  float s = pigEdge(i, wp);
  float c = 1.0 - smoothstep(-(1.0 + r * 0.008), 0.0, s);
  // 湿：紧跟在前锋后面的一段，颜色更深；再往里渐渐“干”成本色
  float wet = c * exp(min(s, 0.0) / lbWetWidth(r));
  // 颜料被水带着往前走：前锋后面有一小段偏薄
  float thin = c * smoothstep(-(4.0 + r * 0.05), -(1.0 + r * 0.01), s) * 0.22;
  vec3 deep = pig * mix(vec3(1.0), pig + 0.25, 0.6);
  vec3 col = mix(under, mix(pig, deep, wet * 0.55), m * (c - thin));
  float w = 0.35 + r * 0.0045;
  float rim = smoothstep(-w * 3.2, -w * 0.9, s) * (1.0 - smoothstep(-w * 0.9, 0.0, s));
  return mix(col, deep * 0.72, rim * m * 0.8);
}

/** 第 i 种颜料的本色 */
vec3 pigColor(int i) {
  return i == PIG_GREEN ? C_MALACHITE : i == PIG_OCHRE ? C_OCHRE : i == PIG_BLUE ? C_AZURITE : i == PIG_RED ? C_CINNABAR : C_GOLD;
}

// ───────────────────────────── 笔触 ─────────────────────────────

/** 最细一级：一张笔触图铺多少米 */
const float BRUSH_TILE = 9.0;
/** 这个距离以内笔触不再跟着缩小（凑近看就是看笔触本身） */
const float BRUSH_NEAR = 7.0;

/**
 * 笔触的粗细级数：距离每翻一倍，笔触放大一倍，于是画面上的笔触大小基本不变——
 * 这正是“画”和“贴了纹理的三维场景”的区别：远山和近石是同一支笔画的。
 */
float brushLod(float dist) {
  return log2(max(dist * uLodScale, BRUSH_NEAR) / BRUSH_NEAR);
}

/** 从笔触图的一个通道里按疏密取墨线。density 0 = 只留最重的几笔，1 = 全部画上。 */
float strokeInk(float v, float density) {
  float th = 1.0 - clamp(density, 0.0, 1.0) * 0.72;
  return smoothstep(th - 0.24, th - 0.02, v);
}

/**
 * 贴在任意朝向的面上都不会拉成条的噪声（两次采样）：平地、崖壁通用。
 * size 是斑块的大小（米）。返回 0..1，均值 0.5。水色的边、颜料的厚薄、苔点的聚散都用它来“不匀”。
 */
float surfNoise(vec3 wp, float size) {
  float f = 0.125 / size;
  return 0.5 * (texture(uNoiseTex, wp.xz * f).r + texture(uNoiseTex, vec2(wp.x + wp.z, wp.y * 1.4) * f * 0.8 + 0.31).g);
}

/** 矿物颜料的厚薄不匀：世界空间里一片片略深略浅（细的颗粒感由最终合成在绢面上加） */
vec3 granulate(vec3 col, vec3 wp, float dist) {
  float f = 0.6 * exp2(-floor(brushLod(dist)));
  float g = texture(uNoiseTex, wp.xz * f * 0.11 + wp.y * f * 0.07).r - 0.5;
  return col * (1.0 + g * 0.22);
}

#ifdef LB_FRAGMENT
/** 一档的贴图坐标与导数：xy = uv，zw 与 dx、dy 一起返回 */
vec2 lbCunUV(vec3 wp, vec3 dpx, vec3 dpy, float k, float inv, float lv, out vec2 gx, out vec2 gy) {
  k = mod(k, 12.0);
  float a = k * 0.5235988;
  vec2 g = vec2(cos(a), sin(a));
  // 相邻两档左右翻一下：侧锋一档朝左斜、一档朝右斜
  float mir = mod(k, 2.0) < 0.5 ? 1.0 : -1.0;
  vec3 U3 = vec3(-g.y, 0.0, g.x) * inv * mir;
  vec3 V3 = vec3(0.5 * g.x, -1.0, 0.5 * g.y) * inv;
  gx = vec2(dot(dpx, U3), dot(dpx, V3));
  gy = vec2(dot(dpy, U3), dot(dpy, V3));
  return vec2(dot(wp, U3), dot(wp, V3)) + k * vec2(0.37, 0.71) + lv * vec2(0.19, 0.43);
}

vec4 lbCunTap(vec3 wp, vec3 dpx, vec3 dpy, float k, float inv, float lv) {
  vec2 gx, gy;
  vec2 uv = lbCunUV(wp, dpx, dpy, k, inv, lv, gx, gy);
  return textureGrad(uBrushTex, uv, gx, gy);
}

/** 皴笔的“档位”：xy = 方向档 k0 和它到下一档的过渡，zw = 粗细级 l0 和它到下一级的过渡 */
vec4 lbCunBins(vec3 wp, vec3 N, float dist) {
  // 档与档的交界用噪声打乱：不是一条直线，而是一块块犬牙交错的笔触
  float jit = texture(uNoiseTex, wp.xz * 0.021 + wp.y * 0.013).g - 0.5;
  float kf = atan(N.z, N.x) * 1.9098593 + jit * 0.7;
  float k0 = floor(kf);
  float L = brushLod(dist);
  float l0 = floor(L);
  return vec4(k0, smoothstep(0.40, 0.60, kf - k0), l0, smoothstep(0.32, 0.68, L - l0));
}

/**
 * 皴笔的原料：顺着坡的落势往下走的笔触图。返回 vec4(披麻皴, 斧劈皴, 点苔, 飞白)，0..1，没取过阈值。
 * 一般请用下面的 cunInk()（它把阈值取好了，过渡也干净）；只有想自己处理原料时才用这个。
 *
 * wp 世界坐标，N 世界法线（决定落势的方向；远处请传平滑过的大形法线，否则方向会乱），dist 到相机的距离。
 * 做法：把水平方向分成 12 档，每档是一张竖着贴的笔触图（笔的走向 = 该方向的下坡）；
 * 再按距离分粗细级。档与档、级与级之间过渡。笔触钉在世界上，转动镜头不会游动。
 */
vec4 cunStrokes(vec3 wp, vec3 N, float dist) {
  vec3 dpx = dFdx(wp);
  vec3 dpy = dFdy(wp);
  vec4 bn = lbCunBins(wp, N, dist);
  float inv = exp2(-bn.z) / BRUSH_TILE;
  vec4 a = mix(lbCunTap(wp, dpx, dpy, bn.x, inv, bn.z), lbCunTap(wp, dpx, dpy, bn.x + 1.0, inv, bn.z), bn.y);
  vec4 b = mix(lbCunTap(wp, dpx, dpy, bn.x, inv * 0.5, bn.z + 1.0), lbCunTap(wp, dpx, dpy, bn.x + 1.0, inv * 0.5, bn.z + 1.0), bn.y);
  return mix(a, b, bn.w);
}

vec4 lbInkOf(vec4 raw, vec3 density) {
  // 取阈值决定“有没有这一笔”，原料本身的深浅决定“这一笔多浓”：笔里的浓淡、侧锋笔尖重笔根轻都留下来
  vec3 tone = vec3(0.68, 0.45, 0.60) + vec3(0.32, 0.55, 0.40) * raw.rgb;
  return vec4(strokeInk(raw.r, density.x) * tone.r, strokeInk(raw.g, density.y) * tone.g, strokeInk(raw.b, density.z) * tone.b, raw.a);
}

/**
 * 斧劈组上沿自带的苔点要点多少（0..1，默认 1）。调用 cunInk() 之前可以改：
 * 圆顶的石头上，两三粒苔点落在一个圆顶上远看像一张脸，地形在凸起的圆顶上把它收掉。
 */
float lbFupiMoss = 1.0;

/**
 * 取一档一级的墨：披麻、点苔、飞白来自笔触图；斧劈来自斧劈图——
 * “有没有”整组一起取阈值（组内是平的，所以一组笔是整组淡入淡出，不会碎成尖头），浓淡另存一张；
 * 石棱上的苔点跟着斧劈一起出现。
 */
vec4 lbCunInkTap(vec3 wp, vec3 dpx, vec3 dpy, float k, float inv, float lv, vec3 density) {
  vec2 gx, gy;
  vec2 uv = lbCunUV(wp, dpx, dpy, k, inv, lv, gx, gy);
  vec4 r = lbInkOf(textureGrad(uBrushTex, uv, gx, gy), vec3(density.x, 0.0, density.z));
  if (density.y > 0.004) {
    vec3 f = textureGrad(uFupiTex, uv, gx, gy).rgb;
    float on = strokeInk(f.r, density.y);
    r.g = on * f.g;
    r.b = max(r.b, strokeInk(f.b, density.y) * 0.9 * lbFupiMoss);
  }
  return r;
}

/**
 * 皴笔：返回已经按疏密取好的墨 vec4(披麻皴, 斧劈皴, 点苔, 飞白)。
 * density 是三种笔触各自的疏密 0..1（0 = 不画，1 = 画满）；飞白是原料（均值约 0.5），用来让笔触发枯。
 * 每一档、每一级先各自取阈值再过渡，所以换档换级时笔触是整笔淡入淡出，不会变细变虚。
 * 平均 1～2 次采样（只有在过渡带里才取第二、三、四次；画斧劈的地方每次多取一张斧劈图）。
 */
vec4 cunInk(vec3 wp, vec3 N, float dist, vec3 density) {
  density = clamp(density, 0.0, 1.0);
  if (density.x + density.y + density.z < 0.01) return vec4(0.0, 0.0, 0.0, 0.5);
  vec3 dpx = dFdx(wp);
  vec3 dpy = dFdy(wp);
  vec4 bn = lbCunBins(wp, N, dist);
  float inv = exp2(-bn.z) / BRUSH_TILE;
  // 疏密很低时整笔淡出，免得阈值边上露出零星的笔心
  vec3 gate = smoothstep(vec3(0.02), vec3(0.16), density);
  vec4 r = vec4(0.0);
  float wa = (1.0 - bn.y) * (1.0 - bn.w);
  float wb = bn.y * (1.0 - bn.w);
  float wc = (1.0 - bn.y) * bn.w;
  float wd = bn.y * bn.w;
  if (wa > 0.004) r += wa * lbCunInkTap(wp, dpx, dpy, bn.x, inv, bn.z, density);
  if (wb > 0.004) r += wb * lbCunInkTap(wp, dpx, dpy, bn.x + 1.0, inv, bn.z, density);
  if (wc > 0.004) r += wc * lbCunInkTap(wp, dpx, dpy, bn.x, inv * 0.5, bn.z + 1.0, density);
  if (wd > 0.004) r += wd * lbCunInkTap(wp, dpx, dpy, bn.x + 1.0, inv * 0.5, bn.z + 1.0, density);
  return vec4(r.rgb * gate, r.a);
}

/** 平面投影的笔触图（俯视贴在地上）的原料：平缓处的点苔、碎笔用 .b，.a 是飞白。2 次采样。 */
vec4 planBrush(vec2 xz, float dist) {
  vec2 p = vec2(xz.x * 0.829 - xz.y * 0.559, xz.x * 0.559 + xz.y * 0.829);
  vec2 dpx = dFdx(p);
  vec2 dpy = dFdy(p);
  float L = brushLod(dist);
  float l0 = floor(L);
  float lw = smoothstep(0.32, 0.68, L - l0);
  float inv = exp2(-l0) / BRUSH_TILE;
  vec4 a = textureGrad(uBrushTex, p * inv + l0 * vec2(0.23, 0.57), dpx * inv, dpy * inv);
  vec4 b = textureGrad(uBrushTex, p * inv * 0.5 + (l0 + 1.0) * vec2(0.23, 0.57), dpx * inv * 0.5, dpy * inv * 0.5);
  return mix(a, b, lw);
}

/**
 * 平地上的笔触（俯视贴在地上）：返回取好阈值的墨 vec4(披麻, 斧劈, 点苔, 飞白)。
 * 地面是斜着看的，贴在地上的点会被压扁成横点、短横——正是画平坡沙脚的笔法。1～2 次采样。
 */
vec4 planInk(vec2 xz, float dist, vec3 density) {
  density = clamp(density, 0.0, 1.0);
  if (density.x + density.y + density.z < 0.01) return vec4(0.0, 0.0, 0.0, 0.5);
  vec2 p = vec2(xz.x * 0.829 - xz.y * 0.559, xz.x * 0.559 + xz.y * 0.829);
  vec2 dpx = dFdx(p);
  vec2 dpy = dFdy(p);
  float L = brushLod(dist);
  float l0 = floor(L);
  float lw = smoothstep(0.32, 0.68, L - l0);
  float inv = exp2(-l0) / BRUSH_TILE;
  vec3 gate = smoothstep(vec3(0.02), vec3(0.16), density);
  vec4 r = vec4(0.0);
  if (lw < 0.996) r += (1.0 - lw) * lbInkOf(textureGrad(uBrushTex, p * inv + l0 * vec2(0.23, 0.57), dpx * inv, dpy * inv), density);
  if (lw > 0.004) r += lw * lbInkOf(textureGrad(uBrushTex, p * inv * 0.5 + (l0 + 1.0) * vec2(0.23, 0.57), dpx * inv * 0.5, dpy * inv * 0.5), density);
  return vec4(r.rgb * gate, r.a);
}

/**
 * 平地上疏疏几簇草：三两笔竖着撇开的短笔（介字草），钉在世界上，总是正对着镜头立着，风来了微微摆。
 * 地面按 cell 米分格，每格至多一簇（density 是有草的格子的比例 0..1，再按一块块的噪声聚散）；
 * 只画到 far 米以内。返回墨 0..1。N 是地面法线（用来估计草根所在的高度）。
 * 做法：从这个像素往镜头方向倒着走几格，看视线是不是先穿过了哪一簇草（草是一块竖着、正对镜头的小牌子）——
 * 所以草会挡住它后面的地面，而不是像贴花一样平躺在地上。
 */
float grassTicks(vec3 wp, vec3 N, float cell, float density, float far) {
  vec3 cam = uCamPos;
  float dist = distance(wp, cam);
  if (dist > far || density <= 0.004) return 0.0;
  vec3 rd = (wp - cam) / dist;
  float hl = length(rd.xz);
  if (hl < 0.05) return 0.0;
  vec2 rdh = rd.xz / hl;
  vec2 side = vec2(-rdh.y, rdh.x);
  // 这个距离上一个“参考像素”（900 线高的画面）有多宽：笔画至少这么粗，边缘按它柔化
  float px = dist * uLodScale * 0.00109;
  float tanG = max((cam.y - wp.y) / max(dist * hl, 0.1), 0.02);
  float back = min(cell * 0.32 / tanG + cell * 0.5, cell * 4.5);
  vec2 p = wp.xz / cell;
  vec2 dir = -rdh;
  vec2 c = floor(p);
  vec2 st = vec2(dir.x > 0.0 ? 1.0 : -1.0, dir.y > 0.0 ? 1.0 : -1.0);
  vec2 tD = 1.0 / max(abs(dir), vec2(1e-4));
  vec2 fr = p - c;
  vec2 tM = vec2(dir.x > 0.0 ? 1.0 - fr.x : fr.x, dir.y > 0.0 ? 1.0 - fr.y : fr.y) * tD;
  float acc = 0.0;
  float walked = 0.0;
  for (int k = 0; k < 5; k++) {
    if (walked * cell > back) break;
    float hsh = hash12(c + 0.37);
    float clump = smoothstep(0.40, 0.70, texture(uNoiseTex, c * cell * 0.021 + 0.55).g);
    if (hsh < density * clump) {
      vec2 r2 = hash22(c + 1.7);
      vec2 bxz = (c + 0.2 + 0.6 * r2) * cell;
      float by = wp.y - (N.x * (bxz.x - wp.x) + N.z * (bxz.y - wp.z)) / max(N.y, 0.3);
      float t = dot(bxz - cam.xz, rdh) / hl;
      if (t > 0.0 && t < dist - 0.02) {
        vec3 q = cam + rd * t;
        float u = dot(q.xz - bxz, side);
        float y = q.y - by;
        float H = cell * (0.13 + 0.13 * r2.y);
        if (y > -px && y < H * 1.25 && abs(u) < H) {
          float sway = uWind.z * 0.35 * sin(uTime * 1.9 + hsh * 40.0);
          for (int j = 0; j < 3; j++) {
            float fj = float(j);
            float hr = hash11(hsh * 53.0 + fj * 7.1);
            float hj = H * (0.6 + 0.5 * hr) * (j == 1 ? 1.15 : 1.0);
            float lean = (fj - 1.0) * (0.16 + 0.22 * r2.x) + (hr - 0.5) * 0.22 + (r2.x - 0.5) * 0.2;
            float yy = clamp(y / hj, 0.0, 1.0);
            // 笔从根部起，往外撇，越往上越弯
            float uc = (lean * y + lean * 0.9 * y * yy) + sway * y * yy + (fj - 1.0) * (px * 0.8 + cell * 0.008);
            float w = (0.55 * px + 0.012 * cell) * (1.0 - 0.8 * yy);
            float a = 1.0 - smoothstep(w - px * 0.45, w + px * 0.45, abs(u - uc));
            a *= smoothstep(-px, 0.0, y) * (1.0 - smoothstep(hj - px * 1.5, hj, y));
            acc = max(acc, a * (0.75 + 0.25 * hr));
          }
        }
      }
    }
    if (tM.x < tM.y) {
      walked = tM.x;
      tM.x += tD.x;
      c.x += st.x;
    } else {
      walked = tM.y;
      tM.y += tD.y;
      c.y += st.y;
    }
  }
  return acc * (1.0 - smoothstep(far * 0.6, far, dist));
}

/**
 * 近看的山石（见 rockFacets）：这一点所在的那块石面的画法要素。
 */
struct LbRock {
  vec3 Np;      // 这块石面的法线（按块转过的）
  float lit;    // 这块面的受光 0..1（整块是一个值；自己过 washRamp / washEdge 分层）
  float line;   // 石棱的勾线 0..1（有提按、有枯笔）
  float cun;    // 挂在石棱下面的斧劈侧锋 0..1（已取好阈值，含浓淡）
  float moss;   // 石台外沿上的苔点 0..1
  float pima;   // 从上沿那道棱往下垂的长线（披麻），一束束顺着石面往下走 0..1（lbRockPima > 0 时才有）
  float dark;   // 凹进去的折角的积墨 0..1
  float under;  // 上沿那道棱下面的一带淡墨 0..1（棱下最深，往下渐淡——画里一块块石面就是这么“罩”出来的）
  float top;    // 这块面整块朝上的程度 0..1（石台；不勾线的交界处与邻块化开）
  float upY;    // 这块面朝上多少（= Np.y，不勾线的交界处与邻块化开）：按块上的颜色用它，免得没有线的地方出一道直边
  float crown;  // 该上石青石绿的地方 0..1：朝上的面，和每道石台外沿上面的一带（颜色从沿上往上褪）
  float edge;   // 离最近一道石棱多远（米）
  vec3 cell;    // 这块面的“代表点”（世界坐标，整块面上是同一个值）：按块取颜色、取山形图，颜色的边就落在石棱上
  vec3 cellB;   // 隔着最近那道棱的邻块的代表点
  // 以下是 rockCells 算出来、rockShade 要用的中间量
  vec3 seed;    // 这块的随机数（定朝向）
  vec3 seedB;   // 邻块的随机数
  vec3 toB;     // 沿着石面、朝向最近那道棱的方向
  float along;  // 沿着这道棱的位置（米）
  float edge3;  // 离第二近的那道棱多远（米）：快到两道棱的交点了
  float graze;  // 交界面与石面的夹角（0 = 贴着石面削过去，1 = 垂直切下）
  float blend;  // 按块取的值要往邻块化开多少（0..0.5）：不勾线的交界处两边化开，勾了线的交界处一刀切。
                // 自己按 cell / cellB 取的值请这样混：mix(值A, 值B, R.blend)，免得没有线的地方出现一道硬边
};

/**
 * 近看山石的几个旋钮：调 rockCells / rockShade 之前设。默认值就是原来的画法（道具不用管）；地形在近崖上改了它们。
 *   lbRockDip    岩层往哪边倾（每走 1 米降多少米，水平面上的向量）。层面跟着倾，竖缝跟着反方向斜（缝与层垂直）：
 *                一片崖上的石块是一个方向斜着叠的（斧劈皴的章法），不再是一根根竖柱上一级级平的台阶
 *   lbRockLayerK 层厚的倍数：大于 1 时石台少而厚
 *   lbRockDraw   勾不勾一道棱的门槛：x 竖缝、y 横的石台（越大勾得越少）
 *   lbRockDrip   棱下斧劈侧锋的多少 0..1；小于 1 时按棱随机：有的棱下没有，有的长、有的短
 *   lbRockLedge  石台外沿上的青绿：0 = 每道都上（原来的画法），越大只留越少几道，而且一道里也断成几段
 */
vec2 lbRockDip = vec2(0.0);
float lbRockLayerK = 1.0;
vec2 lbRockDraw = vec2(0.62, 0.15);
float lbRockDrip = 1.0;
float lbRockLedge = 0.0;
/** 从石棱往下垂的长线（披麻）的疏密 0..1（默认 0 = 不画）：近崖上用它代替一排排的斧劈“流苏” */
float lbRockPima = 0.0;

/** 一块石面的朝向：在原来的面上按块转一下（偏朝上的多——一级级的石台；也有朝下的——檐下背光的面） */
vec3 lbFacetN(vec3 N, vec3 h) {
  vec3 T = cross(vec3(0.0, 1.0, 0.0), N);
  T = dot(T, T) > 1e-4 ? normalize(T) : vec3(1.0, 0.0, 0.0);
  vec3 B = cross(N, T);
  return normalize(N + T * ((h.x - 0.5) * 1.1) + B * ((h.y - 0.36) * 1.5));
}

/** 一列石头里的“层”：层面略斜、略起伏。返回层坐标（整数处是层与层的交界），grad 是它对世界坐标的梯度 */
float lbRockLayer(vec3 wp, vec3 hc, float size, out vec3 grad) {
  float H = size * (0.30 + 0.26 * hc.x) * lbRockLayerK;
  float a = hc.y * 6.2832;
  vec2 tilt = vec2(cos(a), sin(a)) * (hc.z - 0.5) * 0.9 * mix(1.0, 0.35, step(1e-4, dot(lbRockDip, lbRockDip))) + lbRockDip;
  // 层线不是直的：沿着走有起伏（梯度里不算它，差得不多）
  float wob = (texture(uNoiseTex, wp.xz * 0.043 + hc.xy * 5.3).r - 0.5) * 0.30 * size;
  float L0 = (wp.y + dot(tilt, wp.xz) + wob) / H + hc.x * 3.7;
  // 层有厚有薄（一样厚的层远看是一级级的台阶）：层坐标再按两道正弦拧一拧，单调不回头
  float ph = hc.z * 6.2832;
  float L = L0 + 0.18 * sin(L0 * 2.31 + ph) + 0.35 * sin(L0 * 0.93 + ph * 2.0);
  float dL = 1.0 + 0.4158 * cos(L0 * 2.31 + ph) + 0.3255 * cos(L0 * 0.93 + ph * 2.0);
  grad = vec3(tilt.x, 1.0, tilt.y) * (dL / H);
  return L;
}

/**
 * 近看山石的第一步：分块。石头是一列一列的（水平面上的 Voronoi 分列，列与列之间是竖的石缝），
 * 每一列再一层层叠起来（层面略斜、略起伏，各列的层高、斜度、错位都不同）——一块块的石面就是“某列的某一层”。
 * 崖壁、巨石、石柱都能用，朝哪边都没有接缝。返回的 LbRock 里只填了几何的部分
 * （cell、cellB、seed、seedB、edge、edge3、toB、along、graze），接着用 rockShade() 画。
 * 开销：9 格的平面找块 + 三列的层，约等于七八次贴图采样。
 */
LbRock rockCells(vec3 wp, vec3 N, float size) {
  LbRock R;
  float invS = 1.0 / size;
  vec2 warp = texture(uNoiseTex, wp.xz * 0.031 + wp.y * 0.011).rg - 0.5;
  // 岩层倾斜时竖缝反着斜（缝与层面垂直）
  vec2 q = (wp.xz - lbRockDip * wp.y) * invS + warp * 0.35;
  vec2 ci = floor(q);
  vec2 fq = q - ci;
  float d1 = 9.0;
  float d2 = 9.0;
  float d3 = 9.0;
  vec2 p1 = vec2(0.0);
  vec2 p2 = vec2(0.0);
  vec2 p3 = vec2(0.0);
  vec2 c1 = ci;
  vec2 c2 = ci;
  for (int k = 0; k < 9; k++) {
    vec2 o = vec2(float(k % 3), float(k / 3)) - 1.0;
    vec2 r = o + 0.1 + 0.8 * hash22(ci + o + 0.37) - fq;
    float d = dot(r, r);
    if (d < d3) {
      if (d < d2) {
        d3 = d2; p3 = p2;
        if (d < d1) { d2 = d1; p2 = p1; c2 = c1; d1 = d; p1 = r; c1 = ci + o; }
        else { d2 = d; p2 = r; c2 = ci + o; }
      } else { d3 = d; p3 = r; }
    }
  }
  // 竖缝：到两列交界（竖直的中垂面）的距离，换算成沿着石面走的米数
  vec2 en = normalize(p2 - p1);
  vec3 gJ = vec3(en.x, -dot(lbRockDip, en), en.y) * invS;
  vec3 gsJ = gJ - N * dot(gJ, N);
  float glJ = max(length(gsJ), 0.2 * invS);
  float dJ = dot(0.5 * (p1 + p2), en) / glJ;
  vec2 e3 = normalize(p3 - p1);
  vec3 g3 = vec3(e3.x, -dot(lbRockDip, e3), e3.y) * invS;
  float dJ3 = dot(0.5 * (p1 + p3), e3) / max(length(g3 - N * dot(g3, N)), 0.2 * invS);

  // 层：这一列在这里是第几层，离上下两道层线多远
  vec3 hc1 = hash33(vec3(c1, 7.13));
  vec3 gL;
  float L = lbRockLayer(wp, hc1, size, gL);
  float li = floor(L);
  float f = L - li;
  vec3 gsL = gL - N * dot(gL, N);
  float glL = max(length(gsL), 0.2 * length(gL));
  float dBelow = f / glL;
  float dAbove = (1.0 - f) / glL;
  // 隔着竖缝的那一列，在这里是它的第几层
  vec3 hc2 = hash33(vec3(c2, 7.13));
  vec3 gL2;
  float L2 = lbRockLayer(wp, hc2, size, gL2);
  float li2 = floor(L2);
  // 那一列的层线离这里多远（竖缝两边按同样的“第二道棱”化开，缝上才接得上）
  vec3 gsL2 = gL2 - N * dot(gL2, N);
  float glL2 = max(length(gsL2), 0.2 * length(gL2));
  float dL2 = min(fract(L2), 1.0 - fract(L2)) / glL2;

  vec2 colA = (c1 + 0.1 + 0.8 * hash22(c1 + 0.37)) * size;
  vec2 colB = (c2 + 0.1 + 0.8 * hash22(c2 + 0.37)) * size;
  float H1 = 1.0 / gL.y;
  R.seed = hash33(vec3(c1 * 1.7, li * 0.913 + 3.1));
  R.cell = vec3(colA.x, (li + 0.5) * H1, colA.y);
  R.cell.xz += lbRockDip * R.cell.y;
  if (dJ < min(dBelow, dAbove)) {
    // 最近的是竖缝
    R.edge = dJ;
    R.toB = gsJ / glJ;
    R.graze = length(gsJ) * size;
    R.seedB = hash33(vec3(c2 * 1.7, li2 * 0.913 + 3.1));
    R.cellB = vec3(colB.x, R.cell.y, colB.y);
    R.cellB.xz += lbRockDip * R.cellB.y;
    R.along = f * H1;
    R.edge3 = min(min(min(dBelow, dAbove), dL2), dJ3);
  } else {
    // 最近的是层线：上面一道还是下面一道
    bool up = dAbove < dBelow;
    R.edge = up ? dAbove : dBelow;
    R.toB = (up ? 1.0 : -1.0) * gsL / glL;
    R.graze = length(gsL) / length(gL);
    float lj = li + (up ? 1.0 : -1.0);
    R.seedB = hash33(vec3(c1 * 1.7, lj * 0.913 + 3.1));
    R.cellB = vec3(colA.x, (lj + 0.5) * H1, colA.y);
    R.cellB.xz += lbRockDip * R.cellB.y;
    vec3 alongDir = normalize(cross(N, R.toB) + vec3(1e-5, 0.0, 0.0));
    R.along = dot(vec3(wp.x - colA.x, 0.0, wp.z - colA.y), alongDir);
    R.edge3 = min(up ? dBelow : dAbove, dJ);
  }
  return R;
}

/**
 * 近看山石的第二步：画。NA、NB 是这块、邻块的“底”法线——想让一块面是一整块平的水色，就传整块面上不变的法线
 * （地形传它在代表点处的大形法线）；一般的道具直接传像素法线 N 也行（面上会有一点随形体的渐变）。
 * dist 到相机的距离，size 同 rockCells，L 画师心里的光，density 0..1 斧劈和苔点的疏密。
 */
void rockShade(inout LbRock R, vec3 NA0, vec3 NB0, vec3 wp, float dist, float size, vec3 L, float density) {
  vec3 NA = lbFacetN(NA0, R.seed);
  vec3 NB = lbFacetN(NB0, R.seedB);
  R.Np = NA;
  float dS = R.edge;
  vec3 toB = R.toB;
  float along = R.along;

  // 这道棱：两块面转得越开，棱越重；有的交界不勾（同一块石头上的裂纹不是每条都画）。
  // 横着走的棱（一层层的石台）多勾，竖着的缝少勾——不然满墙是一张龟裂的网
  float crease = 1.0 - dot(NA, NB);
  vec3 h1 = R.seed;
  vec3 h2 = R.seedB;
  float eh = hash12((h1.xy + h2.xy) * 37.1 + (h1.z + h2.z) * 11.3);
  float drawn = smoothstep(0.04, 0.14, crease) * smoothstep(0.0, 0.12, eh - mix(lbRockDraw.x, lbRockDraw.y, abs(toB.y)));
  // 受光：每块面按自己的朝向
  float litA = dot(NA, L) * 0.5 + 0.5;
  float litB = dot(NB, L) * 0.5 + 0.5;
  // 两边明暗差得多的交界一定勾（一明一暗的两个面之间是一道棱，不能只是一刀切的纸边）
  drawn = max(drawn, smoothstep(0.09, 0.17, abs(litA - litB)));
  // 交界的面几乎贴着石面走的地方（斜斜地削过去），在石面上会拉成一大片扭来扭去的形：不勾
  drawn *= smoothstep(0.35, 0.6, R.graze);
  // 远了只留几道主要的棱（一层层的小石台在三五十米外就成了鱼鳞）：哪几道留下由这道棱自己的随机数定，走近时一道道添出来
  float far = smoothstep(14.0 * size / 8.0, 60.0 * size / 8.0, dist * uLodScale);
  drawn *= smoothstep(0.0, 0.12, eh + 0.1 - far * 0.85);

  // 不勾线的交界处两块面的明暗化开（是一片水色的过渡，不是一刀切的纸片）
  // （离第二近的棱和离最近的棱差不多远时——块里面两道棱的“分水岭”上——化开的对象要换成另一块邻块，
  //  所以在那之前就收住，不然块的中间会出现一道硬边）
  R.blend = (1.0 - drawn) * 0.5 * (1.0 - smoothstep(0.0, 0.5 * size, dS)) * smoothstep(0.0, 0.25 * size, R.edge3 - dS);
  R.lit = mix(litA, litB, R.blend);
  // 朝上：整块面是石台（只看这块的“转向”和底法线：一块面要么整块是石台，要么不是，颜色的边才落在棱上）
  R.top = mix(smoothstep(0.80, 0.92, h1.y) * smoothstep(0.25, 0.65, NA0.y), smoothstep(0.80, 0.92, h2.y) * smoothstep(0.25, 0.65, NB0.y), R.blend);
  R.upY = mix(NA.y, NB.y, R.blend);

  // 一个参考像素（900 线）在这里有多少米：线最细也要这么粗，边缘按它抗锯齿
  float px = dist * uLodScale * 0.00109;
  float press = tnoise(vec2(along * 7.8 / size, eh * 50.0));
  float hw = max(size * (0.007 + 0.016 * press * press), px * 0.55);
  float aa = px * 0.6;
  float lineA = 1.0 - smoothstep(hw - aa, hw + aa, dS);
  // 枯笔：线上断断续续，按得重的地方不断；快到两道棱的交点时提笔（交点处断开一点，不是一个个钝头）
  float dry = tnoise(vec2(along * 18.6 / size + 13.0, eh * 31.0));
  lineA *= smoothstep(0.16, 0.36, dry + press * 0.35);
  lineA *= smoothstep(0.02 * size, 0.14 * size, R.edge3);
  R.line = lineA * drawn * (0.75 + 0.25 * press);

  // 折角：两块面往里折（凹）的地方积墨
  float concave = smoothstep(0.02, 0.16, dot(NA - NB, toB));
  R.dark = concave * drawn * exp(-dS / (0.07 * size)) * mix(0.6, 1.0, 1.0 - R.lit);

  // 斧劈：笔从上面那道棱落下，往这块面里拖；背光的面上密，受光的面上疏
  vec3 dpx = dFdx(wp);
  vec3 dpy = dFdy(wp);
  vec3 alongDir = normalize(cross(R.Np, toB) + vec3(1e-5, 0.0, 0.0));
  float mir = eh < 0.62 ? 1.0 : -1.0;
  // 侧锋的长短按棱随机（lbRockDrip < 1 时）：纵向的贴图坐标压一压、拉一拉
  float eh2 = hash12(vec2(eh * 91.7, h1.z + h2.x));
  float vk = 0.5 * mix(1.0, 0.75 + 1.1 * eh2, step(lbRockDrip, 0.999));
  vec2 ruv = vec2(along * mir * 0.125 + eh * 7.31, dS * vk);
  vec2 rgx = vec2(dot(dpx, alongDir) * mir * 0.125, dot(dpx, -toB) * vk);
  vec2 rgy = vec2(dot(dpy, alongDir) * mir * 0.125, dot(dpy, -toB) * vk);
  vec4 rt = textureGrad(uRockTex, ruv, rgx, rgy);
  float upper = smoothstep(0.10, 0.50, toB.y);
  float lower = smoothstep(0.10, 0.50, -toB.y);
  float shadow = 1.0 - smoothstep(0.40, 0.70, R.lit);
  // 棱下的一带淡墨：一片平的水色，下沿是一道软边（宽窄随沿棱的位置起伏）
  float uw = size * (0.12 + 0.14 * tnoise(vec2(along * 5.4 / size + 5.0, eh * 17.0)));
  // 挨着棱的这一带画法（淡墨、青绿）跟着“最近的那道棱”走；快到另一道棱的地方（最近的棱要换了）先收住，不然会一刀切断
  float handoff = smoothstep(0.0, 0.22 * size, R.edge3 - dS);
  R.under = upper * drawn * (1.0 - smoothstep(uw * 0.55, uw, dS)) * (0.55 + 0.45 * shadow) * (0.8 + 0.2 * exp(-dS / (0.05 * size))) * mix(1.0, handoff, step(1e-4, lbRockLedge));
  float dC = density * upper * drawn * (0.30 + 0.70 * shadow);
  // 不是每道棱下都挂一排：按棱的随机数留一部分，沿棱再断开几段
  dC *= mix(1.0, smoothstep(1.0 - lbRockDrip - 0.08, 1.0 - lbRockDrip + 0.08, eh2) * smoothstep(0.30, 0.55, tnoise(vec2(along * 0.45 + eh * 13.0, eh2 * 29.0))), step(lbRockDrip, 0.999));
  R.cun = strokeInk(rt.r, dC) * (0.45 + 0.55 * rt.g) * smoothstep(0.02, 0.12, dC);
  // 青绿：石台外沿上面的一带（水色的上沿是一道软边），加上整块朝上的面
  float cw = size * (0.10 + 0.22 * tnoise(vec2(along * 4.2 / size + 9.0, eh * 23.0)));
  // 哪几道石台上青绿（lbRockLedge > 0 时只留随机数大的几道，一道里也按沿棱的噪声断成几段，宽窄不一）
  float ledgeSel = mix(1.0, smoothstep(lbRockLedge, lbRockLedge + 0.08, fract(eh * 7.13 + eh2 * 0.37))
                            * smoothstep(0.38, 0.58, tnoise(vec2(along * 0.6 / size * 8.0 + 3.0, eh * 41.0))), step(1e-4, lbRockLedge));
  cw *= mix(1.0, 0.6 + 0.8 * eh2, step(1e-4, lbRockLedge));
  R.crown = max(R.top, lower * drawn * ledgeSel * (1.0 - smoothstep(cw * 0.4, cw, dS)) * mix(1.0, handoff, step(1e-4, lbRockLedge)));
  // 苔点：石台的外沿（棱在下面、这块面朝上）
  float dM = density * lower * drawn * (0.25 + 0.75 * R.top);
  R.moss = strokeInk(rt.b, dM) * smoothstep(0.02, 0.12, dM);
  // 披麻：笔从上沿那道棱起，顺着石面往下拖出一束束长线（取笔触图的披麻，纵向 = 离棱的远近），
  // 挨着棱最密，往下渐疏，到块的一半就收住（再往下归下一道棱管，坐标会跳）
  R.pima = 0.0;
  if (lbRockPima > 0.0) {
    float pk = 1.0 / (0.75 * size);
    vec2 puv = vec2(along * mir * pk + eh * 3.71, dS * pk * 0.85 + eh2 * 0.53);
    vec2 pgx = vec2(dot(dpx, alongDir) * mir * pk, dot(dpx, -toB) * pk * 0.85);
    vec2 pgy = vec2(dot(dpy, alongDir) * mir * pk, dot(dpy, -toB) * pk * 0.85);
    float pr = textureGrad(uBrushTex, puv, pgx, pgy).r;
    float reach = size * (0.30 + 0.45 * eh2);
    float dP = lbRockPima * upper * (0.35 + 0.65 * drawn) * (0.35 + 0.65 * shadow) * (1.0 - smoothstep(reach * 0.35, reach, dS))
             * smoothstep(0.02 * size, 0.12 * size, R.edge3 + dS * 0.3);
    R.pima = strokeInk(pr, dP) * (0.55 + 0.45 * pr) * smoothstep(0.02, 0.12, dP);
  }
}

/**
 * 近看的山石：把石面分成几块大的面（斧劈皴的“面”），每块有自己的朝向。崖壁、巨石、石柱通用。
 *   wp 世界坐标，N 世界法线，dist 到相机的距离，size 一块的大小（米：近崖 6～8，巨石 1.5～3，石柱 3～5），
 *   L 画师心里的光（地形用 L_PAINT；道具可以传 normalize(vec3(-0.545, 0.64, 0.542))），
 *   density 0..1：斧劈和苔点的疏密。
 * 返回 LbRock：受光（自己过 washRamp 分层）、石棱勾线、棱下的斧劈与淡墨、石台外沿的苔点、折角的积墨、该上青绿的地方。
 * 用法（一块巨石的 paint() 大致是）：
 *   LbRock r = rockFacets(vWorldPos, N, dist, 2.0, L, 0.8);
 *   col = inkWash(mix(0.70, 0.985, washRamp(r.lit)) - r.under * 0.10 - r.dark * 0.2);
 *   col = layPigment(col, C_OCHRE, (0.25 + 0.4 * r.under) * (1.0 - r.crown), PIG_OCHRE, vWorldPos);
 *   col = layPigment(col, C_MALACHITE, r.crown * 0.85, PIG_GREEN, vWorldPos);
 *   col = mix(col, INK, max(max(r.line, r.cun * 0.85), r.moss) * 0.9);
 * 只在近处（几十米内）用；远了线会变密，请随距离淡出，换回 cunInk 的皴笔。
 */
LbRock rockFacets(vec3 wp, vec3 N, float dist, float size, vec3 L, float density) {
  LbRock R = rockCells(wp, N, size);
  rockShade(R, N, N, wp, dist, size, L, density);
  return R;
}
#endif

// ───────────────────────────── 风 ─────────────────────────────

/**
 * 阵风 0..1：一道道横穿山谷的波，顺着风向推进（与 env 的 gustAt 是同一个式子，见 src/env/index.ts）。
 * 树、草、粒子按 uWind.z * (0.55 + 0.8 * lbGust(xz)) 摆，风就是一阵阵依次吹过去的，而不是全世界一起晃。
 */
float lbGust(vec2 xz) {
  vec2 d = uWind.xy;
  float along = dot(xz, d);
  float across = -xz.x * d.y + xz.y * d.x;
  float s = (along - uWind.w) / 150.0 + 0.35 * sin(across * 0.011 + 1.7) + 0.2 * sin(across * 0.029);
  float w = 0.5 + 0.5 * sin(s * 6.2831853);
  float env = 0.55 + 0.45 * sin(s * 6.2831853 * 0.31 + 2.1);
  return smoothstep(0.45, 0.95, w) * env;
}

// ───────────────────────────── 夜 ─────────────────────────────

/** 夜里线条的颜色：找到泥金之前是银白，之后是金 */
vec3 lbNightLine() {
  return mix(C_SILVER, C_GOLD_BRIGHT, smoothstep(0.0, 500.0, uPigRadius[PIG_GOLD]));
}

/**
 * 昼夜之交：白天的颜色 day 到夜色 night，u = uNight（0..1）。
 * 直接线性地混，中间是一层灰泥似的纱（暖的绢色 + 冷的磁青 = 灰）；这里先罩一层暮色（琥珀 → 玫瑰），
 * 再沉进磁青——中间的那一段始终是有颜色的。晨昏两头都走这一条路。合成里的天、地、薄纱、雾都用它。
 */
vec3 lbTurn(vec3 day, vec3 night, float u) {
  float a = smoothstep(0.0, 0.42, u);
  float b = smoothstep(0.22, 1.0, u);
  vec3 tint = mix(C_DUSK_AMBER, C_DUSK_ROSE, smoothstep(0.15, 0.62, u));
  return mix(mix(day, day * tint, a), night, b);
}

/**
 * 白天的颜色 → 夜色（磁青纸泥金）。
 * 白天是“绢上的墨”，夜里反过来是“青纸上的金”：越是墨重的地方，夜里金越多；
 * 留白沉成纸色；矿物颜料留下深沉的宝石色。
 */
vec3 lbNight(vec3 c) {
  const vec3 W = vec3(0.299, 0.587, 0.114);
  float v = dot(c, W) / 0.8131;
  vec3 ch = c - SILK * v;
  float pig = smoothstep(0.05, 0.22, length(ch));
  float ink = clamp(1.0 - v, 0.0, 1.0) * (1.0 - pig);
  float white = smoothstep(1.02, 1.14, v) * (1.0 - pig);
  // 留白处的纸略亮一点（白天受光的绢，夜里是纸的光泽），免得四周有颜色时它沉成一个黑洞
  vec3 n = mix(PAPER_NIGHT, PAPER_NIGHT_LIGHT, smoothstep(0.80, 1.0, v) * 0.45);
  n += lbNightLine() * (ink * ink * 0.55 + ink * 0.10);
  // 宝石色：只取颜料的“色相”（偏离绢色的那一部分）染在纸上，明度贴着纸色——
  // 夜里是金线在说话，颜色只是沉在纸里的一点余韵；
  // 若按白天的明暗来，淡淡的三青三绿夜里反倒比纸亮一大截，没上色的地方就成了一个个黑洞
  vec3 jewel = clamp(PAPER_NIGHT * 1.12 + ch * 0.50, 0.0, 1.0);
  n = mix(n, jewel, pig);
  n = mix(n, vec3(0.60, 0.66, 0.76), white * 0.85);
  return n;
}

// ───────────────────────────── 空气 ─────────────────────────────

/** 一层云气带：高度在 [y0, y1] 之间的一片薄雾，沿视线积分。返回这条视线被它遮掉多少（0..1）。 */
float lbMistBand(vec3 cam, vec3 rd, float dist, float y0, float y1, float dens, vec2 drift, float scale) {
  // 雾带的上下沿不是一条水平线：按视线落点的位置起伏（一团团的云头、一缕缕的云脚），并且慢慢飘
  vec3 pe = cam + rd * min(dist, 2400.0);
  float th = y1 - y0;
  y1 += (texture(uNoiseTex, pe.xz * scale * 1.6 - drift * 0.6).g - 0.5) * th * 0.6;
  y0 += (texture(uNoiseTex, pe.xz * scale * 2.4 + drift * 0.4 + 0.5).r - 0.5) * th * 0.4;
  // 边是软的：雾的浓度沿高度是一个梯形（上下各有一段渐变），沿视线在雾带里取四个点平均。
  // （以前是内外两层硬边的雾带取平均，陡坡上会切出两道等高线似的纹）
  float soft = th * 0.3;
  float inv = 1.0 / (abs(rd.y) > 1e-4 ? rd.y : 1e-4);
  float ta = (y0 - soft - cam.y) * inv;
  float tb = (y1 + soft - cam.y) * inv;
  float t0 = clamp(min(ta, tb), 0.0, dist);
  float t1 = clamp(max(ta, tb), 0.0, dist);
  if (t1 <= t0) return 0.0;
  float prof = 0.0;
  for (int k = 0; k < 4; k++) {
    float y = cam.y + rd.y * mix(t0, t1, (float(k) + 0.5) * 0.25);
    prof += min(smoothstep(y0 - soft, y0 + soft, y), 1.0 - smoothstep(y1 - soft, y1 + soft, y));
  }
  float len = (t1 - t0) * prof * 0.25;
  if (len <= 0.0) return 0.0;
  // 雾不是匀的：在视线穿过这层雾的中点取一块噪声，雾就有了固定的位置和形状
  vec3 pm = cam + rd * min((t0 + t1) * 0.5, 2400.0);
  float n = texture(uNoiseTex, pm.xz * scale + drift).r;
  float n2 = texture(uNoiseTex, pm.xz * scale * 3.1 - drift * 1.7).g;
  float patch_ = smoothstep(0.34, 0.66, n * 0.75 + n2 * 0.25);
  // 近处不起雾（不然主角周围总是一片白）
  float nearFade = smoothstep(8.0, 70.0, (t0 + t1) * 0.5);
  return 1.0 - exp(-len * dens * patch_ * nearFade);
}

/** 空气里不含云气带的那部分（便宜）：vec2(空气透视, 化进绢里的程度) */
vec2 lbAirBasic(vec3 wp, vec3 cam) {
  float dist = distance(wp, cam);
  float close = 1.0 + uRain * 1.7 + max(uMist - 0.4, 0.0) * 1.2;
  float aerial = 1.0 - exp(-dist * 0.00062 * close);
  // 烟霭：贴着水面最浓，往上按指数变薄；沿视线取平均浓度
  const float H = 46.0;
  float a = (cam.y - uLakeLevel) / H;
  float b = (wp.y - uLakeLevel) / H;
  float dh = b - a;
  float avg = abs(dh) > 1e-3 ? (exp(-a) - exp(-b)) / dh : exp(-a);
  float haze = 1.0 - exp(-dist * max(avg, 0.0) * 0.0011 * close - dist * dist * 1.1e-7 * close);
  return vec2(aerial, haze);
}

/**
 * 相机 cam 到世界上一点 wp 之间的空气。返回：
 *   x 空气透视：远处罩一层淡青（没有石青时是淡墨）的薄纱
 *   y 留白：再远就化进绢色里（含山脚的烟霭）
 *   z 云气带：横在山腰的留白
 */
vec3 lbAir(vec3 wp, vec3 cam) {
  vec3 d = wp - cam;
  float dist = length(d);
  vec3 rd = d / max(dist, 1e-3);
  vec2 basic = lbAirBasic(wp, cam);
  // 两层云气：一层贴着水面和山脚，一层横在山腰
  // （漂移钟：平时就是 uTime；坐看时随时间流速加快，云气一缕缕漂过山腰）
  float t = uDrift.x * 0.0035;
  float m1 = lbMistBand(cam, rd, dist, uLakeLevel + 14.0, uLakeLevel + 46.0, 0.016 * uMist * uMist, vec2(t, t * 0.3), 0.0023);
  float m2 = lbMistBand(cam, rd, dist, uLakeLevel + 78.0, uLakeLevel + 118.0, 0.011 * uMist * uMist, vec2(-t * 0.7, 0.4 + t * 0.2), 0.0017);
  return vec3(basic, 1.0 - (1.0 - m1) * (1.0 - m2));
}
`

export const GLSL_COMMON = GLSL_UNIFORMS + GLSL_NOISE + GLSL_PAINT
