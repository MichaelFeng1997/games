import { useState } from 'react'
import { Narrator } from '../core/Narrator'
import { useGame } from '../core/game'
import { chars } from '../core/util'

const MAX = 16

/** 序章：写下那句话，按下发送。 */
export default function Prologue({ onDone }: { onDone: (msg: string) => void }) {
  const { sound } = useGame()
  const [stage, setStage] = useState(0)
  const [text, setText] = useState('')
  const msg = text.trim()

  const send = () => {
    if (!msg || stage !== 1) return
    sound.ensure()
    sound.pad(98)
    sound.ping()
    setStage(2)
  }

  return (
    <div className="scene">
      <div className="play">
        {stage < 3 && (
          <div className="chat">
            <div className="chat-head">那个人</div>
            <div className="chat-time">凌晨 1:17</div>
            <div className="chat-body">
              {stage === 2 && (
                <>
                  <div className="bubble out">{msg}</div>
                  <div className="status r">发送中<span className="dots"><i /><i /><i /></span></div>
                </>
              )}
            </div>
            {stage === 1 && (
              <div className="composer" data-noadvance>
                <input
                  autoFocus
                  value={text}
                  placeholder="写下那句话"
                  onChange={(e) => setText(chars(e.target.value).slice(0, MAX).join(''))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) send()
                  }}
                />
                <button className="send" disabled={!msg} onClick={send} aria-label="发送">↑</button>
              </div>
            )}
          </div>
        )}
        {stage === 3 && (
          <div className="title">
            <h1>须臾</h1>
            <p>一条消息的三百毫秒</p>
            <div style={{ height: 20 }} />
            <button className="btn" data-noadvance onClick={() => onDone(msg)}>启程</button>
          </div>
        )}
      </div>
      {stage === 0 && (
        <Narrator
          key={0}
          lines={['凌晨一点十七分。', '有一句话，你打了又删，删了又打。', '今晚，你决定把它发出去。']}
          onDone={() => setStage(1)}
        />
      )}
      {stage === 1 && <Narrator key={1} prompt lines={['写什么都可以。它会成为这趟旅程的主角。']} />}
      {stage === 2 && (
        <Narrator
          key={2}
          lines={[
            '你按下了发送。',
            '在你看来，下一个瞬间，那个人的屏幕就会亮起。',
            '可在那个瞬间抵达之前——',
            '我得把自己翻译成光，藏起面目，问清去路，',
            '横穿一片海，受一次伤，再把自己拼回原样。',
            '你们管这段时间叫“一瞬间”。',
            '对我来说，这是一生。',
          ]}
          onDone={() => setStage(3)}
        />
      )}
      {stage === 3 && <Narrator key={3} lines={[]} />}
    </div>
  )
}
