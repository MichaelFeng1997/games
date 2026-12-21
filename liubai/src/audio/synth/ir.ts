// 混响的脉冲响应，同样是算出来的。两个空间：
//   room    一间空屋子：琴与箫所在的地方。木地板、纸窗，余响一秒出头，高频半秒就没了——
//           “有一点干”，听得见房间，但不拖泥带水。
//   valley  山谷：晨钟、暮鼓、远处的鸟。室外没有四壁，直达声之后先是很稀的几次回声
//           （对面的崖壁，零点几秒之后），然后才是又长又暗的尾巴；高频被空气吃掉。
// 做法：三个频段的噪声各按自己的时间常数指数衰减（低频留得久，高频走得快），
// 前面加几个离散的早期反射。
// 左右：右声道是左声道过一串全通滤波器。全通只改相位、不改幅度，所以左右的频率响应一模一样，
// 而波形互不相关，照样是宽的。原先左右各用独立的噪声：在某一个音高上，两边的增益可以差上十几 dB，
// 一个长音（箫）进了混响就会被“推”到一边——破晓湖边那一句徵调整体偏右 3 dB，就是这么来的。
// 能量归一：整个响应的平方和 = 1，这样湿声的电平只由发送量决定，可以预测。

import { Biquad, makeRng, rr, type Rng } from './dsp'

export interface IrSpec {
  kind: 'ir'
  name: 'room' | 'valley'
}

interface IrShape {
  dur: number
  predelay: number
  /** 低、中、高三个频段的余响时间 */
  t60: [number, number, number]
  /** 三个频段的相对量 */
  mix: [number, number, number]
  /** 扩散尾巴建立起来需要的时间 */
  build: number
  /** 早期反射：[时间, 幅度] */
  taps: [number, number][]
  tapLp: number
}

const SHAPES: Record<IrSpec['name'], IrShape> = {
  room: {
    dur: 1.5,
    predelay: 0.008,
    t60: [1.25, 1.05, 0.5],
    mix: [0.8, 1, 0.5],
    build: 0.03,
    taps: [
      [0.011, 0.5],
      [0.017, 0.42],
      [0.023, 0.36],
      [0.031, 0.3],
      [0.042, 0.22],
      [0.057, 0.16],
    ],
    tapLp: 6000,
  },
  valley: {
    dur: 3.6,
    predelay: 0.04,
    t60: [3.4, 2.5, 0.8],
    mix: [1, 0.7, 0.18],
    build: 0.35,
    taps: [
      [0.42, 0.5],
      [0.71, 0.32],
      [1.13, 0.2],
      [1.62, 0.1],
    ],
    tapLp: 1800,
  },
}

function channel(sr: number, sh: IrShape, r: Rng, side: number): Float32Array {
  const n = Math.floor(sh.dur * sr)
  const out = new Float32Array(n)
  const pre = Math.floor(sh.predelay * sr)
  const bands: [Biquad[], number, number][] = [
    [[Biquad.lp(sr, 400)], sh.t60[0], sh.mix[0]],
    [[Biquad.hp(sr, 400), Biquad.lp(sr, 3000)], sh.t60[1], sh.mix[1]],
    [[Biquad.hp(sr, 3000)], sh.t60[2], sh.mix[2]],
  ]
  const tmp = new Float32Array(n)
  for (const [filters, t60, mix] of bands) {
    for (let i = 0; i < n; i++) tmp[i] = r() * 2 - 1
    for (const f of filters) f.run(tmp)
    const d = Math.pow(10, -3 / (t60 * sr))
    let e = mix
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / sr
      const build = t < sh.build ? (t / sh.build) ** 2 : 1
      out[i] += tmp[i] * e * build
      e *= d
    }
  }
  // 早期反射：每一次都是一小团被墙面滤过的能量，左右略有先后
  const lp = new Biquad()
  for (let k = 0; k < sh.taps.length; k++) {
    const [t, a] = sh.taps[k]
    const at = Math.floor((t * (1 + side * 0.06 * (k % 2 === 0 ? 1 : -1)) + rr(r, 0, 0.001)) * sr)
    const len = Math.floor(0.004 * sr)
    lp.setLp(sr, sh.tapLp, 0.7)
    lp.z1 = 0
    lp.z2 = 0
    for (let i = 0; i < len && at + i < n; i++) {
      const e = Math.sin((Math.PI * i) / len)
      out[at + i] += lp.tick(r() * 2 - 1) * e * a * 6
    }
  }
  // 尾部收到零
  const fade = Math.floor(0.15 * sr)
  for (let i = 0; i < fade; i++) out[n - 1 - i] *= i / fade
  return out
}

/** 一串施罗德全通（各级延时互质，几毫秒到三十毫秒）：幅度不变，相位打散 */
function decorrelate(x: Float32Array, sr: number): Float32Array {
  let y = x
  for (const [ms, g] of [
    [4.3, 0.6],
    [7.1, -0.55],
    [11.3, 0.5],
    [17.9, -0.5],
    [27.7, 0.45],
  ] as const) {
    const d = Math.max(1, Math.round((ms / 1000) * sr))
    const out = new Float32Array(y.length)
    for (let i = 0; i < y.length; i++) {
      const xd = i >= d ? y[i - d] : 0
      const yd = i >= d ? out[i - d] : 0
      out[i] = -g * y[i] + xd + g * yd
    }
    y = out
  }
  return y
}

export function renderIr(s: IrSpec, sr: number): Float32Array[] {
  const sh = SHAPES[s.name]
  const r = makeRng(s.name === 'room' ? 4127 : 9311)
  const L = channel(sr, sh, r, -1)
  const R = decorrelate(L, sr)
  // 全通的尾巴比原来长出一点：与左声道同样收到零
  const fade = Math.floor(0.15 * sr)
  for (let i = 0; i < fade; i++) R[R.length - 1 - i] *= i / fade
  let e = 0
  for (let i = 0; i < L.length; i++) e += (L[i] * L[i] + R[i] * R[i]) / 2
  const g = 1 / Math.sqrt(e)
  for (let i = 0; i < L.length; i++) {
    L[i] *= g
    R[i] *= g
  }
  return [L, R]
}
