import { useEffect, useMemo, useState } from 'react'
import { Lamps } from '../core/Lamps'
import { Narrator } from '../core/Narrator'
import { useGame, type SceneProps } from '../core/game'
import { bytesOf, chars, msText, useLater } from '../core/util'
import { keyFor } from './C2Mask'

/** 终章 · 抵达 —— 摘下面具，把光变回字，等一帧，屏幕亮起。 */
export default function C6Arrive({ onDone }: SceneProps) {
  const { save, clock, sound } = useGame()
  const later = useLater()
  const groups = useMemo(() => chars(save.message).map((c) => ({ c, bytes: bytesOf(c) })), [save.message])
  const M = groups[0].bytes[0]
  const K = keyFor(save.message)

  const [beat, setBeat] = useState(0)
  const [ready, setReady] = useState(false)
  const [undone, setUndone] = useState(0) // 已经摘下面具的位数
  const [decoded, setDecoded] = useState(0) // 已经变回字的个数
  const [typing, setTyping] = useState(false)
  const [total, setTotal] = useState(0)

  const next = () => {
    setBeat((b) => b + 1)
    setReady(false)
  }
  useEffect(() => {
    if (beat === 0) clock.add(20e6, 2200) // 最后一公里：从基站到手机
    if (beat === 3) clock.add(16.7e6, 1800) // 等屏幕的下一帧
    if (beat === 4) {
      setTotal(clock.target)
      sound.pad(146.83)
      sound.ok()
    }
  }, [beat]) // eslint-disable-line

  const unmask = () => {
    if (!ready) return
    setReady(false)
    let k = 0
    const step = () => {
      k++
      setUndone(k)
      sound.lamp(k - 1, !!(M & (256 >> k)))
      clock.add(1, 120)
      if (k < 8) later(step, 130)
      else {
        sound.ok()
        later(next, 1300)
      }
    }
    step()
  }
  const decode = () => {
    let k = 0
    const step = () => {
      sound.byte(groups[k].bytes[0], 0, 0.04)
      k++
      setDecoded(k)
      clock.add(40, 150)
      if (k < groups.length) later(step, Math.max(110, 1600 / groups.length))
      else later(next, 1500)
    }
    later(step, 700)
  }

  const hi = undone >= 8 ? 255 : (0xff00 >> undone) & 0xff
  const face = (M & hi) | ((M ^ K) & ~hi & 0xff)
  const ms = total / 1e6

  const BEATS: { lines: string[]; prompt?: boolean; done?: () => void }[] = [
    { lines: ['岸。', '最后一座基站把我抛向空中，', '落进那个人口袋里的那块玻璃。'] },
    { lines: ['还记得那副面具吗？', '再戴一次。'], prompt: true },
    { lines: ['然后，把光变回字。'], prompt: true, done: decode },
    { lines: ['只差最后一步：等屏幕刷新下一帧。', '十六毫秒。在这里，这已经算得上漫长。'] },
    {
      lines: [
        '屏幕亮了。',
        `这一路，我用了 ${msText(total)} 毫秒。`,
        ms <= 300 ? '不到三百毫秒。比你眨一次眼还短。' : '比眨一次眼，稍长了一点。那个人不会察觉。',
        '那个人看见了我。',
      ],
      done: () => {
        setTyping(true)
        next()
      },
    },
    { lines: ['接下来的事，已经不归我管了。', '另一句话，正在那个人的指尖成形。', '它也会有它的一生。'] },
    { lines: [] },
  ]
  const b = BEATS[beat]

  return (
    <div className="scene">
      <div className="play">
        {beat === 1 && (
          <div className="rows">
            <div className="row">
              <span>{undone >= 8 ? '我' : '路上的我'}</span>
              <Lamps value={face} size="md" tone={undone >= 8 ? 'warm' : 'pale'} />
            </div>
            <div className="row">
              <span>面具</span>
              <Lamps value={K} size="md" tone="cold" />
            </div>
            <div style={{ height: 50, display: 'grid', placeItems: 'center' }} data-noadvance>
              {ready && <button className="btn cold" onClick={unmask}>戴上</button>}
            </div>
          </div>
        )}

        {beat === 2 && (
          <div className={`bytegrid ${groups.length <= 6 ? 'few' : groups.length <= 10 ? 'mid' : ''}`}>
            {groups.map((g, gi) => {
              const done = gi < decoded
              return (
                <div className="bytegroup" key={gi}>
                  <b className={done ? 'on big' : ''}>{g.c}</b>
                  {g.bytes.map((byte, bi) => <Lamps key={bi} value={done ? 0 : byte} size="xs" />)}
                </div>
              )
            })}
          </div>
        )}

        {beat === 3 && <div className="hub-msg" style={{ animation: 'fade 1.6s both' }}>{save.message}</div>}

        {(beat === 4 || beat === 5) && (
          <div className="chat awake">
            <div className="chat-head">你</div>
            <div className="chat-time">凌晨 1:17</div>
            <div className="chat-body">
              <div className="bubble in">{save.message}</div>
              {typing && <div className="bubble out typing"><span className="dots"><i /><i /><i /></span></div>}
            </div>
          </div>
        )}

        {beat === 6 && (
          <div className="title">
            <h1>须臾</h1>
            <p>第一幕 · 去信　完</p>
            <div className="endrule" />
            <p className="dim">第二幕 · 回信　尚未抵达</p>
            <button className="btn" data-noadvance onClick={onDone}>回到旅程</button>
          </div>
        )}
      </div>
      <Narrator
        key={beat}
        lines={b.lines}
        prompt={b.prompt}
        onDone={() => {
          if (beat === 6) return
          if (b.done) return b.done()
          if (b.prompt) return setReady(true)
          next()
        }}
      />
    </div>
  )
}
