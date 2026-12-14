import { useClockValue } from './game'
import { clockParts } from './util'

/** 屏幕上方那只走到纳秒的钟 */
export function Clock() {
  const p = clockParts(useClockValue())
  const lit = (s: string) => (Number(s) > 0 ? 'lit' : '')
  return (
    <div className="clock" title="故事里已经过去的时间">
      <span className="clock-s">{p.s}.</span>
      <span className={`clock-g ${lit(p.ms)}`}>{p.ms}<em>毫秒</em></span>
      <span className={`clock-g ${lit(p.us) || lit(p.ms)}`}>{p.us}<em>微秒</em></span>
      <span className="clock-g lit">{p.ns}<em>纳秒</em></span>
    </div>
  )
}
