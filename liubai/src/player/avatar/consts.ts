// 旅人的尺寸、关节编号、部位编号。造型、骨架、动画、布料都从这里取数，保证彼此对得上。
//
// 坐标：模型本地空间，脚底为原点，面朝 -Z，+X 是旅人的右手边，单位米。
// 造型是宋人山水里的点景人物：斗笠大、头大、腿短，约四头半身。

/** 关节编号（也是着色器里骨骼矩阵数组的下标） */
export const J = {
  /** 身体坐标系：整个人的倾斜、贴壁、俯身都加在这里 */
  BODY: 0,
  HIPS: 1,
  SPINE: 2,
  CHEST: 3,
  NECK: 4,
  HEAD: 5,
  HAT: 6,
  ARM_L: 7,
  FORE_L: 8,
  HAND_L: 9,
  ARM_R: 10,
  FORE_R: 11,
  HAND_R: 12,
  THIGH_L: 13,
  SHIN_L: 14,
  FOOT_L: 15,
  THIGH_R: 16,
  SHIN_R: 17,
  FOOT_R: 18,
  GOURD: 19,
  /** 永远是单位矩阵：布料等已经在模型空间里算好位置的顶点绑在这里 */
  IDENT: 20,
  COUNT: 21,
} as const

/** 身体各处的尺寸（静止站姿） */
export const DIM = {
  hipsY: 0.65,
  spineY: 0.8,
  chestY: 0.95,
  neckY: 1.165,
  headPivotY: 1.23,
  headCenterY: 1.36,
  headRx: 0.148,
  headRy: 0.16,
  headRz: 0.152,
  hatPivotY: 1.47,
  /** 斗笠檐口半径 */
  hatR: 0.4,
  /** 檐口相对斗笠关节的高度 */
  hatRimY: -0.045,
  /** 笠尖相对斗笠关节的高度 */
  hatTopY: 0.2,

  shoulderX: 0.16,
  shoulderY: 1.115,
  upperArm: 0.23,
  foreArm: 0.21,
  /** 腕到掌心 */
  palm: 0.045,
  /** 静止时手臂外展的角度 */
  armRest: 0.21,

  hipX: 0.082,
  hipJointY: 0.6,
  thigh: 0.275,
  shin: 0.255,
  ankleY: 0.07,

  /** 袍摆下沿（静止时） */
  hemY: 0.27,
  waistY: 0.8,
} as const

/** 部位：决定怎么上色（见 material.ts 的片元着色器） */
export const PART = {
  ROBE_TORSO: 0,
  ROBE_SLEEVE: 1,
  ROBE_PANEL: 2,
  SKIN: 3,
  HAIR: 4,
  HAT: 5,
  SASH: 6,
  TROUSERS: 7,
  SHOE: 8,
  GOURD: 9,
  RIBBON: 10,
  SASH_TAIL: 11,
  BEAD: 12,
  HAT_UNDER: 13,
  /** 中衣的窄袖：大袖滑落时露出来的小臂 */
  INNER: 14,
} as const

/** 勾线分组：不同组之间会勾出一道墨线。只给有意义的地方分组，免得画成一团乱线。 */
export const GROUP = {
  ROBE_FRONT: 0,
  ROBE_BACK: 1,
  SLEEVE_L: 2,
  SLEEVE_R: 3,
  HAT: 4,
  SKIN: 5,
  SASH: 6,
  LEG_L: 7,
  LEG_R: 8,
  GOURD: 9,
  THIN: 10,
  UMBRELLA: 11,
} as const

/** 轮廓分组号的起点：材质规定 1..200 给布景用，旅人用 224 起的 16 个号 */
export const ID_BASE = 224
export const ID_SPAN = 16
