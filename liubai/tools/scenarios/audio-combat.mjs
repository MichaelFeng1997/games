// 打斗的声音：离线渲染，用数字来量。
//
//   LB_URL=… node tools/play.mjs tools/scenarios/audio-combat.mjs [--wav 1]
//
// 一、每个事件（下面的 EVENTS）都出声：combat-events 场景里一个一个来（隔 1.2 秒），每个事件之后 0.6 秒里
//     要有非环境的发声（混音台的发声记录），而且那一段的峰值比事件前的底噪高 6 dB 以上。
// 二、十只疵一起打（combat-melee）：没有一个声音被顶掉（stolen = 0）、没有因池满放弃（dropped = 0），不削波。
// 三、板式的次序（combat-music，只听音乐母线）：开打一记板 → 出招后进快板（堂鼓）→ 第三阶段进摇板（箫，板更密）→
//     赢了：一刀切断，静 3 秒（均方根 < -60 dBFS），然后一支箫。
// --wav 1：把三段混音写到 .shots/audio/combat-*.wav（试听用）

import { resolve } from 'node:path'
import { openLab } from '../audio-page.mjs'
import { db, writeWav } from '../audio-lib.mjs'
import { SHOT_DIR } from '../lib.mjs'

const EVENTS = [
  'brush:take', 'brush:wet', 'combat:engage', 'combat:swing', 'combat:swing(fan)', 'combat:hit', 'combat:guard', 'combat:parry', 'combat:dodge',
  'combat:plunge', 'combat:telegraph', 'combat:disengage', 'pace:baimiao', 'enemy:spawn', 'enemy:break', 'enemy:resolve', 'player:hurt',
  'player:revive', 'boss:start', 'boss:phase', 'rest:use', 'draft:fix', 'player:fall', 'boss:end',
]

function rms(ch, sr, t0, t1) {
  let a = 0
  let n = 0
  for (const c of ch) for (let i = Math.max(0, Math.floor(t0 * sr)); i < Math.min(c.length, Math.floor(t1 * sr)); i++) (a += c[i] * c[i]), n++
  return n ? Math.sqrt(a / n) : 0
}
function peak(ch, sr, t0, t1) {
  let p = 0
  for (const c of ch) for (let i = Math.max(0, Math.floor(t0 * sr)); i < Math.min(c.length, Math.floor(t1 * sr)); i++) p = Math.max(p, Math.abs(c[i]))
  return p
}
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : String(x))

export default async function (t, args) {
  const lab = await openLab()
  const wav = String(args.wav || '0') === '1'
  try {
    // 一、每个事件都出声
    {
      const r = await lab.mix('combat-events', { log: true })
      const ch = r.channels
      const sr = r.sr
      const plays = r.info.plays || []
      const rows = []
      EVENTS.forEach((name, i) => {
        const at = 1 + i * 1.2
        if (name === 'boss:end') {
          // 赢了：先静 3 秒（提前排好的 0.4 秒以内的拍子算切断之前的），然后一支箫
          const quiet = plays.filter((p) => p.t > at + 0.45 && p.t < at + 2.95 && p.bus !== 'amb')
          const coda = plays.filter((p) => p.t >= at + 2.95 && p.t < at + 4 && p.bus === 'mus')
          const pk = peak(ch, sr, at + 3, at + 6)
          rows.push(`${name.padEnd(18)} 静 3 秒里发声 ${quiet.length}，之后 ${coda.length} 个（峰 ${f1(db(pk))} dBFS）`)
          t.expect(quiet.length === 0 && coda.length > 0 && db(pk) > -40, `${name}（赢）：静 3 秒后一支箫（静时发声 ${quiet.length}，之后 ${coda.length}）`)
          return
        }
        const mine = plays.filter((p) => p.t >= at - 0.01 && p.t <= at + 0.6 && p.bus !== 'amb')
        const floor = rms(ch, sr, at - 0.3, at - 0.02)
        const pk = peak(ch, sr, at, at + 0.6)
        const over = db(pk) - db(Math.max(floor, 1e-6))
        rows.push(`${name.padEnd(18)} 发声 ${mine.length}  峰 ${f1(db(pk))} dBFS  高出底噪 ${f1(over)} dB`)
        t.expect(mine.length > 0 && over >= 6, `${name}：听得见（${mine.length} 个声音，高出底噪 ${f1(over)} dB）`)
      })
      t.expect(peak(ch, sr, 0, 99) < 0.99, `事件串不削波（峰 ${f1(db(peak(ch, sr, 0, 99)))} dBFS）`)
      console.log(rows.join('\n'))
      if (wav) writeWav(resolve(SHOT_DIR, 'audio', 'combat-events.wav'), ch, sr)
    }
    // 二、十只疵一起打
    {
      const r = await lab.mix('combat-melee')
      const pk = peak(r.channels, r.sr, 0, 99)
      t.expect(r.info.stolen === 0 && r.info.dropped === 0, `十只疵一起打：没有声音被顶掉（stolen ${r.info.stolen}，dropped ${r.info.dropped}，最多同时 ${r.info.maxVoices} 个）`)
      t.expect(pk < 0.99, `十只疵一起打：不削波（峰 ${f1(db(pk))} dBFS，限幅最多压 ${f1(r.info.maxReduction)} dB）`)
      if (wav) writeWav(resolve(SHOT_DIR, 'audio', 'combat-melee.wav'), r.channels, r.sr)
    }
    // 三、板式
    {
      const r = await lab.mix('combat-music', { log: true })
      const plays = (r.info.plays || []).filter((p) => p.bus === 'mus')
      const is = (p, s) => p.key.includes(s)
      const ban = plays.filter((p) => is(p, '"name":"ban"')).map((p) => p.t)
      const drum = plays.filter((p) => is(p, '"name":"tanggu"')).map((p) => p.t)
      const xiao = plays.filter((p) => is(p, '"kind":"xiao"')).map((p) => p.t)
      const first = (a, from = 0) => a.find((x) => x >= from) ?? Infinity
      t.expect(first(ban) >= 1 && first(ban) < 1.2, `开打：一记板（${f1(first(ban))} 秒）`)
      t.expect(!drum.some((x) => x < 2.5) && first(drum) < 3.0, `出招后进快板：堂鼓从 ${f1(first(drum))} 秒起（之前没有）`)
      const gaps = (a, t0, t1) => {
        const s = a.filter((x) => x >= t0 && x < t1)
        const g = s.slice(1).map((x, i) => x - s[i]).sort((x, y) => x - y)
        return g.length ? g[g.length >> 1] : NaN
      }
      const kuaiGap = gaps(ban, 3, 7)
      const yaoGap = gaps(ban, 8, 15)
      t.expect(!xiao.some((x) => x < 7) && first(xiao, 7) < 10, `第三阶段进摇板：箫从 ${f1(first(xiao, 7))} 秒起`)
      t.expect(yaoGap < kuaiGap, `摇板的板比快板密（板距中位 ${kuaiGap.toFixed(2)} → ${yaoGap.toFixed(2)} 秒）`)
      // 提前排好的（0.4 秒以内）在切断时一并收掉；之后不许再有新的发声；房间的余响一秒内落下去
      const after = plays.filter((p) => p.t > 15.45 && p.t < 17.95)
      const sil = rms(r.channels, r.sr, 16, 17.95)
      const tail = rms(r.channels, r.sr, 15.05, 15.5)
      t.expect(after.length === 0 && db(sil) < -60, `赢了：静 3 秒（其间新的发声 ${after.length} 个；切断后半秒均方根 ${f1(db(tail))}，之后 ${f1(db(sil))} dBFS）`)
      const coda = first(xiao, 17.95)
      t.expect(coda < 18.8 && !plays.some((p) => p.t > 17.95 && !is(p, '"kind":"xiao"')), `然后只有一支箫（${f1(coda)} 秒起），没有别的`)
      console.log(`板式：板 ${f1(first(ban))}s，快板 ${f1(first(drum))}s（板距 ${kuaiGap.toFixed(2)}s），摇板 ${f1(first(xiao, 7))}s（板距 ${yaoGap.toFixed(2)}s），静到 ${f1(coda)}s`)
      if (wav) writeWav(resolve(SHOT_DIR, 'audio', 'combat-music.wav'), r.channels, r.sr)
    }
    // 实验台页面没有 favicon，404 不算（与 tools/audio-render.mjs 相同）
    const errs = lab.errors.filter((e) => !/404/.test(e))
    if (errs.length) console.log(errs.join('\n'))
    t.expect(errs.length === 0, `实验台页面没有报错（${errs.length}）`)
  } finally {
    await lab.close()
  }
}
