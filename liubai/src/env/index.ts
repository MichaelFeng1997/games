// 环境系统：时间流转、日月方位、天气、风。负责把这些写进共享 uniform。
//
// 时钟：一个昼夜默认 20 分钟，白天约 13 分钟、夜里约 7 分钟（夜里时间走得快些）。
// 太阳离地平线近的时候爬得慢（晨昏的长光多停一会儿）；入夜那一转约一分钟出头。
// 天气：按种子排好的一张时间表（晴 / 风 / 雾 / 雨），每段几分钟，之间慢慢过渡；
// 开局总是先晴后风，不会一上来就下雨；破晓时常起晨雾；雨不会下得太久，雨后多半起雾。
// 风：一个缓缓转向的盛行风（大体从西北吹向东南：设计好的几条滑翔线都是顺风），
// 阵风是一道道横穿山谷的波（树、草、粒子依次摆动），越高越大，林子里低处背风。

import * as THREE from 'three'
import { clamp, damp, mulberry32, smoothstep, TAU } from '../core/math'
import type { Env, Game, System, WeatherKind } from '../core/types'
import { U } from '../render/uniforms'

const DEG = Math.PI / 180

/** 正午太阳的高度 */
const SUN_MAX = 54 * DEG
/** 夜半月亮的高度（月亮走北边的天：从卷首望主峰，月亮正挂在峰顶上） */
const MOON_MAX = 21 * DEG

/** 夜里时间相对白天走多快 */
const NIGHT_RATE = 2.6
/** 太阳贴着地平线时（晨昏）时间走得慢一些：那段光最好看 */
const TWILIGHT_RATE = 0.7

/** 盛行风的基准方向（世界 x,z）：从西北吹向东南 */
const WIND_BASE_ANGLE = Math.atan2(0.72, 0.69)
/** 风力 1 时，高处无遮挡的平均风速（米/秒） */
const WIND_MAX = 3.2
/** 阵风波：波长（米）与推进速度（米/秒） */
const GUST_LEN = 150
const GUST_SPEED = 9

/** 各种天气下的目标：雨势、云气、风力 */
const WEATHER_TARGET: Record<WeatherKind, { rain: number; mist: number; wind: number }> = {
  clear: { rain: 0, mist: 0.36, wind: 0.26 },
  breeze: { rain: 0, mist: 0.22, wind: 0.78 },
  mist: { rain: 0, mist: 0.95, wind: 0.1 },
  rain: { rain: 1, mist: 0.72, wind: 0.55 },
}

/** 时间流速很快时（坐看），天气过渡每帧最多按这么多倍的真实时间走 */
const WEATHER_STEP_CAP = 8
/** 坐看延时的云影漂过的距离在这里折回（米；见 updateDrift） */
const CLOUD_WRAP = 8000

/** 天气时间表的一段 */
interface WeatherSeg {
  kind: WeatherKind
  start: number
  end: number
  /** 这一段的强弱 0.7..1（雨势、雾的浓淡） */
  amt: number
}

/** 各种天气的时长范围（秒，按环境时钟） */
const DURATION: Record<WeatherKind, [number, number]> = {
  clear: [260, 520],
  breeze: [180, 360],
  mist: [150, 300],
  rain: [80, 170],
}

/** 下一段天气的转移概率 */
const NEXT: Record<WeatherKind, [WeatherKind, number][]> = {
  clear: [
    ['breeze', 0.42],
    ['mist', 0.3],
    ['rain', 0.28],
  ],
  breeze: [
    ['clear', 0.5],
    ['rain', 0.3],
    ['mist', 0.2],
  ],
  mist: [
    ['clear', 0.55],
    ['breeze', 0.25],
    ['rain', 0.2],
  ],
  rain: [
    ['mist', 0.6],
    ['clear', 0.4],
  ],
}

/** 一张按种子展开的天气时间表：确定性，按需往后排 */
export class WeatherSchedule {
  readonly segs: WeatherSeg[] = []
  private rng: () => number

  constructor(seed: number) {
    this.rng = mulberry32((seed * 2654435761) ^ 0x5eed)
    // 开局：先晴后风，不会一打开就下雨
    const c = this.span('clear')
    this.segs.push({ kind: 'clear', start: 0, end: c, amt: 1 })
    this.segs.push({ kind: 'breeze', start: c, end: c + this.span('breeze'), amt: 0.85 + 0.15 * this.rng() })
  }

  private span(kind: WeatherKind): number {
    const [a, b] = DURATION[kind]
    return a + (b - a) * this.rng()
  }

  private extend(): void {
    const last = this.segs[this.segs.length - 1]
    const r = this.rng()
    let acc = 0
    let kind: WeatherKind = 'clear'
    for (const [k, p] of NEXT[last.kind]) {
      acc += p
      if (r < acc) {
        kind = k
        break
      }
    }
    this.segs.push({ kind, start: last.end, end: last.end + this.span(kind), amt: 0.7 + 0.3 * this.rng() })
  }

  /** 时刻 t 所在的那一段 */
  at(t: number): WeatherSeg {
    while (this.segs[this.segs.length - 1].end <= t) this.extend()
    // 段数不多（一小时二十来段），倒着找
    for (let i = this.segs.length - 1; i >= 0; i--) if (this.segs[i].start <= t) return this.segs[i]
    return this.segs[0]
  }

  /** t 之后 within 秒内是否会下雨（燕子低飞用） */
  rainWithin(t: number, within: number): boolean {
    this.at(t + within)
    // 倒着找，找到已经过去的段就停（每帧都调，不分配）
    for (let i = this.segs.length - 1; i >= 0; i--) {
      const s = this.segs[i]
      if (s.end < t) break
      if (s.kind === 'rain' && s.start > t && s.start < t + within) return true
    }
    return false
  }

  /** 把 t 之后的时间表丢掉，从 t 起重排（被 setWeather 强行改过之后） */
  restartAt(t: number, kind: WeatherKind, hold: number): void {
    while (this.segs.length && this.segs[this.segs.length - 1].start >= t) this.segs.pop()
    if (this.segs.length) this.segs[this.segs.length - 1].end = t
    this.segs.push({ kind, start: t, end: t + hold, amt: 1 })
  }
}

type Phase = 'dawn' | 'day' | 'dusk' | 'night'

export class EnvImpl implements Env {
  timeOfDay = 0.36
  timeScale = 1
  /** 一个昼夜的现实秒数（白天约占 2/3） */
  dayLength = 20 * 60
  readonly sunDir = new THREE.Vector3()
  readonly moonDir = new THREE.Vector3()
  night = 0
  /** 晨昏暖色 0..1 */
  dusk = 0
  weather: WeatherKind = 'clear'
  rain = 0
  wetness = 0
  mist = 0.36

  /** 环境时钟（秒，跟着 timeScale 走）：天气时间表按它排 */
  clock = 0
  /** 当前的风向（世界 x,z 单位向量）与风力 0..1 */
  readonly windDir = new THREE.Vector2(0.72, 0.69).normalize()
  windStrength = WEATHER_TARGET.clear.wind
  /** 阵风波的相位（米）：沿风向推进的距离 */
  gustPhase = 0
  /** 太阳高度（弧度） */
  sunElev = 0
  /** 晨雾 0..1（破晓时叠在天气之上的一层） */
  dawnMist = 0
  /** 再过一分多钟就要下雨（燕子低飞） */
  rainSoon = false
  /**
   * 坐看的延时：漂移钟比真实时间多走的秒数（时间流速 > 1 时才有）、云影漂过的距离（米）、
   * 延时的程度 0..1。写进 U.uDrift：云气、水纹、云影、烘云随它走（见 render/uniforms.ts）
   */
  driftExtra = 0
  cloudX = 0
  cloudZ = 0
  lapse = 0

  readonly schedule: WeatherSchedule
  private g: Game
  private targetRain = 0
  private targetMist = WEATHER_TARGET.clear.mist
  private targetWind = WEATHER_TARGET.clear.wind
  private phase: Phase | null = null
  private lastTod = -1
  private rateNorm = 1
  private dawnMistDay = -1
  private dawnMistOn = false
  private day = 0
  /** 被 setWeather 强行指定的天气（到点后回到时间表） */
  private forced: { kind: WeatherKind; until: number } | null = null

  constructor(g: Game) {
    this.g = g
    this.schedule = new WeatherSchedule(g.flags?.seed ?? 1)
    // 时钟的归一化：∫ dtod / rate = 1，使一圈正好 dayLength 秒
    let inv = 0
    const N = 2000
    for (let i = 0; i < N; i++) inv += 1 / this.rate((i + 0.5) / N)
    this.rateNorm = inv / N
    this.applySky()
    this.phase = this.phaseOf()
    this.writeUniforms()
  }

  // ───────────────────── 时钟与日月 ─────────────────────

  /** 太阳高度（弧度）：离地平线近时变化慢，晨昏的光停得久一些 */
  static sunElevation(tod: number): number {
    const s = Math.sin((tod - 0.25) * TAU)
    const f = Math.sign(s) * Math.pow(Math.abs(s), 1.35)
    return Math.asin(Math.sin(SUN_MAX) * f)
  }

  /** 时间流速（相对）：白天 1，晨昏 TWILIGHT_RATE，夜里 NIGHT_RATE，按太阳高度平滑过渡 */
  private rate(tod: number): number {
    const e = EnvImpl.sunElevation(tod) / DEG
    const band = smoothstep(11, 4, e) * smoothstep(-19, -13, e)
    const nt = smoothstep(-14, -20, e)
    return (1 - band) * (1 + (NIGHT_RATE - 1) * nt) + band * TWILIGHT_RATE
  }

  /** 环境时钟每秒推进的 timeOfDay */
  todPerSecond(tod = this.timeOfDay): number {
    return (this.rate(tod) * this.rateNorm) / this.dayLength
  }

  private applySky(): void {
    const t = this.timeOfDay
    const e = EnvImpl.sunElevation(t)
    this.sunElev = e
    // 东升（+x）、正午在南（+z）、西落；略偏北升起、偏北落下，晨昏的光斜着扫过山谷
    const a = (t - 0.25) * TAU
    const hx = Math.cos(a)
    const hz = Math.sin(a) * 0.92 - 0.18
    const hl = Math.hypot(hx, hz) || 1
    const ce = Math.cos(e)
    this.sunDir.set((hx / hl) * ce, Math.sin(e), (hz / hl) * ce)
    // 月亮：黄昏从东边升起，夜半挂在北天（主峰上方），破晓沉到西边
    const b = (t - 0.75) * TAU
    const sb = Math.sin(b)
    const me = Math.asin(Math.sin(MOON_MAX) * Math.max(sb, -0.4)) + 0.04
    const mx = Math.cos(b)
    const mz = -Math.max(sb, 0.15) * 0.95
    const ml = Math.hypot(mx, mz) || 1
    const cm = Math.cos(me)
    this.moonDir.set((mx / ml) * cm, Math.sin(me), (mz / ml) * cm)

    // 入夜：太阳落到地平线下 1° 到 15° 之间，绢色沉成磁青、墨线转成金线（约一分钟）
    const ed = e / DEG
    const n = smoothstep(-0.8, -15, ed)
    this.night = n * n * (3 - 2 * n)
    // 晨昏的暖色：日出日落前后一大段，最浓在太阳贴着地平线时；入夜之后随之褪去
    const warm = 1 - smoothstep(0, 16, Math.abs(ed - 1.5))
    this.dusk = warm * warm * (1 - this.night * 0.85)
  }

  private phaseOf(): Phase {
    const ed = this.sunElev / DEG
    if (ed > 9) return 'day'
    if (ed < -13) return 'night'
    return this.timeOfDay < 0.5 ? 'dawn' : 'dusk'
  }

  private checkPhase(): void {
    const p = this.phaseOf()
    if (p !== this.phase) {
      this.phase = p
      this.g.events.emit('env:phase', { phase: p })
    }
  }

  setTime(t: number): void {
    this.timeOfDay = ((t % 1) + 1) % 1
    this.lastTod = this.timeOfDay
    this.applySky()
    this.checkPhase()
    this.writeUniforms()
  }

  // ───────────────────── 天气 ─────────────────────

  setWeather(kind: WeatherKind, immediate = false): void {
    // 强行指定的天气保持五分钟，然后回到时间表（时间表从那时起重排）
    const hold = 300
    this.forced = { kind, until: this.clock + hold }
    this.schedule.restartAt(this.clock, kind, hold)
    this.setTargets(kind, 1)
    if (immediate) {
      this.rain = this.targetRain
      this.mist = this.targetMist
      this.windStrength = this.targetWind
      this.wetness = kind === 'rain' ? 1 : 0
      this.dawnMist = 0
    }
    if (kind !== this.weather) {
      this.weather = kind
      this.g.events.emit('env:weather', { kind })
    }
    this.writeUniforms()
  }

  private setTargets(kind: WeatherKind, amt: number): void {
    const w = WEATHER_TARGET[kind]
    this.targetRain = w.rain * amt
    this.targetMist = kind === 'mist' ? w.mist * (0.85 + 0.15 * amt) : w.mist
    this.targetWind = w.wind * (kind === 'breeze' ? 0.8 + 0.2 * amt : 1)
  }

  private updateWeather(dt: number): void {
    const seg = this.schedule.at(this.clock)
    if (this.forced && this.clock >= this.forced.until) this.forced = null
    let kind = seg.kind
    this.setTargets(kind, seg.amt)

    // 晨雾：破晓时（不下雨的日子）大半会起一层雾，日头高了就散
    if (this.day !== this.dawnMistDay) {
      this.dawnMistDay = this.day
      this.dawnMistOn = mulberry32(this.g.flags.seed * 7919 + this.day * 104729)() < 0.62
    }
    const ed = this.sunElev / DEG
    const morning = this.timeOfDay > 0.12 && this.timeOfDay < 0.5
    const dawnWant =
      this.dawnMistOn && morning && !this.forced && kind !== 'rain' && this.clock > 60
        ? 1 - smoothstep(6, 16, ed) * 1
        : 0
    const dawnT = ed > -14 ? dawnWant : 0
    this.dawnMist = damp(this.dawnMist, dawnT, 0.02, dt)
    this.targetMist = Math.max(this.targetMist, 0.92 * this.dawnMist)
    if (this.dawnMist > 0.5 && (kind === 'clear' || kind === 'breeze')) kind = 'mist'

    // 雨势有一点起伏
    if (seg.kind === 'rain') this.targetRain *= 0.82 + 0.18 * Math.sin(this.clock * 0.05)

    // 慢慢过渡：雨一分来钟下大，雾两分来钟聚散
    this.rain = damp(this.rain, this.targetRain, this.targetRain > this.rain ? 0.045 : 0.035, dt)
    this.mist = damp(this.mist, this.targetMist, 0.022, dt)
    this.windStrength = damp(this.windStrength, this.targetWind, 0.04, dt)
    // 雨里半分钟湿透，雨停后三四分钟才干
    this.wetness = clamp(this.wetness + (this.rain > 0.25 ? (dt * this.rain) / 30 : -dt / 220), 0, 1)
    this.rainSoon = this.schedule.rainWithin(this.clock, 75)

    if (kind !== this.weather) {
      this.weather = kind
      this.g.events.emit('env:weather', { kind })
    }
  }

  // ───────────────────── 风 ─────────────────────

  /** 阵风：0..1，一道道横穿山谷的波（与着色器里的 lbGust 同一个式子） */
  gustAt(x: number, z: number): number {
    const dx = this.windDir.x
    const dz = this.windDir.y
    const along = x * dx + z * dz
    const across = -x * dz + z * dx
    const s = (along - this.gustPhase) / GUST_LEN + 0.35 * Math.sin(across * 0.011 + 1.7) + 0.2 * Math.sin(across * 0.029)
    const w = 0.5 + 0.5 * Math.sin(s * TAU)
    const env = 0.55 + 0.45 * Math.sin(s * TAU * 0.31 + 2.1)
    return smoothstep(0.45, 0.95, w) * env
  }

  windAt(pos: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    const g = this.g
    const ground = g.world.heightAt(pos.x, pos.z)
    const clear = Math.max(0, pos.y - Math.max(ground, g.world.waterLevelAt(pos.x, pos.z)))
    // 越高风越大；贴着地面小一些
    const alt = 0.55 + 0.45 * smoothstep(0, 70, pos.y - U.uLakeLevel.value)
    const near = 0.6 + 0.4 * smoothstep(0.5, 6, clear)
    // 林子里低处背风
    let shelter = 1
    for (const f of g.world.layout.forests) {
      const d = Math.hypot(pos.x - f.center.x, pos.z - f.center.y)
      if (d < f.radius) {
        const inside = smoothstep(f.radius, f.radius * 0.6, d) * f.density
        shelter = Math.min(shelter, 1 - 0.7 * inside * (1 - smoothstep(6, 16, clear)))
      }
    }
    const gust = this.gustAt(pos.x, pos.z)
    const s = this.windStrength * WIND_MAX * (0.55 + 0.8 * gust) * alt * near * shelter
    out.set(this.windDir.x * s, 0, this.windDir.y * s)

    // 上升气流：中心处正好是 strength，边上和顶上渐弱；柱子里有一点点紊动
    const t = g.time
    for (const u of g.world.layout.updrafts) {
      const dy = pos.y - u.pos.y
      if (dy < -2 || dy > u.height) continue
      const d = Math.hypot(pos.x - u.pos.x, pos.z - u.pos.z)
      if (d > u.radius) continue
      const k = smoothstep(u.radius, u.radius * 0.35, d) * smoothstep(u.height, u.height * 0.75, dy)
      const turb = 1 + 0.04 * Math.sin(t * 1.3 + dy * 0.21) * smoothstep(u.radius * 0.2, u.radius * 0.6, d)
      out.y += u.strength * k * turb
      // 柱子边上微微往里卷
      if (d > 0.01) {
        const pull = -0.6 * k * smoothstep(u.radius * 0.4, u.radius, d)
        out.x += ((pos.x - u.pos.x) / d) * pull
        out.z += ((pos.z - u.pos.z) / d) * pull
      }
    }
    return out
  }

  private updateWind(dt: number): void {
    const t = this.clock
    // 风向几分钟一转，始终大体从西北来
    const a = WIND_BASE_ANGLE + 0.5 * Math.sin(t * 0.0042 + 0.7) + 0.22 * Math.sin(t * 0.0113 + 2.3)
    this.windDir.set(Math.cos(a), Math.sin(a))
    // 阵风波往下风推进；风大推得快（隔一大段折回来，免得着色器里的浮点数越来越粗）
    this.gustPhase = (this.gustPhase + dt * GUST_SPEED * (0.6 + 0.6 * this.windStrength)) % (GUST_LEN * 100)
  }

  // ───────────────────── 每帧 ─────────────────────

  update(dt: number): void {
    // 别的模块（读档）可能直接改了 timeOfDay
    if (this.timeOfDay !== this.lastTod) this.setTime(this.timeOfDay)
    const sdt = dt * this.timeScale
    this.clock += sdt
    // 时钟走得很快时分几小步，免得跳过一个时段
    const steps = Math.max(1, Math.ceil((sdt * this.todPerSecond()) / 0.004))
    const h = sdt / steps
    for (let i = 0; i < steps; i++) {
      const next = this.timeOfDay + h * this.todPerSecond()
      if (next >= 1) this.day++
      this.timeOfDay = next % 1
      this.applySky()
      this.checkPhase()
    }
    this.lastTod = this.timeOfDay
    // 天气的过渡（雨势、云气、风、潮湿）最多按八倍速走：坐看时时间快到二十几倍，
    // 天气的时间表照样往前排，但一场雨、一层雾仍要几秒才起、几秒才散，不会“啪”地出现
    this.updateWeather(Math.min(sdt, dt * WEATHER_STEP_CAP))
    this.updateWind(dt)
    this.updateDrift(dt)
    this.writeUniforms()
  }

  /**
   * 坐看的延时：时间走得快时，画面里得一直有东西在动——云气漂、水纹走、云影一块块滑过山野、天上的烘云移过去。
   * 漂移钟平时就是 g.time（逐位相同，不改平时的画面）；流速 > 1 时多走的那部分记在 driftExtra 里，起身后留着（不回跳）。
   * 云影顺着风走（按环境时钟，风大走得快）；绕 8000 米折回一次：云影两层、烘云两层噪声的偏移在 8000 米上都正好是整圈
   * （见 render/composite.glsl.ts），折回时画面不跳。坐看时云影一秒走几十米，一两分钟就折回一次。
   */
  private updateDrift(dt: number): void {
    const ts = Math.max(0, this.timeScale)
    if (ts > 1) this.driftExtra += dt * (ts - 1)
    // （延时时云至少按十六倍走：晨昏那一段时间放慢了，云照样在走）
    const cs = dt * Math.max(ts, 16 * this.lapse) * (1.6 + 2.6 * this.windStrength)
    this.cloudX = (this.cloudX + this.windDir.x * cs) % CLOUD_WRAP
    this.cloudZ = (this.cloudZ + this.windDir.y * cs) % CLOUD_WRAP
    this.lapse = damp(this.lapse, smoothstep(1.5, 9, ts), 1.6, dt)
    if (this.lapse < 1e-4) this.lapse = 0
  }

  private writeUniforms(): void {
    U.uSunDir.value.copy(this.sunDir)
    U.uMoonDir.value.copy(this.moonDir)
    U.uNight.value = this.night
    U.uDusk.value = this.dusk
    U.uRain.value = this.rain
    U.uWet.value = this.wetness
    U.uMist.value = this.mist
    U.uWind.value.set(this.windDir.x, this.windDir.y, this.windStrength, this.gustPhase)
    U.uDrift.value.set((this.g.time ?? 0) + this.driftExtra, this.cloudX, this.cloudZ, this.lapse)
  }
}

export default function createEnv(g: Game): System {
  const env = new EnvImpl(g)
  return {
    name: 'env',
    init() {
      g.env = env
    },
    update(dt) {
      env.update(dt)
    },
  }
}
