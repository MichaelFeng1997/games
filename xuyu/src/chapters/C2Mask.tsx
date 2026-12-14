import { useMemo, useState } from 'react'
import { Lamps } from '../core/Lamps'
import { Narrator } from '../core/Narrator'
import { useGame, type SceneProps } from '../core/game'
import { bytesOf, useLater } from '../core/util'

const KEYS = [0xb4, 0x6b, 0xd2, 0x3d, 0x96, 0x5a]
/** 这条消息的面具（密钥），由消息本身决定，整个旅程里保持一致 */
export const keyFor = (msg: string) => KEYS[bytesOf(msg).reduce((a, b) => a + b, 0) % KEYS.length]

type RGB = [number, number, number]
const PUBLIC: RGB = [1, 0.87, 0.5]
function hue(h: number): RGB {
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    return 0.68 - 0.24 * Math.max(-1, Math.min(k - 3, 9 - k, 1))
  }
  return [f(0), f(8), f(4)]
}
const mul = (a: RGB, b: RGB): RGB => [a[0] * b[0], a[1] * b[1], a[2] * b[2]]
const css = (c: RGB) => `rgb(${c.map((x) => Math.round(255 * Math.pow(x, 0.72))).join(',')})`

/** 第二章 · 面具 —— 异或加密，以及怎样隔着一条被监视的路约定同一副面具。 */
export default function C2Mask({ onDone }: SceneProps) {
  const { save, clock, sound } = useGame()
  const later = useLater()
  const M = useMemo(() => bytesOf(save.message)[0], [save.message])
  const K = useMemo(() => keyFor(save.message), [save.message])
  const C = M ^ K

  const [beat, setBeat] = useState(0)
  const [ready, setReady] = useState(false)
  const [mask, setMask] = useState(0)
  const [flash, setFlash] = useState(0)
  // 调色
  const [h, setH] = useState<number | null>(null)
  const [step, setStep] = useState(0) // 0 选色 1 已掺入并寄出 2 抵达 3 再掺一次

  const next = () => {
    setBeat((b) => b + 1)
    setReady(false)
  }
  const top = beat <= 2 ? M : C
  const goal = beat <= 2 ? C : M
  const result = top ^ mask

  const toggle = (i: number) => {
    if (!ready) return
    const nm = mask ^ (128 >> i)
    setMask(nm)
    sound.lamp(i, !!(nm & (128 >> i)))
    clock.add(1, 250)
    if ((top ^ nm) === goal) {
      setReady(false)
      setFlash((f) => f + 1)
      sound.ok()
      later(next, 1500)
    }
  }

  const A = h === null ? null : hue(h)
  const hb = h !== null && Math.abs(((h - 205 + 540) % 360) - 180) < 60 ? 320 : 205
  const B = hue(hb)
  const mine: RGB | null = !A ? null : step === 0 ? PUBLIC : step === 1 ? mul(PUBLIC, A) : step === 2 ? mul(PUBLIC, B) : mul(mul(PUBLIC, B), A)
  const theirs: RGB | null = !A ? null : step === 0 ? PUBLIC : step === 1 ? mul(PUBLIC, B) : step === 2 ? mul(PUBLIC, A) : mul(mul(PUBLIC, A), B)
  const paint = beat >= 6

  const pour = () => {
    if (!A) return
    sound.pluck(330, { gain: 0.1 })
    setStep(1)
    clock.add(900, 600)
    later(() => {
      sound.ping()
      setStep(2)
      next()
    }, 2600)
  }
  const pourAgain = () => {
    sound.ok()
    setStep(3)
    clock.add(900, 600)
    later(next, 1800)
  }

  const BEATS: { lines: string[]; prompt?: boolean; done?: () => void }[] = [
    { lines: ['出门之前，得先把自己藏起来。', '这条路上，有很多双眼睛。', '他们给了我一副面具：另外八盏灯。'] },
    { lines: ['面具亮着的地方，我就翻转。', '拨动面具，让别人看到的我，变成虚线画出的样子。'], prompt: true },
    { lines: ['现在，连我都认不出自己了。', '眼睛们看见的，只是一串没有意义的亮灭。'] },
    { lines: ['可到了那边，要怎么变回来？', '再做一副面具，把我还原。'], prompt: true },
    { lines: ['是同一副面具。', '戴一次，面目全非。再戴一次，原样归来。'] },
    { lines: ['可是，面具本身要怎么交到那个人手里？', '路上的眼睛，也看得见它。'] },
    { lines: ['路中间，摆着一碗谁都看得见的颜色。', '先悄悄选一种只属于我的颜色。'], prompt: true },
    { lines: ['那个人也寄来了一碗。', '把我的秘密，再掺进这一碗里。'], prompt: true },
    {
      lines: [
        '我们调出了同一种颜色。',
        '眼睛看见了路上的每一碗，却调不出它。',
        '颜料一旦混合，就再也分不开。',
        '数学里，也有这种只能向前、不能回头的运算。',
        '这种颜色，就是我们的面具。',
      ],
      done: onDone,
    },
  ]
  const b = BEATS[beat]

  return (
    <div className="scene">
      <div className="eyes">
        {[0, 1, 2, 3, 4].map((i) => <Eye key={i} i={i} />)}
      </div>
      <div className="play">
        {!paint && (
          <div className="rows" key={beat >= 3 ? 'b' : 'a'}>
            <div className="row">
              <span>{beat <= 2 ? '我' : '路上的我'}</span>
              <Lamps value={top} size="md" tone={beat <= 2 ? 'warm' : 'pale'} />
            </div>
            <div className="row">
              <span>面具</span>
              <Lamps value={mask} size="md" tone="cold" onToggle={ready ? toggle : undefined} />
            </div>
            <div className="row flipsrow">
              <span />
              <div className="flips">
                {Array.from({ length: 8 }, (_, i) => <i key={i} className={mask & (128 >> i) ? 'on' : ''} />)}
              </div>
            </div>
            <div className="row">
              <span>{beat <= 2 ? '别人看到的' : '摘下之后'}</span>
              <div className="stack">
                <Lamps value={goal} size="md" tone={beat <= 2 ? 'pale' : 'warm'} ghost />
                <Lamps value={result} size="md" tone={beat <= 2 ? 'pale' : 'warm'} />
                {flash > 0 && result === goal && <i className="ringfx" key={flash} />}
              </div>
            </div>
            {beat === 4 && (
              <div className="row old">
                <span>出发时的面具</span>
                <Lamps value={K} size="md" tone="cold" />
              </div>
            )}
          </div>
        )}

        {paint && (
          <div className="paint">
            <div className="paint-col">
              <label>我</label>
              <div className="secret" style={{ background: A ? css(A) : 'transparent' }}>{A ? '' : '？'}</div>
              <div className={`bowl ${step === 3 ? 'match' : ''}`} style={{ background: mine ? css(mine) : 'transparent' }} />
            </div>
            <div className="paint-col mid">
              <Eye i={9} />
              <div className="seen">
                {step >= 1 && A && <i style={{ background: css(mul(PUBLIC, A)) }} />}
                {step >= 1 && <i style={{ background: css(mul(PUBLIC, B)) }} />}
                {step === 3 && A && (
                  <>
                    <em>→</em>
                    <i style={{ background: css(mul(mul(PUBLIC, A), mul(PUBLIC, B))) }} />
                    <em>≠</em>
                  </>
                )}
              </div>
              <div className="bowl" style={{ background: css(PUBLIC) }} />
              <label>公开的颜色</label>
            </div>
            <div className="paint-col">
              <label>那个人</label>
              <div className="secret hidden">？</div>
              <div className={`bowl ${step === 3 ? 'match' : ''}`} style={{ background: theirs ? css(theirs) : 'transparent' }} />
            </div>
            {A && step === 1 && (
              <>
                <i className="fly ltr" style={{ background: css(mul(PUBLIC, A)) }} />
                <i className="fly rtl" style={{ background: css(mul(PUBLIC, B)) }} />
              </>
            )}
          </div>
        )}

        {paint && (
          <div className="paint-ctl" data-noadvance>
            {beat === 6 && step === 0 && ready && (
              <>
                <div
                  className="huebar"
                  onPointerDown={(e) => {
                    const r = e.currentTarget.getBoundingClientRect()
                    const hv = Math.round(((e.clientX - r.left) / r.width) * 360)
                    setH(hv)
                    sound.pluck(220 + hv, { gain: 0.06, dur: 0.6 })
                  }}
                >
                  {h !== null && <i style={{ left: `${(h / 360) * 100}%` }} />}
                </div>
                <button className="btn" disabled={h === null} onClick={pour}>掺进公开的颜色，寄出</button>
              </>
            )}
            {beat === 7 && step === 2 && ready && <button className="btn" onClick={pourAgain}>掺入我的秘密</button>}
          </div>
        )}
      </div>
      <Narrator
        key={beat}
        lines={b.lines}
        prompt={b.prompt}
        onDone={() => {
          if (b.done) return b.done()
          if (b.prompt) return setReady(true)
          if (beat === 2) setMask(0)
          next()
        }}
      />
    </div>
  )
}

function Eye({ i }: { i: number }) {
  return (
    <svg className={`eye e${i}`} viewBox="0 0 60 30" width="60" height="30">
      <path d="M2,15 Q30,-6 58,15 Q30,36 2,15 Z" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="30" cy="15" r="6.5" fill="currentColor" />
    </svg>
  )
}
