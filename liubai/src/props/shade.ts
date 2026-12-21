// 布景各材质共用的一小段 GLSL：画师心里的光、部件号、抗锯齿的笔画、随风摆。
// 颜色一律取 render/glsl.ts 的调色盘常量；画法（墨稿 → 罩色 → 压墨）与地形一致。

/** 片元用 */
export const PROPS_FRAG = /* glsl */ `
// 画师心里的光（与地形材质同一个方向）：墨稿的阴阳向背按它定，不随太阳走
const vec3 L_PAINT = vec3(-0.545, 0.640, 0.542);
float paintLit(vec3 N) { return dot(N, L_PAINT) * 0.5 + 0.5; }
/** 顶点色 r 里存的部件号 */
int partId() { return int(vColor.r * 10.0 + 0.5); }
/** 一条宽 w 的笔画（d = 到笔心的距离，同一单位），按屏幕导数抗锯齿 */
float aaLine(float d, float w) {
  float fw = max(fwidth(d), 1e-5);
  return 1.0 - smoothstep(w - fw * 0.75, w + fw * 0.75, d);
}
/** 远近：像素在世界里有多大（米） */
float pixelSize() { return distance(vWorldPos, uCamPos) * uLodScale * 0.00109; }
`

/**
 * 顶点用：随风摆。h = 离根的高度（米，本地），k = 枝叶的柔软程度。
 * 风是一阵一阵的（uWind.w 是阵风相位），整棵树先慢慢弯，叶团再各自颤一点。
 */
export const PROPS_SWAY = /* glsl */ `
vec3 lbSway(vec3 wp, float h, float k, float leafy) {
  float s = uWind.z;
  float gust = 0.55 + 0.45 * sin(uWind.w * 0.9 + wp.x * 0.013 + wp.z * 0.011);
  float slow = sin(uTime * 0.8 + aRand * 6.28 + wp.x * 0.02) * 0.5 + 0.5;
  float bend = (0.25 + 0.75 * gust) * (0.4 + 0.6 * slow) * s * k * h * h;
  vec3 o = vec3(uWind.x, 0.0, uWind.y) * bend;
  float flick = sin(uTime * 3.1 + aRand * 17.0 + wp.y * 1.7 + wp.x * 0.9) * leafy * s * (0.04 + 0.06 * gust);
  o += vec3(-uWind.y, 0.6, uWind.x) * flick;
  return wp + o;
}
`
