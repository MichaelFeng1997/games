// 全局共享的着色器 uniform。所有“画”出来的材质和最终合成都引用同一组对象，
// 改这里的 value，整个世界一起变。
//
// 谁来写：
//   uTime / uPlayerPos            —— Game 每帧写
//   uSunDir / uMoonDir / uNight / uDusk / uWet / uRain / uMist / uWind —— 环境系统（env）写
//   uPigCenter / uPigRadius       —— 颜料系统（game/pigments）写
//   uHeightTex / uWorldSize / uPlayRadius / uLakeLevel —— 世界系统（world）在 init 时写
//   uNoiseTex / uBrushTex / uFupiTex / uRockTex / uCamPos / uLodScale / uTerrainMapA / uTerrainMapB / uTerrainMapOn
//                                 —— 渲染管线（render/pipeline）写

import * as THREE from 'three'

/** 铺色半径达到这个值就算整个世界都上了这种颜色 */
export const PIG_FULL_RADIUS = 2600

export const U = {
  uTime: { value: 0 },
  /** 主角脚底位置 */
  uPlayerPos: { value: new THREE.Vector3() },

  /** 指向太阳的单位向量 */
  uSunDir: { value: new THREE.Vector3(0.45, 0.75, 0.35).normalize() },
  uMoonDir: { value: new THREE.Vector3(-0.45, 0.6, -0.35).normalize() },
  /** 0 = 白天，1 = 深夜 */
  uNight: { value: 0 },
  /** 晨昏暖色程度 0..1 */
  uDusk: { value: 0 },
  /** 地表潮湿 0..1 */
  uWet: { value: 0 },
  /** 雨势 0..1 */
  uRain: { value: 0 },
  /** 山间云气 0..1 */
  uMist: { value: 0.4 },
  /** 风：xy = 水平方向（世界 x,z 的单位向量），z = 强度 0..1，w = 阵风相位 */
  uWind: { value: new THREE.Vector4(0.8, 0.6, 0.3, 0) },

  /** 五种颜料晕开的中心（世界坐标） */
  uPigCenter: {
    value: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()],
  },
  /** 五种颜料当前晕开的半径（米）。0 = 还没找到。 */
  uPigRadius: { value: [0, 0, 0, 0, 0] },

  /** 高度图（R = 世界高度，米） */
  uHeightTex: { value: null as THREE.Texture | null },
  /** 高度图覆盖的正方形边长（米） */
  uWorldSize: { value: 900 },
  /** 可游玩半径，之外渐渐“留白” */
  uPlayRadius: { value: 420 },
  /** 主湖水面高度，水岸效果用 */
  uLakeLevel: { value: 0 },

  /** 可平铺的噪声图（见 render/textures.ts）：着色器里用 tnoise() / tfbm() 取，比现算便宜得多 */
  uNoiseTex: { value: null as THREE.Texture | null },
  /** 可平铺的笔触图：R 披麻皴、G 斧劈皴、B 点苔、A 飞白。着色器里用 cunStrokes() / planDots() 取 */
  uBrushTex: { value: null as THREE.Texture | null },
  /** 斧劈皴贴图：R 有没有（整组一个等级）、G 浓淡、B 石棱上的苔点。着色器里经 cunInk() 取 */
  uFupiTex: { value: null as THREE.Texture | null },
  /** 近看山石的贴图：挂在石棱下的斧劈侧锋（R 有没有、G 浓淡）、石台边沿的苔点（B）。着色器里经 rockFacets() 取 */
  uRockTex: { value: null as THREE.Texture | null },
  /** 相机的世界坐标 */
  uCamPos: { value: new THREE.Vector3() },
  /** 视角换算：tan(fov/2) / tan(26°)。笔触按“距离 × 这个数”选粗细，镜头拉近拉远时画面上的笔触大小不变 */
  uLodScale: { value: 1 },

  /**
   * 由高度图推出来的“山形图”（见 render/terrainMaps.ts），覆盖范围与 uHeightTex 相同：
   *   A：R 山头程度（0 山脚 … 1 山顶，按各自所属的山体算）、G 青头还是绿头、B 离脊线的距离、A 小尺度的凸凹
   *   B：RG 大形的坡向（平滑过的法线 xz）、B 大尺度的凹凸（谷）、A 离沟线的距离
   */
  uTerrainMapA: { value: null as THREE.Texture | null },
  uTerrainMapB: { value: null as THREE.Texture | null },
  /** 山形图是否可用（0 / 1）。不可用时地形退回到只靠高度、坡度、噪声来画 */
  uTerrainMapOn: { value: 0 },

  /**
   * 镜头淡出挡在它和旅人之间的细东西（亭柱、树干）：xyz = 旅人身上一点（胸口），w = 淡出程度 0..1。
   * 跟随相机（player/camera.ts）每帧写；景物材质（render/materials.ts 的 LB_CAM_FADE）读。
   */
  uCamFade: { value: new THREE.Vector4(0, 0, 0, 0) },
  /**
   * 锁着大块头（墨猪）时把“镜头—旅人”这一段挖宽（0..1，camera.ts 写）。只对带叶的景物
   * （props/leafy.ts 的树、竹，定义了 LB_CAM_WIDE）起作用：叶团不在碰撞体里，细遮挡的射线打不着它，
   * 镜头退进场外的竹林时会整屏是叶子。
   */
  uCamFadeWide: { value: 0 },

  // ── 坐看的延时、打斗的画面 ──
  /**
   * 坐看的延时（env 每帧写）：x = 漂移钟（秒；时间流速为 1 时与 uTime 逐位相同，坐看时跟着流速加快——云气、水纹随它漂），
   * yz = 云影顺风漂过的距离（米，世界 x、z），w = 延时的程度 0..1（时间流速 > 1.5 倍才起；云影、烘云只在这时出现）
   */
  uDrift: { value: new THREE.Vector4(0, 0, 0, 0) },
  /**
   * 接地影（combat-fx 每帧写）：xyz = 脚底，w = 半径（米；0 = 空位）。第 0 个总是主角。
   * 合成时只看前 uShadowCount 个（画质分档：8 或 16）
   */
  uShadows: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) },
  uShadowCount: { value: 0 },
  /** 入画：开打时以这一点为心，25 米外的空气透视加重（前景保住颜色）。uFocusAmt 0..1 */
  uFocus: { value: new THREE.Vector3() },
  uFocusAmt: { value: 0 },
  /** 白描一瞬 0..1：颜色和皴擦退去，只剩勾线和纸（最长 0.2 秒；combat-fx 写） */
  uBaimiao: { value: 0 },
  /** 主角的画法（combat-fx 每帧写，avatar/material 读）：x = 落白 0..1，y = 失形 0..1（1 - 形/上限，平滑过），z = 刚挨打的一跳 0..1 */
  uAvatarFx: { value: new THREE.Vector4() },
  /**
   * 地上的墨迹图（combat-fx 写；见 combatfx/marks.ts）：一张俯视的墨迹浓淡图，覆盖以 uMarkMap.xy 为心、边长 uMarkMap.z 米的正方形
   * （z = 0 时不用）；w = 高度基准（米），图的 b 通道是墨迹的高度（(y - w) / 64 + 0.5）
   */
  uMarkTex: { value: null as THREE.Texture | null },
  uMarkMap: { value: new THREE.Vector4(0, 0, 0, 0) },
}

export type SharedUniforms = typeof U
