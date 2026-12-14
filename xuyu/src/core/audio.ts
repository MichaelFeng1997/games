/** 全部声音都是现场合成的，没有任何音频文件。 */

// 八盏灯对应的五声音阶，越重的灯越低沉
const SCALE = [220, 261.63, 293.66, 329.63, 392, 440, 523.25, 587.33]

interface PluckOpts {
  dur?: number
  gain?: number
  type?: OscillatorType
  when?: number
}

export class Sound {
  private ctx?: AudioContext
  private master!: GainNode
  private echo!: DelayNode
  private padGain?: GainNode
  private padOsc: OscillatorNode[] = []
  muted = false

  /** 浏览器要求由用户手势启动音频 */
  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume()
      return
    }
    const Ctx = window.AudioContext
    if (!Ctx) return
    const ctx = (this.ctx = new Ctx())
    this.master = ctx.createGain()
    this.master.gain.value = this.muted ? 0 : 0.9
    this.master.connect(ctx.destination)
    // 一条带反馈的延迟线，给声音一点空间感
    this.echo = ctx.createDelay(1)
    this.echo.delayTime.value = 0.31
    const fb = ctx.createGain()
    fb.gain.value = 0.38
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 1700
    const wet = ctx.createGain()
    wet.gain.value = 0.34
    this.echo.connect(lp)
    lp.connect(fb)
    fb.connect(this.echo)
    lp.connect(wet)
    wet.connect(this.master)
  }

  setMuted(m: boolean) {
    this.muted = m
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.05)
  }

  pluck(freq: number, { dur = 1.4, gain = 0.11, type = 'triangle', when = 0 }: PluckOpts = {}) {
    const ctx = this.ctx
    if (!ctx) return
    const t = ctx.currentTime + when
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    o.type = type
    o.frequency.value = freq
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    o.connect(g)
    g.connect(this.master)
    g.connect(this.echo)
    o.start(t)
    o.stop(t + dur + 0.05)
  }

  /** 第 i 盏灯（0 是最重的那盏）亮起或熄灭 */
  lamp(i: number, on: boolean) {
    const f = SCALE[i % 8]
    this.pluck(on ? f : f / 2, { gain: on ? 0.12 : 0.05, dur: on ? 1.3 : 0.5 })
  }
  /** 一个字节当作一个和弦 */
  byte(v: number, when = 0, gain = 0.05) {
    for (let i = 0; i < 8; i++) if (v & (128 >> i)) this.pluck(SCALE[i], { gain, dur: 1.1, when: when + i * 0.012 })
  }
  line() {
    this.pluck([110, 130.81, 146.83, 164.81][Math.floor(Math.random() * 4)], { gain: 0.022, dur: 2.2, type: 'sine' })
  }
  ok() {
    ;[392, 523.25, 587.33, 783.99].forEach((f, i) => this.pluck(f, { when: i * 0.09, gain: 0.09, dur: 1.8 }))
  }
  bad() {
    this.pluck(92, { gain: 0.16, dur: 0.5, type: 'sawtooth' })
    this.pluck(87, { gain: 0.12, dur: 0.6, type: 'sine', when: 0.02 })
  }
  tick() {
    this.pluck(1320, { gain: 0.035, dur: 0.12, type: 'sine' })
  }
  hop(k: number) {
    this.pluck(SCALE[k % 8] / 2, { gain: 0.1, dur: 1.6 })
  }
  ping() {
    ;[880, 1174.66].forEach((f, i) => this.pluck(f, { when: i * 0.07, gain: 0.05, dur: 2.4, type: 'sine' }))
  }
  /** 一声闷响：海底的噪声 */
  rumble() {
    const ctx = this.ctx
    if (!ctx) return
    const len = ctx.sampleRate * 0.9
    const buf = ctx.createBuffer(1, len, ctx.sampleRate)
    const d = buf.getChannelData(0)
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.2)
    const src = ctx.createBufferSource()
    src.buffer = buf
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 240
    const g = ctx.createGain()
    g.gain.value = 0.9
    src.connect(lp)
    lp.connect(g)
    g.connect(this.master)
    src.start()
  }

  /** 持续的底色。root 为 null 时淡出。 */
  pad(root: number | null) {
    const ctx = this.ctx
    if (!ctx) return
    const now = ctx.currentTime
    if (!this.padGain) {
      this.padGain = ctx.createGain()
      this.padGain.gain.value = 0
      const lp = ctx.createBiquadFilter()
      lp.type = 'lowpass'
      lp.frequency.value = 520
      this.padGain.connect(lp)
      lp.connect(this.master)
      ;[1, 1.498, 2.004].forEach((_, i) => {
        const o = ctx.createOscillator()
        o.type = i === 2 ? 'sine' : 'triangle'
        o.frequency.value = 110
        o.connect(this.padGain!)
        o.start()
        this.padOsc.push(o)
      })
      // 缓慢的呼吸
      const lfo = ctx.createOscillator()
      const lg = ctx.createGain()
      lfo.frequency.value = 0.07
      lg.gain.value = 120
      lfo.connect(lg)
      lg.connect(lp.frequency)
      lfo.start()
    }
    if (root === null) {
      this.padGain.gain.setTargetAtTime(0, now, 1.2)
      return
    }
    ;[1, 1.498, 2.004].forEach((m, i) => this.padOsc[i].frequency.setTargetAtTime(root * m, now, 1.5))
    this.padGain.gain.setTargetAtTime(0.035, now, 2)
  }
}
