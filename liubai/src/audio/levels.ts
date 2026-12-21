// 混音设计：所有电平集中在这里，单位 dB。
//
// 约定（由合成端保证，tools/audio-render.mjs 逐项检查）：
//   · 一次性的短音，缓冲峰值归一到 0 dBFS —— 所以这里写的数就是它播出来的峰值电平；
//   · 持续的声音（循环、箫、晕色的底），缓冲均方根归一到 -20 dBFS —— 这里写的是相对那个参考的偏移，
//     例如 -12 表示播出来均方根约 -32 dBFS。
//
// 总的层次（越往下越响）：
//   环境的床（风、水、虫）      均方根 -45 … -30 dBFS      要“在”，但不占注意力
//   脚步、衣袂、界面             峰值   -30 … -18 dBFS      贴身、干、小
//   落地、伞、水花               峰值   -20 … -10 dBFS
//   琴、箫                       峰值   -20 … -13 dBFS      偶尔出现，出现时要听得清
//   晕色                         峰值   -12 … -7  dBFS      全作最响的时刻，泥金最高
// 叠加后的常态峰值约 -6 dBFS；总线上的限幅器阈值 -6 dB，只有叠得很满时才动。
//
// 上面是各声音“自己”的电平；四条母线再各加一个总的修正（BUS）。修正是按整段场景实测出来的
// （tools/audio-render.mjs 的 scene 分组）。后来把环境的床抬高了约 5 dB、音效跟着抬了 3.5 dB，目标——整段积分响度：
//   平常 ≈ -26 … -23 LUFS；正午站着不动 ≈ -28（全谷最静）；瀑布底下 ≈ -22（全谷最响的地方）；
//   晕色 ≈ -21 … -19（全作最响的时刻）；音乐比环境的床（瞬时响度的中位）高 6–8 LU，而不是原先的 14；
//   脚步每一下比环境的床高三四个 LU，听得清又不抢（溪边、瀑布底下除外：本来就该被水声盖住）。
// 真峰值不超过 -1 dBTP。

export const dB = (v: number): number => Math.pow(10, v / 20)

/** 四条母线的修正（dB） */
export const BUS = { amb: 8, sfx: 10.5, mus: 3.5, wash: 2, ui: 7 }

/** 让路：音乐响时环境退一点，晕色时环境与音乐都退（dB） */
export const DUCK = { ambUnderMusic: -3, ambUnderWash: -7 }

/** 环境循环：相对 -20 dBFS 均方根的偏移（满强度时） */
export const AMB = {
  windLow: -13,
  windRush: -2,
  windMoan: -14,
  lap: -15,
  fallRumble: -15,
  fallRoar: -17,
  stream: -13,
  // 雨：亮而密的声音按 K 计权听起来比它的均方根响得多，一场大雨不该盖过一切
  rainHiss: -26,
  rainDrops: -28,
  rainWater: -21,
  pine: -10,
  /** 蟋蟀、蛙的缓冲峰值是 -6 dBFS，这里是再往下的量 */
  cricket: -30,
  frog: -27,
  slide: -6,
  flutter: -8,
  /** 鸟：峰值 */
  bird: -27,
  /** 近处的雨点：峰值 */
  drop: -27,
  /** 晨钟暮鼓：峰值（很远） */
  bell: -22,
  drum: -20,

  // ── 录音的床：文件的均方根都是 -20 dBFS，这里与合成的一样是相对它的偏移 ──
  lake: -15,
  streamRec: -14,
  brook: -17,
  cascade: -12,
  fallFar: -17,
  fallNear: -15,
  rainWaterRec: -21,
  rainUmbrella: -14,
  windGrass: -17,
  windGust: -18,
  pineRec: -11,
  insects: -27,
  cricketRec: -29,
  insectHigh: -33,
  frogRec: -25,
  frogs: -26,
  flutterRec: -8,
  /** 录音的一次性声音：峰值（精灵里每个名字 -1 dBFS，回放补回） */
  birdRec: -27,
  owlRec: -31,
  craneNear: -26,
  craneFar: -30,
  bellRec: -28,
  drumRec: -20,
}

/**
 * 音效：峰值。播出来还要加 BUS.sfx（+7）——那是为了让贴身的声音（脚步、落地）浮在床上；
 * 所以界面上的、带音高的一次性声音（钟、泛音）在这里写得低一些，免得比音乐还响。
 */
export const SFX = {
  step: -23,
  stepSprint: -19,
  stepClimb: -23.5,
  cloth: -34,
  jump: -25,
  landLight: -22,
  landHeavy: -20,
  landInk: -19,
  grab: -21,
  leap: -20,
  slip: -16,
  breath: -27,
  umbrellaOpen: -19,
  umbrellaClose: -22,
  splashSmall: -19,
  splashBig: -16,
  waterExit: -22,
  swim: -23,
  slideGrit: -20,
  stone: -24,
  scroll: -24,
  respawn: -24,
  /** 界面：play('ui.tick') 等 */
  uiTick: -28,
  uiConfirm: -24,
  uiPaper: -26,
  seal: -19,
  brush: -24,
  chime: -24,
  harmonic: -23,
  /** 录音的物件声（只有录音）：按响度与 chime 相当来定 */
  bellSmall: -21.6,
  bowl: -17.3,
  muyu: -16.3,
}

/**
 * 录音替换合成音效时的电平修正（dB）。录音和合成都按“峰值”放（录音精灵里每个名字峰值 -1 dBFS，回放补回 1 dB），
 * 可同样的峰值，两者的响度（K 计权最响的 100 ms）差好几 dB：这里按 tools/assets/audio 的报告与合成版的实测补齐，
 * 让换成录音之后，同一个 SFX 电平听起来一样响。脚步的六种地面已经在这里配平（合成的另有 STEP_TRIM）。
 */
export const REC_SFX = {
  step: { grass: -0.5, earth: 0.9, sand: 4.2, wood: 4.6, rock: 2.9, water: -0.8 },
  /** 冲刺：同样的切片，快一点、响 2 dB */
  sprint: 2,
  /** 石头：录音（硬底鞋踩石阶）退后 5 dB 垫在合成的下面 */
  rockBlend: -5,
  stepWet: -1,
  cloth: 4.6,
  jump: 5.1,
  landGrass: 1.9,
  landWood: 1.5,
  splashSmall: 2.7,
  splashBig: 1.1,
  waterExit: 5,
  scrollOpen: 6.8,
  scrollClose: 7.5,
  chime: 1.4,
  bellSmall: 0,
  bowl: 0,
  muyu: 0,
}

/** 音乐：琴是峰值；箫是相对 -20 dBFS 均方根的偏移 */
export const MUS = {
  guqin: -15,
  guqinHarm: -17,
  xiao: -5,
  /** 送进“空屋子”的量（线性） */
  roomGuqin: 0.2,
  roomXiao: 0.32,
  /** 晕色时音乐压到多少 */
  duck: -18,
}

/** 晕色 */
export const WASH = {
  grind: -9.5,
  /** 底：相对 -20 dBFS 均方根（指铺满那一刻） */
  pad: -3,
  padGold: -1,
  /** 前景乐器的峰值 */
  voice: -13,
  voiceGold: -12,
  room: 0.38,
}

/** 混响返回之外，各类声音送山谷混响的量（线性） */
export const SEND = {
  bird: 0.5,
  bell: 1.1,
  drum: 0.9,
  land: 0.08,
  umbrella: 0.12,
  splash: 0.12,
}
