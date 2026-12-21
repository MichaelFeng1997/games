// 拟音：脚步、衣袂、攀爬、伞、水、界面上的纸与印。
// 每个声音写成若干“层”（见 layers.ts），旁边的注释说明它在模仿什么、为什么是这些数。
// 同一个名字有若干变体（v），每个变体各自抖动参数，连着触发也不会像机关枪。

import { Biquad, TAU, clamp, fadeEdges, jit, makeRng, normalizePeak, onePoleCoef, rr, type Rng } from './dsp'
import { renderLayers, type Layer } from './layers'

export interface FoleySpec {
  kind: 'foley'
  name: string
  /** 变体序号 */
  v: number
  /** 强度 0..1（脚步：0 = 走，1 = 冲刺；落地：下落速度；等等） */
  p?: number
}

type Recipe = (r: Rng, p: number, v: number) => Layer[]

const J = jit

/** 把若干配方的层错开一段时间后并在一起 */
function shift(layers: Layer[], dt: number, gain = 1): Layer[] {
  return layers.map((l) => ({ ...l, at: (l.at ?? 0) + dt, gain: l.gain * gain }))
}

// ───────────────────────────── 脚步 ─────────────────────────────
// 一步 = 体重落下的低频“闷”+ 鞋底与地面之间的质感。布鞋，不是皮靴：瞬态都偏软。

const stepGrass: Recipe = (r, p) => [
  // 草：几乎没有冲击，只有草叶被压弯、互相摩擦的“沙”——高频、起得慢、一把细碎的颗粒
  { type: 'mode', f: 86 * J(r, 0.12), t60: 0.06, gain: 0.22 + 0.2 * p, drop: 0.4 },
  { type: 'noise', color: 'pink', bp: 2600 * J(r, 0.2), q: 0.7, shape: 'hann', peak: 0.3, dur: 0.15 * J(r, 0.15), gain: 0.5 },
  { type: 'grains', dur: 0.13, count: Math.round(14 + 8 * p), band: [2400, 9000], ms: [2, 7], gain: 0.34, density: 'decay' },
]

const stepEarth: Recipe = (r, p) => [
  // 土路：闷闷的一声，带一点碎土粒被踩实的声音
  { type: 'mode', f: 96 * J(r, 0.12), t60: 0.075, gain: 0.6 + 0.2 * p, drop: 0.5, dropT: 0.02 },
  { type: 'noise', color: 'pink', lp: 950 * J(r, 0.2), shape: 'perc', attack: 0.004, t60: 0.07, dur: 0.12, gain: 0.8 },
  { type: 'grains', dur: 0.09, count: Math.round(8 + 5 * p), band: [900, 3600], ms: [3, 9], gain: 0.3, density: 'decay' },
]

const stepRock: Recipe = (r, p) => [
  // 石头：硬地面不吸收冲击，所以有一个短而亮的“嗒”，后面跟着鞋底很短的一声闷响和一点砂粒
  { type: 'noise', hp: 1500, lp: 7000, shape: 'perc', attack: 0.0008, t60: 0.018 * J(r, 0.2), dur: 0.03, gain: 0.85 + 0.15 * p },
  { type: 'noise', color: 'pink', bp: 650 * J(r, 0.2), q: 1.2, shape: 'perc', attack: 0.002, t60: 0.05, dur: 0.08, gain: 0.7 },
  { type: 'mode', f: 190 * J(r, 0.15), t60: 0.035, gain: 0.35 },
  { type: 'grains', at: 0.012, dur: 0.07, count: Math.round(4 + 4 * r() + 3 * p), band: [2500, 7500], ms: [2, 6], gain: 0.24, density: 'decay' },
]

const stepSand: Recipe = (r, p) => [
  // 沙滩：没有冲击，沙粒让开——一声起得慢、收得也慢的“唰”
  { type: 'noise', bp: 1800 * J(r, 0.2), q: 0.6, shape: 'hann', peak: 0.3, dur: 0.19 * J(r, 0.12), gain: 0.6 },
  { type: 'noise', color: 'pink', lp: 500, shape: 'hann', peak: 0.25, dur: 0.12, gain: 0.3 + 0.15 * p },
  { type: 'grains', dur: 0.17, count: 30, band: [1500, 6000], ms: [1.5, 4], gain: 0.2, density: 'hann' },
]

const stepWood: Recipe = (r, p, v) => {
  // 木板（桥、亭）：板是空的，会“咚”——两三个衰减的共鸣，加鞋底的一点点击声；偶尔吱一声
  const f1 = rr(r, 128, 172)
  const layers: Layer[] = [
    { type: 'noise', hp: 900, lp: 5000, shape: 'perc', attack: 0.001, t60: 0.015, dur: 0.025, gain: 0.5 + 0.2 * p },
    { type: 'mode', f: f1, t60: 0.3 * J(r, 0.2), gain: 0.8 },
    { type: 'mode', f: f1 * rr(r, 2.2, 2.5), t60: 0.16, gain: 0.4 },
    { type: 'mode', f: f1 * rr(r, 4.0, 4.6), t60: 0.05, gain: 0.2 },
    { type: 'noise', color: 'pink', bp: 420, q: 1.5, shape: 'perc', attack: 0.002, t60: 0.06, dur: 0.09, gain: 0.4 },
  ]
  if (v % 4 === 3) layers.push({ type: 'noise', at: 0.03, sweep: [620, 900], q: 12, shape: 'hann', peak: 0.5, dur: 0.13, gain: 1.0 })
  return layers
}

const stepWater: Recipe = (r, p) => [
  // 浅水：脚把水排开又合上——一声由亮转暗的“哗”，底下一个小小的“咚”，几个气泡，溅起的水珠
  { type: 'noise', hp: 900, sweep: [3600 * J(r, 0.15), 1200], q: 0.9, shape: 'perc', attack: 0.006, t60: 0.16, dur: 0.26, gain: 3.2 },
  { type: 'mode', f: 240 * J(r, 0.2), t60: 0.07, gain: 0.4 + 0.2 * p, drop: 0.6, dropT: 0.02 },
  { type: 'bubbles', at: 0.02, dur: 0.2, count: 7, band: [700, 2600], ms: [12, 40], gain: 0.3, density: 'decay' },
  { type: 'grains', dur: 0.2, count: Math.round(12 + 8 * p), band: [3000, 9000], ms: [2, 6], gain: 0.2, density: 'decay' },
]

/** 冲刺：蹬得更重、触地更短、更亮，外加鞋底擦过地面的一下 */
function sprintify(base: Recipe): Recipe {
  return (r, p, v) => {
    const layers = base(r, p, v)
    if (p > 0.5) layers.push({ type: 'noise', at: 0.03, bp: 1300 * J(r, 0.2), q: 0.8, shape: 'hann', peak: 0.4, dur: 0.06, gain: 0.25 })
    return layers
  }
}

// ───────────────────────────── 身体 ─────────────────────────────

const cloth: Recipe = (r) => [
  // 衣袂：宽袖长袍随步子摆一下。布料摩擦是中频的、没有棱角的“窸窣”
  { type: 'noise', color: 'pink', bp: 1400 * J(r, 0.25), q: 0.6, shape: 'hann', peak: rr(r, 0.3, 0.5), dur: rr(r, 0.16, 0.24), gain: 1 },
  { type: 'noise', hp: 3500, shape: 'hann', peak: 0.4, dur: 0.16, gain: 0.1 },
]

const jump: Recipe = (r) => [
  // 起跳：脚蹬地的一擦 + 衣服被带起来的一阵风。不出人声
  { type: 'noise', bp: 900 * J(r, 0.2), q: 0.8, shape: 'perc', attack: 0.01, t60: 0.07, dur: 0.1, gain: 0.6 },
  { type: 'noise', color: 'pink', sweep: [500, 1800 * J(r, 0.15)], q: 0.8, shape: 'hann', peak: 0.6, dur: 0.22, gain: 3.0 },
]

const landBody: Recipe = (r, p) => [
  // 落地时身体的重量：一个往下掉的低频“咚”（越重越低、越长），衣服随后落定
  { type: 'mode', f: (72 - 16 * p) * J(r, 0.08), t60: 0.09 + 0.22 * p, gain: 1, drop: 0.8, dropT: 0.03 },
  { type: 'noise', color: 'brown', lp: 320, shape: 'perc', attack: 0.004, t60: 0.08 + 0.08 * p, dur: 0.14 + 0.1 * p, gain: 0.7 },
  { type: 'noise', at: 0.04, color: 'pink', bp: 1200 * J(r, 0.2), q: 0.6, shape: 'hann', peak: 0.35, dur: 0.15 + 0.16 * p, gain: 0.3 + 0.25 * p },
]

const landInk: Recipe = (r) => [
  // 从高处摔下：不是受伤，是“噗”的一团墨——一口软软的气，一个很低的闷响，墨点四散
  { type: 'mode', f: 55 * J(r, 0.08), t60: 0.22, gain: 1, drop: 1.0, dropT: 0.04 },
  { type: 'noise', color: 'pink', lp: 700, shape: 'hann', peak: 0.15, dur: 0.5, gain: 1 },
  { type: 'noise', sweep: [1800, 400], q: 0.7, shape: 'hann', peak: 0.1, dur: 0.7, gain: 1.6 },
  { type: 'grains', at: 0.03, dur: 0.6, count: 40, band: [600, 4000], ms: [3, 12], gain: 0.18, density: 'decay' },
]

const slideGrit: Recipe = (r) => [
  // 陡坡滑落开始时的一下：碎石被蹬下去
  { type: 'noise', sweep: [900, 2200 * J(r, 0.2)], q: 0.9, shape: 'hann', peak: 0.3, dur: 0.22, gain: 2.4 },
  { type: 'grains', dur: 0.25, count: 16, band: [1200, 5000], ms: [3, 9], gain: 0.4, density: 'decay' },
]

// ───────────────────────────── 攀爬 ─────────────────────────────

const climbHand: Recipe = (r) => [
  // 手掌拍上岩面：比脚步软（手是肉），一点指尖蹭到砂粒的声音
  { type: 'noise', color: 'pink', hp: 150, lp: 1800 * J(r, 0.2), shape: 'perc', attack: 0.003, t60: 0.035, dur: 0.06, gain: 0.8 },
  { type: 'mode', f: 320 * J(r, 0.2), t60: 0.02, gain: 0.2 },
  { type: 'grains', at: 0.005, dur: 0.07, count: Math.round(rr(r, 4, 8)), band: [2000, 6000], ms: [2, 5], gain: 0.3, density: 'decay' },
]

const climbFoot: Recipe = (r) => [
  // 脚尖在岩面上找落点：一下短促的刮擦
  { type: 'noise', sweep: [1200, 2600 * J(r, 0.2)], q: 1, shape: 'hann', peak: 0.4, dur: 0.11 * J(r, 0.2), gain: 2.2 },
  { type: 'grains', dur: 0.1, count: Math.round(rr(r, 6, 10)), band: [1500, 5000], ms: [2, 6], gain: 0.3 },
  { type: 'mode', f: 150 * J(r, 0.2), t60: 0.03, gain: 0.25 },
]

const climbGrab: Recipe = (r, p, v) => [
  // 扑上岩壁：两只手先后拍上去，衣服跟着一响
  ...climbHand(r, p, v),
  ...shift(climbHand(r, p, v), rr(r, 0.03, 0.05), 0.8),
  ...shift(cloth(r, p, v), 0.02, 0.35),
]

const climbLeap: Recipe = (r) => [
  // 向上一蹿：一口短促的吐气（只是气，没有嗓音），脚蹬岩面，衣服一抖
  { type: 'noise', bp: 950 * J(r, 0.1), q: 1.5, shape: 'hann', peak: 0.25, dur: 0.2, gain: 0.9 },
  { type: 'noise', bp: 2400 * J(r, 0.1), q: 2, shape: 'hann', peak: 0.25, dur: 0.18, gain: 0.35 },
  { type: 'noise', at: 0.02, color: 'pink', sweep: [600, 2200], q: 0.8, shape: 'hann', peak: 0.5, dur: 0.18, gain: 2.0 },
  { type: 'grains', dur: 0.08, count: 8, band: [1500, 5000], ms: [2, 6], gain: 0.3, density: 'decay' },
]

const climbSlip: Recipe = (r) => [
  // 力竭脱手：手指从岩面上刮下来（由亮到暗的一长声），半口倒抽的气
  { type: 'noise', sweep: [2800 * J(r, 0.1), 700], q: 1, shape: 'perc', attack: 0.01, t60: 0.22, dur: 0.32, gain: 3.0 },
  { type: 'grains', dur: 0.28, count: 22, band: [1200, 5000], ms: [3, 8], gain: 0.35, density: 'decay' },
  { type: 'noise', at: 0.05, bp: 1100, q: 1.3, shape: 'hann', peak: 0.2, dur: 0.18, gain: 0.5 },
]

const breathIn: Recipe = (r) => [
  // 吸气：气流经过口腔，共鸣由低到高，越吸越紧
  { type: 'noise', sweep: [1300 * J(r, 0.1), 2100 * J(r, 0.1)], q: 1.3, shape: 'hann', peak: 0.6, dur: rr(r, 0.4, 0.5), gain: 2.6 },
  { type: 'noise', hp: 3200, shape: 'hann', peak: 0.6, dur: 0.4, gain: 0.12 },
]

const breathOut: Recipe = (r) => [
  // 呼气：更低、更松，起得快、慢慢泄掉
  { type: 'noise', sweep: [1500 * J(r, 0.1), 800 * J(r, 0.1)], q: 1.1, shape: 'hann', peak: 0.25, dur: rr(r, 0.5, 0.62), gain: 2.4 },
  { type: 'noise', color: 'pink', lp: 600, shape: 'hann', peak: 0.2, dur: 0.4, gain: 0.3 },
]

// ───────────────────────────── 油纸伞 ─────────────────────────────

function ribClick(r: Rng, at: number, gain: number): Layer[] {
  // 竹伞骨：细竹条相碰，干、脆、极短
  const f = rr(r, 1500, 2600)
  return [
    { type: 'mode', at, f, t60: 0.014, gain: gain * 0.5 },
    { type: 'mode', at, f: f * rr(r, 1.6, 1.9), t60: 0.009, gain: gain * 0.3 },
    { type: 'noise', at, hp: 2000, shape: 'perc', attack: 0.0005, t60: 0.004, dur: 0.008, gain: gain * 0.5 },
  ]
}

const umbrellaOpen: Recipe = (r) => [
  // 撑伞：①伞骨依次张开（越来越快的几声竹响）②下巢卡住的一声“嗒”
  // ③刷了桐油的纸面绷紧——它是一张膜，所以有一个带音高下落的“嘭”，上面盖着纸的脆响
  // ④兜住了风：一口低沉的气涌进来再散掉
  ...ribClick(r, 0, 0.5),
  ...ribClick(r, 0.028 * J(r, 0.15), 0.6),
  ...ribClick(r, 0.05 * J(r, 0.1), 0.7),
  ...ribClick(r, 0.066 * J(r, 0.1), 0.8),
  { type: 'mode', at: 0.085, f: 820 * J(r, 0.1), t60: 0.03, gain: 0.8 },
  { type: 'mode', at: 0.085, f: 1730 * J(r, 0.1), t60: 0.02, gain: 0.4 },
  { type: 'mode', at: 0.092, f: 205 * J(r, 0.1), t60: 0.11, gain: 0.9, drop: 0.5, dropT: 0.02 },
  { type: 'mode', at: 0.092, f: 335 * J(r, 0.1), t60: 0.08, gain: 0.5, drop: 0.3, dropT: 0.02 },
  { type: 'noise', at: 0.09, bp: 2600 * J(r, 0.15), q: 0.6, shape: 'perc', attack: 0.002, t60: 0.07, dur: 0.12, gain: 0.8 },
  { type: 'grains', at: 0.09, dur: 0.08, count: 10, band: [3000, 9000], ms: [1.5, 4], gain: 0.3, density: 'decay' },
  { type: 'noise', at: 0.1, color: 'pink', sweep: [300, 720], q: 0.6, shape: 'hann', peak: 0.3, dur: 0.55, gain: 2.2 },
]

const umbrellaClose: Recipe = (r) => [
  // 收伞：纸面塌下来、起皱（越来越密的细碎声），伞骨并拢，最后竹柄“嗒”的一声
  { type: 'grains', dur: 0.26, count: 40, band: [2000, 8000], ms: [2, 6], gain: 0.4, density: 'swell' },
  { type: 'noise', color: 'pink', bp: 1800 * J(r, 0.15), q: 0.6, shape: 'hann', peak: 0.6, dur: 0.3, gain: 0.5 },
  ...ribClick(r, 0.2 * J(r, 0.1), 0.5),
  ...ribClick(r, 0.245 * J(r, 0.1), 0.6),
  { type: 'mode', at: 0.285, f: 700 * J(r, 0.1), t60: 0.035, gain: 0.7 },
  { type: 'mode', at: 0.285, f: 1500 * J(r, 0.1), t60: 0.02, gain: 0.35 },
]

// ───────────────────────────── 水 ─────────────────────────────

const splashSmall: Recipe = (r) => [
  // 蹚进水里：水被排开的一声“哗”，不大
  { type: 'noise', sweep: [2500 * J(r, 0.15), 900], q: 0.8, shape: 'perc', attack: 0.012, t60: 0.25, dur: 0.4, gain: 2.6 },
  { type: 'mode', f: 180 * J(r, 0.15), t60: 0.1, gain: 0.4, drop: 0.5, dropT: 0.03 },
  { type: 'bubbles', at: 0.03, dur: 0.35, count: 14, band: [500, 2200], ms: [15, 50], gain: 0.35, density: 'decay' },
  { type: 'grains', dur: 0.3, count: 16, band: [3000, 9000], ms: [2, 5], gain: 0.15, density: 'decay' },
]

const splashBig: Recipe = (r) => [
  // 掉进水里：身体砸出一个空腔（低而闷的“嘭”），水冠翻起来（宽带、由亮转暗），
  // 一大串气泡往上冒，溅起的水珠过一会儿才落回水面
  { type: 'mode', f: 95 * J(r, 0.1), t60: 0.3, gain: 1, drop: 0.9, dropT: 0.05 },
  { type: 'noise', color: 'brown', lp: 400, shape: 'perc', attack: 0.01, t60: 0.3, dur: 0.5, gain: 0.9 },
  { type: 'noise', hp: 700, sweep: [4500 * J(r, 0.1), 1200], q: 0.6, shape: 'perc', attack: 0.02, t60: 0.5, dur: 0.9, gain: 2.0 },
  { type: 'bubbles', at: 0.08, dur: 1.0, count: 40, band: [300, 1800], ms: [20, 70], gain: 0.4, density: 'decay' },
  { type: 'grains', at: 0.25, dur: 0.9, count: 40, band: [2500, 9000], ms: [2, 6], gain: 0.2, density: 'hann' },
]

const waterExit: Recipe = (r) => [
  // 出水：身上的水哗地泻下来，然后衣角滴滴答答
  { type: 'noise', sweep: [1200, 2800 * J(r, 0.15)], q: 0.8, shape: 'hann', peak: 0.35, dur: 0.4, gain: 2.0 },
  { type: 'noise', at: 0.1, color: 'pink', lp: 1200, shape: 'hann', peak: 0.4, dur: 0.3, gain: 0.3 },
  { type: 'bubbles', at: 0.15, dur: 1.1, count: 12, band: [1200, 3800], ms: [10, 30], gain: 0.3, density: 'decay' },
]

const swimStroke: Recipe = (r) => [
  // 划水：手臂把水往后推——一声慢起的、偏低的“呼啦”，入水处一点小水花和气泡
  { type: 'noise', color: 'pink', sweep: [400, 1300 * J(r, 0.15)], q: 0.7, shape: 'hann', peak: 0.55, dur: 0.5 * J(r, 0.1), gain: 2.6 },
  { type: 'noise', at: 0.02, hp: 1500, shape: 'perc', attack: 0.008, t60: 0.12, dur: 0.18, gain: 0.3 },
  { type: 'bubbles', at: 0.1, dur: 0.4, count: 8, band: [500, 1800], ms: [15, 45], gain: 0.25 },
]

const dropLeaf: Recipe = (r) => [
  // 一滴雨打在叶子或地上：极短的一声“嗒”
  { type: 'noise', bp: 3200 * J(r, 0.3), q: 1.2, shape: 'perc', attack: 0.0006, t60: 0.02, dur: 0.03, gain: 0.9 },
  { type: 'mode', f: rr(r, 900, 1600), t60: 0.015, gain: 0.3 },
]

const dropWater: Recipe = (r) => [
  // 一滴雨落进水里：水面合拢时卷进一个小气泡，“叮”的一声，音高往上滑
  { type: 'noise', hp: 4000, shape: 'perc', attack: 0.0005, t60: 0.004, dur: 0.008, gain: 0.3 },
  { type: 'bubbles', at: 0.004, dur: 0.012, count: 1 + (r() < 0.35 ? 1 : 0), band: [1300, 2800], ms: [18, 36], gain: 1, rise: 0.35 },
]

// ───────────────────────────── 界面：竹、石、纸、印 ─────────────────────────────

const tickStone: Recipe = (r) => [
  // 提示出现：两粒小石子相碰（这里有矿）
  { type: 'mode', f: 2450 * J(r, 0.06), t60: 0.045, gain: 0.8 },
  { type: 'mode', f: 4130 * J(r, 0.06), t60: 0.03, gain: 0.5 },
  { type: 'mode', f: 6200 * J(r, 0.06), t60: 0.02, gain: 0.25 },
  { type: 'noise', hp: 3000, shape: 'perc', attack: 0.0004, t60: 0.003, dur: 0.006, gain: 0.5 },
]

const uiTick: Recipe = (r) => [
  // 竹简轻轻一碰：界面里最小的声音
  { type: 'mode', f: 1250 * J(r, 0.05), t60: 0.02, gain: 0.8 },
  { type: 'mode', f: 2900 * J(r, 0.05), t60: 0.012, gain: 0.4 },
  { type: 'noise', hp: 2000, shape: 'perc', attack: 0.0004, t60: 0.004, dur: 0.008, gain: 0.5 },
]

const uiConfirm: Recipe = (r) => [
  // 确认：玉佩轻轻一叩——有一点音高（D6），比“嗒”多一分肯定
  { type: 'noise', hp: 2500, shape: 'perc', attack: 0.0004, t60: 0.004, dur: 0.008, gain: 0.4 },
  { type: 'mode', f: 1174.7 * J(r, 0.004), t60: 0.17, gain: 0.7 },
  { type: 'mode', f: 2349.3 * 1.004, t60: 0.1, gain: 0.22 },
  { type: 'mode', f: 3540 * J(r, 0.01), t60: 0.05, gain: 0.1 },
]

const uiBack: Recipe = (r) => [
  // 返回：低一些、钝一些的一下（木）
  { type: 'mode', f: 587 * J(r, 0.02), t60: 0.08, gain: 0.8 },
  { type: 'mode', f: 1390 * J(r, 0.03), t60: 0.03, gain: 0.25 },
  { type: 'noise', color: 'pink', lp: 1800, shape: 'perc', attack: 0.001, t60: 0.02, dur: 0.03, gain: 0.4 },
]

const uiPaper: Recipe = (r) => [
  // 一张纸被挪动
  { type: 'noise', color: 'pink', bp: 2200 * J(r, 0.2), q: 0.5, shape: 'hann', peak: 0.35, dur: 0.22 * J(r, 0.15), gain: 0.7 },
  { type: 'grains', dur: 0.2, count: 12, band: [2500, 8000], ms: [1.5, 5], gain: 0.3, density: 'hann' },
]

const scrollOpen: Recipe = (r) => [
  // 展卷：纸从卷轴上一路松开（由暗到亮的长摩擦，满是细碎的褶皱声），最后轴头落在案上
  { type: 'noise', color: 'pink', sweep: [900, 2600 * J(r, 0.1)], q: 0.5, shape: 'hann', peak: 0.45, dur: 0.7, gain: 1.6 },
  { type: 'grains', dur: 0.65, count: 45, band: [2000, 9000], ms: [1.5, 5], gain: 0.28 },
  { type: 'mode', at: 0.66, f: 310 * J(r, 0.08), t60: 0.06, gain: 0.5 },
  { type: 'mode', at: 0.66, f: 760 * J(r, 0.08), t60: 0.04, gain: 0.3 },
]

const scrollClose: Recipe = (r) => [
  // 收卷：反过来——由亮到暗，越卷越紧，最后两根轴碰在一起
  { type: 'noise', color: 'pink', sweep: [2600 * J(r, 0.1), 900], q: 0.5, shape: 'hann', peak: 0.4, dur: 0.6, gain: 1.6 },
  { type: 'grains', dur: 0.55, count: 40, band: [2000, 9000], ms: [1.5, 5], gain: 0.28, density: 'swell' },
  { type: 'mode', at: 0.57, f: 420 * J(r, 0.08), t60: 0.05, gain: 0.55 },
  { type: 'mode', at: 0.57, f: 1050 * J(r, 0.08), t60: 0.03, gain: 0.3 },
]

const seal: Recipe = (r) => [
  // 钤印：石印按在垫着毡子的纸上——一声沉而软的“笃”（案面的低频 + 印石自身一点点闷响），
  // 过一会儿提起，朱砂印泥黏了一下才松开
  { type: 'mode', f: 120 * J(r, 0.06), t60: 0.13, gain: 1, drop: 0.4, dropT: 0.02 },
  { type: 'mode', f: 205 * J(r, 0.06), t60: 0.07, gain: 0.45 },
  { type: 'noise', color: 'pink', lp: 1100, shape: 'perc', attack: 0.003, t60: 0.04, dur: 0.07, gain: 0.55 },
  { type: 'mode', f: 480 * J(r, 0.08), t60: 0.035, gain: 0.25 },
  { type: 'noise', at: 0.32, sweep: [1400, 3000], q: 2, shape: 'hann', peak: 0.7, dur: 0.07, gain: 0.2 },
  { type: 'mode', at: 0.385, f: 1900 * J(r, 0.1), t60: 0.008, gain: 0.05 },
]

const brush: Recipe = (r) => [
  // 落笔：笔锋按下去（很软的一触），拖过绢面（长长的、越来越干的摩擦），收笔处飞白——断续的细粒
  { type: 'mode', f: 190 * J(r, 0.1), t60: 0.03, gain: 0.15 },
  { type: 'noise', color: 'pink', sweep: [1300, 2800 * J(r, 0.1)], q: 0.5, shape: 'hann', peak: 0.18, dur: 0.65 * J(r, 0.1), gain: 1.8 },
  { type: 'noise', hp: 4500, shape: 'hann', peak: 0.2, dur: 0.6, gain: 0.12 },
  { type: 'grains', at: 0.33, dur: 0.3, count: 22, band: [2500, 7000], ms: [3, 9], gain: 0.18, density: 'decay' },
]

const inkDrop: Recipe = (r) => [
  // 一滴墨落在纸上：比水滴闷，没有气泡
  { type: 'mode', f: 260 * J(r, 0.15), t60: 0.04, gain: 0.7, drop: 0.5, dropT: 0.01 },
  { type: 'noise', color: 'pink', lp: 2200, shape: 'perc', attack: 0.001, t60: 0.025, dur: 0.04, gain: 0.5 },
]

// ───────────────────────────── 目录 ─────────────────────────────

const RECIPES: Record<string, Recipe> = {
  'step.grass': sprintify(stepGrass),
  'step.earth': sprintify(stepEarth),
  'step.rock': sprintify(stepRock),
  'step.sand': sprintify(stepSand),
  'step.wood': sprintify(stepWood),
  'step.water': stepWater,
  cloth,
  jump,
  'land.body': landBody,
  'land.ink': landInk,
  'slide.grit': slideGrit,
  'climb.hand': climbHand,
  'climb.foot': climbFoot,
  'climb.grab': climbGrab,
  'climb.leap': climbLeap,
  'climb.slip': climbSlip,
  'breath.in': breathIn,
  'breath.out': breathOut,
  'umbrella.open': umbrellaOpen,
  'umbrella.close': umbrellaClose,
  'splash.small': splashSmall,
  'splash.big': splashBig,
  'water.exit': waterExit,
  'swim.stroke': swimStroke,
  'drop.leaf': dropLeaf,
  'drop.water': dropWater,
  'tick.stone': tickStone,
  'ui.tick': uiTick,
  'ui.confirm': uiConfirm,
  'ui.back': uiBack,
  'ui.paper': uiPaper,
  'scroll.open': scrollOpen,
  'scroll.close': scrollClose,
  seal,
  brush,
  'ink.drop': inkDrop,
}

export const FOLEY_NAMES: readonly string[] = Object.keys(RECIPES)

function hashName(name: string): number {
  let h = 2166136261
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619)
  return h >>> 0
}

export function renderFoley(s: FoleySpec, sr: number): Float32Array[] {
  const recipe = RECIPES[s.name]
  if (!recipe) return [new Float32Array(8)]
  const p = clamp(s.p ?? 0, 0, 1)
  const r = makeRng(hashName(s.name) + s.v * 7919 + Math.round(p * 16) * 104729)
  const out = renderLayers(recipe(r, p, s.v), sr, r)
  Biquad.hp(sr, 40, 0.7).run(out)
  fadeEdges(out, sr, 0.0004, 0.012)
  return normalizePeak([out])
}

// ───────────────────────────── 研色 ─────────────────────────────

export interface GrindSpec {
  kind: 'grind'
  /** 颜料序号 0..4：每种矿石的颗粒略有不同 */
  pigment: number
  seed: number
}

/**
 * 研色：研杵压着矿石颗粒在砚面上打圈，约两秒三圈。
 * 物理上：摩擦声的强度跟着杵的线速度走；杵走的是圆，方向一直在变，所以音色每圈起伏一次；
 * 颗粒被压碎时各自“咯”一下，激起石头自己的几个高频共鸣。
 * 最要紧的一点：颗粒越研越细——开头粗粝、一粒一粒听得清，结尾只剩均匀细滑的沙沙声。
 * 这个变化本身就是“颜料研好了”。
 * 立体声：声像跟着杵的位置左右轻轻摆。
 */
export function renderGrind(s: GrindSpec, sr: number): Float32Array[] {
  const r = makeRng(s.seed + s.pigment * 131)
  const dur = 2.3
  const n = Math.floor(dur * sr)
  const L = new Float32Array(n)
  const R = new Float32Array(n)
  const mono = new Float32Array(n)

  const tint = 1 + (s.pigment - 2) * 0.06 // 矿石的硬度：略微改变沙沙声的亮度
  const hissA = new Biquad()
  const hissQ = 0.9
  const rumble = Biquad.bp(sr, 170, 0.8)
  const brownA = onePoleCoef(sr, 400)
  let br = 0
  // 石头自身的三个共鸣（颗粒被压碎时激起）
  const modes = [
    Biquad.bp(sr, 1150 * J(r, 0.05), 18),
    Biquad.bp(sr, 2380 * J(r, 0.05), 22),
    Biquad.bp(sr, 3900 * J(r, 0.05) * tint, 24),
  ]
  const phi = r() * TAU
  let theta = 0
  const speedSmooth = onePoleCoef(sr, 6)
  let speed = 0
  const theta_ = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / sr
    // 转速：起手 0.3 秒加到每秒约 1.5 圈，最后 0.5 秒慢下来停住
    const target = t < dur - 0.5 ? 1 : 0
    speed += speedSmooth * (target - speed)
    const sp = speed * Math.min(1, t / 0.12)
    theta += (TAU * 1.5 * sp) / sr
    theta_[i] = theta
    const prog = t / dur // 研磨的进度：0 粗 → 1 细
    // 压力沿圆周起伏
    const press = sp * (1 + 0.28 * Math.sin(theta + phi))

    // ① 摩擦的沙沙声：中心频率随方向变化，并随着颗粒变细整体变亮
    if ((i & 31) === 0) hissA.setBp(sr, 2300 * tint * (1 + 0.5 * prog) * (1 + 0.22 * Math.sin(theta)), hissQ)
    const w = r() * 2 - 1
    const hiss = hissA.tick(w) * press * (0.45 + 0.75 * prog)
    // ② 石头的分量：低频的隆隆
    br += brownA * (w - br)
    const low = rumble.tick(br) * press * 5 * (1 - 0.3 * prog)
    // ③ 颗粒：开头每秒几十粒、每粒都重；越研越密、越轻
    let grit = 0
    const rate = (40 + 260 * prog) * sp
    if (r() < rate / sr) {
      const a = (r() * 2 - 1) * (1.7 - 1.5 * Math.sqrt(prog)) * (0.4 + 0.6 * r())
      grit = a * 28
    }
    let crunch = 0
    for (const m of modes) crunch += m.tick(grit)
    mono[i] = hiss * 1.1 + low + crunch * 0.5
  }
  // 研杵落在砚上的一声，以及最后提起来的一点
  const clack = renderLayers(
    [
      { type: 'mode', f: 900 * J(r, 0.05), t60: 0.03, gain: 0.5 },
      { type: 'mode', f: 2100 * J(r, 0.05), t60: 0.02, gain: 0.35 },
      { type: 'noise', hp: 1500, shape: 'perc', attack: 0.0006, t60: 0.01, dur: 0.02, gain: 0.5 },
      { type: 'mode', at: dur - 0.08, f: 1300 * J(r, 0.05), t60: 0.02, gain: 0.12 },
    ],
    sr,
    r,
    dur,
  )
  let peak = 1e-9
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(mono[i]))
  for (let i = 0; i < n; i++) {
    const x = (mono[i] / peak) * 0.8 + clack[i] * 0.5
    const pan = 0.32 * Math.sin(theta_[i])
    const a = ((pan + 1) * Math.PI) / 4
    L[i] = x * Math.cos(a) * Math.SQRT2
    R[i] = x * Math.sin(a) * Math.SQRT2
  }
  for (const c of [L, R]) {
    Biquad.hp(sr, 70, 0.7).run(c)
    fadeEdges(c, sr, 0.001, 0.06)
  }
  return normalizePeak([L, R])
}
