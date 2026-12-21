// PoseClip：招式动画的关键帧。把 rig 参数（胯、脊、胸、头的角度）和 IK 目标（手、脚、笔尖朝向、伞）按时间插值。
//
// 数据是 JSON（src/player/avatar/clips/*.json，posekit 摆出来、存回去），一招一个文件，文件名 = 招的 id。
// 坐标一律是模型空间：脚底为原点，面朝 -Z，+X 是旅人的右手边，米；角度是弧度，含义同 rig.ts：
//   [前倾 +, 左转 +, 右倾 +]
//
// 一个关键帧只写它关心的通道；每个通道按自己出现过的那几帧插值（Catmull-Rom，所以手走的是弧线、不是折线；
// 相邻两帧某一维的值完全相同时那一段就停在这个值上，不被样条带着鼓出去），
// 帧与帧之间的快慢由“到达这一帧”的缓动决定：起（in，越来越快）、收（out，越来越慢）、行（io）……
// 招式的“起、行、收”三段：marks = [前摇完, 判定完, 收完]（毫秒，按招式原来的数值摆的）。
// 播放时按运行时招式表（g.combat.moves，可能调过）的三段时长分段线性地伸缩，所以判定帧永远落在出手的姿势上。

/** 通道与它的维数 */
export const CHANNELS = {
  /** 整个人（BODY 关节）的位移 */
  body: 3,
  /** 整个人的转动 [前倾, 左转, 右倾] */
  bodyRot: 3,
  /** 胯 [x, y, z, 前倾, 左转, 右倾]；y 站直是 0.65 */
  hips: 6,
  spine: 3,
  chest: 3,
  neck: 3,
  head: 3,
  /** 斗笠相对头的额外倾斜 */
  hat: 3,
  /** 右手掌心的位置（模型空间） */
  handR: 3,
  /** 右肘想指的方向 */
  poleR: 3,
  /** 笔尖朝向（模型空间的方向；不给就是手握笔的默认角度） */
  brush: 3,
  handL: 3,
  poleL: 3,
  /** 脚 [x, y, z, 脚尖上翘, 脚尖左转]（鞋底在踝下的那一点） */
  footR: 5,
  footL: 5,
  /** 1 = 这只脚踩实（锁在世界里，不跟着身子滑）；0 = 抬起来走向 footR/footL */
  plantR: 1,
  plantL: 1,
  /** 伞：在左手里的程度（0 背着，1 握在左手）、张开程度（0..1.1）、伞杆指向（柄 → 伞顶，模型空间） */
  umbHold: 1,
  umbOpen: 1,
  umbDir: 3,
  /** 左手握在伞杆的哪儿（离柄底多远，米；不给 = 0.1 握柄）。挡、接握高些，伞面才贴着身前 */
  umbGrip: 1,
  /** 笔离开腰间的程度（weapon.ts 读）：1 = 在手里。只有拔笔、收笔两个小片段写它 */
  draw: 1,
} as const

export type Channel = keyof typeof CHANNELS
export const CHANNEL_NAMES = Object.keys(CHANNELS) as Channel[]
/** 不插值、按台阶走的通道 */
const STEPPED: ReadonlySet<Channel> = new Set<Channel>(['plantR', 'plantL'])
/** 方向通道：插值后归一 */
const DIRECTIONS: ReadonlySet<Channel> = new Set<Channel>(['brush', 'umbDir', 'poleR', 'poleL'])

/** 到达这一帧的缓动 */
export type Ease = 'linear' | 'in' | 'out' | 'io' | 'in3' | 'out3' | 'out4' | 'step'
export const EASES: readonly Ease[] = ['linear', 'in', 'out', 'io', 'in3', 'out3', 'out4', 'step']

export type ClipValues = Partial<Record<Channel, number[]>>

export interface ClipKey extends ClipValues {
  /** 毫秒（按 marks 那一套时长摆的） */
  t: number
  /** 从上一帧到这一帧怎么走；默认 io */
  ease?: Ease
  /** 备注（posekit 里显示） */
  note?: string
}

export interface ClipJson {
  id: string
  /** 一句话：这招是什么样子 */
  note?: string
  /** [前摇完, 判定完, 收完]（毫秒）。不给 = 不伸缩（受击、倒下、蓄力） */
  marks?: [number, number, number]
  /** 淡入、淡出（毫秒） */
  blendIn?: number
  blendOut?: number
  /** 到了 loop[1] 以后在 [loop[0], loop[1]) 之间循环（蓄力、倒下后的呼吸） */
  loop?: [number, number]
  /**
   * 举着不放的招（挡）：holdWhile 为真时时间停在 hold[0]..hold[1] 之间循环；松开后从 hold[1] 接着往下播。
   * 'guarding' = state.guarding；'airborne' = 人还在空中（坠：空中那段按 clip 自己的时间播，落地才进三段，marks[0] 就是落地）
   */
  hold?: [number, number]
  holdWhile?: 'guarding' | 'airborne'
  /** 方向变体：按模型空间的速度方向在几份之间混（让）。值是别的 clip 的 id */
  dir?: { back?: string; left?: string; right?: string }
  /** 两只脚不归这一招管（照基本姿势走，只把胯动了的差补回去）：挡、啄、受击轻 */
  keepLegs?: boolean
  /** 只动上半身：胯以下照基本姿势；手的位置在 BODY 关节的坐标里（啄：人还挂在壁上，BODY 贴着岩面） */
  upperOnly?: boolean
  /** 空中的招（坠）：在空中也用 clip 的腿（别的招在空中时腿照基本姿势） */
  air?: boolean
  keys: ClipKey[]
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)

export function ease(kind: Ease | undefined, u: number): number {
  const x = clamp01(u)
  switch (kind) {
    case 'linear':
      return x
    case 'in':
      return x * x
    case 'in3':
      return x * x * x
    case 'out':
      return 1 - (1 - x) * (1 - x)
    case 'out3':
      return 1 - (1 - x) ** 3
    case 'out4':
      return 1 - (1 - x) ** 4
    case 'step':
      return x < 1 ? 0 : 1
    case 'io':
    default:
      return x * x * (3 - 2 * x)
  }
}

interface Track {
  dim: number
  /** 帧的时刻 */
  t: Float64Array
  /** 每帧的值（dim 个一组） */
  v: Float64Array
  ease: (Ease | undefined)[]
}

/** 一份编好的 clip：按通道拆成轨道，采样不分配内存 */
export class PoseClip {
  readonly id: string
  readonly json: ClipJson
  readonly duration: number
  readonly marks: [number, number, number] | null
  readonly blendIn: number
  readonly blendOut: number
  private tracks = new Map<Channel, Track>()

  constructor(json: ClipJson) {
    this.json = json
    this.id = json.id
    const keys = [...json.keys].filter((k) => Number.isFinite(k.t)).sort((a, b) => a.t - b.t)
    this.duration = keys.length ? keys[keys.length - 1].t : 0
    this.marks = json.marks && json.marks.every(Number.isFinite) ? [json.marks[0], json.marks[1], json.marks[2]] : null
    this.blendIn = Number.isFinite(json.blendIn) ? Math.max(0, json.blendIn!) : 60
    this.blendOut = Number.isFinite(json.blendOut) ? Math.max(0, json.blendOut!) : 140
    for (const ch of CHANNEL_NAMES) {
      const dim = CHANNELS[ch]
      const ks = keys.filter((k) => Array.isArray(k[ch]) && (k[ch] as number[]).length >= dim && (k[ch] as number[]).slice(0, dim).every(Number.isFinite))
      if (!ks.length) continue
      const tr: Track = { dim, t: new Float64Array(ks.length), v: new Float64Array(ks.length * dim), ease: [] }
      ks.forEach((k, i) => {
        tr.t[i] = k.t
        const v = k[ch] as number[]
        for (let d = 0; d < dim; d++) tr.v[i * dim + d] = v[d]
        tr.ease.push(k.ease)
      })
      this.tracks.set(ch, tr)
    }
  }

  has(ch: Channel): boolean {
    return this.tracks.has(ch)
  }

  /** 采样一个通道到 out（长度 ≥ 维数）；没有这个通道返回 false */
  sample(ch: Channel, time: number, out: number[] | Float64Array): boolean {
    const tr = this.tracks.get(ch)
    if (!tr) return false
    const n = tr.t.length
    const dim = tr.dim
    const v = tr.v
    if (n === 1 || time <= tr.t[0]) {
      for (let d = 0; d < dim; d++) out[d] = v[d]
    } else if (time >= tr.t[n - 1]) {
      for (let d = 0; d < dim; d++) out[d] = v[(n - 1) * dim + d]
    } else {
      // 找到所在的一段 [i, i+1]
      let i = 0
      while (i < n - 2 && time >= tr.t[i + 1]) i++
      const t0 = tr.t[i]
      const t1 = tr.t[i + 1]
      const u = ease(tr.ease[i + 1], t1 > t0 ? (time - t0) / (t1 - t0) : 1)
      if (STEPPED.has(ch)) {
        for (let d = 0; d < dim; d++) out[d] = u >= 1 ? v[(i + 1) * dim + d] : v[i * dim + d]
      } else {
        const a = Math.max(0, i - 1)
        const b = Math.min(n - 1, i + 2)
        // Catmull-Rom（均匀参数）：手走弧线；两端用镜像的虚点
        const u2 = u * u
        const u3 = u2 * u
        for (let d = 0; d < dim; d++) {
          const p1 = v[i * dim + d]
          const p2 = v[(i + 1) * dim + d]
          // 两帧一样 = 停住。样条在这里会被两边的邻居带着鼓出去一点：举着伞不动时伞面会以循环的频率一张一缩
          if (p1 === p2) {
            out[d] = p1
            continue
          }
          const p0 = a === i ? 2 * p1 - p2 : v[a * dim + d]
          const p3 = b === i + 1 ? 2 * p2 - p1 : v[b * dim + d]
          out[d] = 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3)
        }
      }
      if (DIRECTIONS.has(ch) && dim === 3) {
        const l = Math.hypot(out[0], out[1], out[2])
        if (l > 1e-6) {
          out[0] /= l
          out[1] /= l
          out[2] /= l
        }
      }
    }
    return true
  }

  /**
   * 把招式时间（state.actionT，毫秒）换成这份 clip 的时间。
   * phases = 运行时招式的 [前摇, 判定, 收势] 时长（毫秒）；不给或 clip 没有 marks 时不伸缩。
   */
  clipTime(actionT: number, phases?: readonly [number, number, number] | null): number {
    let t = Number.isFinite(actionT) ? Math.max(0, actionT) : 0
    const m = this.marks
    if (m && phases) {
      const [w, a, r] = phases
      const e0 = w
      const e1 = w + a
      const e2 = w + a + r
      if (t <= e0) t = e0 > 0 ? (t / e0) * m[0] : m[0]
      else if (t <= e1) t = m[0] + (e1 > e0 ? ((t - e0) / (e1 - e0)) * (m[1] - m[0]) : m[1] - m[0])
      else if (t <= e2) t = m[1] + (e2 > e1 ? ((t - e1) / (e2 - e1)) * (m[2] - m[1]) : m[2] - m[1])
      else t = m[2] + (t - e2)
    }
    const loop = this.json.loop
    if (loop && loop[1] > loop[0] && t >= loop[1]) t = loop[0] + ((t - loop[0]) % (loop[1] - loop[0]))
    return t
  }
}

/** 粗查一份 JSON 像不像 clip（posekit 载入、热载用）；返回错误说明，没问题返回 null */
export function validateClip(x: unknown): string | null {
  if (!x || typeof x !== 'object') return '不是对象'
  const j = x as Partial<ClipJson>
  if (typeof j.id !== 'string' || !j.id) return '缺 id'
  if (!Array.isArray(j.keys) || !j.keys.length) return '缺 keys'
  for (const k of j.keys) {
    if (!k || typeof k !== 'object' || !Number.isFinite((k as ClipKey).t)) return '有一帧没有 t'
    for (const ch of CHANNEL_NAMES) {
      const v = (k as ClipKey)[ch]
      if (v === undefined) continue
      if (!Array.isArray(v) || v.length < CHANNELS[ch] || !v.slice(0, CHANNELS[ch]).every(Number.isFinite)) return `t=${(k as ClipKey).t} 的 ${ch} 不对`
    }
    const e = (k as ClipKey).ease
    if (e !== undefined && !EASES.includes(e)) return `t=${(k as ClipKey).t} 的缓动 ${e} 不认识`
  }
  if (j.marks && (!Array.isArray(j.marks) || j.marks.length !== 3 || !j.marks.every(Number.isFinite))) return 'marks 要三个数'
  return null
}

// ───────────────────────── 库：clips/*.json，可热载 ─────────────────────────

const files = import.meta.glob('./clips/*.json', { eager: true, import: 'default' }) as Record<string, unknown>

/** 全部 clip（按 id）。posekit 改过的、热载进来的会顶替文件里的那一份 */
class ClipLibrary {
  private map = new Map<string, PoseClip>()
  /** 每次有 clip 被换掉就加一（叠加层据此丢掉缓存） */
  version = 0

  constructor() {
    for (const [path, json] of Object.entries(files)) {
      const err = validateClip(json)
      if (err) {
        console.warn(`[clip] ${path}：${err}`)
        continue
      }
      const c = new PoseClip(json as ClipJson)
      this.map.set(c.id, c)
    }
  }

  get(id: string | null | undefined): PoseClip | null {
    return id ? (this.map.get(id) ?? null) : null
  }

  ids(): string[] {
    return [...this.map.keys()].sort()
  }

  /** 换上一份（posekit 存、热载）；返回错误说明或 null */
  set(json: unknown): string | null {
    const err = validateClip(json)
    if (err) return err
    const c = new PoseClip(JSON.parse(JSON.stringify(json)) as ClipJson)
    this.map.set(c.id, c)
    this.version++
    return null
  }

  /** 开发时从磁盘重读一份（不经打包，拿到的是文件现在的样子） */
  async reload(id: string): Promise<string | null> {
    try {
      const r = await fetch(`${import.meta.env.BASE_URL}src/player/avatar/clips/${id}.json?t=${Date.now()}`)
      if (!r.ok) return `读不到 ${id}.json（${r.status}）`
      return this.set(await r.json())
    } catch (err) {
      return String(err)
    }
  }
}

export const clips = new ClipLibrary()
