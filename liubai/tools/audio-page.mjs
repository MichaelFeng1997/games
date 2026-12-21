// 打开声音实验台页面（tools/audio-lab.html），并提供带重试的调用。
// 开发服务器在源码变动后会让页面整页刷新；刷新时正在执行的调用会失败，这里等页面重新就绪后再试。

import { BASE_URL, launch } from './lib.mjs'
import { decodeF32 } from './audio-lib.mjs'

export async function openLab() {
  const s = await launch({ width: 320, height: 240 })
  const ready = async () => {
    await s.page.waitForFunction(() => window.__labReady === true, null, { timeout: 60_000 })
  }
  await s.page.goto(`${BASE_URL}/tools/audio-lab.html`, { waitUntil: 'load' })
  await ready()
  await s.page.waitForTimeout(250)
  await ready()

  /** 调用 window.__lab[name](...args)，返回值必须可序列化 */
  async function call(name, ...args) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await s.page.evaluate(([n, a]) => window.__lab[n](...a), [name, args])
      } catch (err) {
        const msg = String(err?.message || err)
        if (attempt < 4 && /context was destroyed|navigation|Target closed|__lab/.test(msg)) {
          await s.page.waitForTimeout(400)
          await ready()
          continue
        }
        throw err
      }
    }
  }
  /** 只渲染合成结果（不经过混音台）：返回 { sr, channels: Float32Array[], ms } */
  async function raw(spec, sr = 48000) {
    const r = await call('raw', spec, sr)
    return { sr: r.sr, ms: r.ms, channels: r.channels.map(decodeF32) }
  }

  /** 离线渲染一段场景，分块取回采样：返回 { info, sr, channels: Float32Array[] } */
  async function mix(name, opts = {}) {
    const info = await call('mix', name, opts)
    const channels = []
    const step = Math.floor(info.sr * 20)
    for (let c = 0; c < 2; c++) {
      const out = new Float32Array(info.length)
      for (let from = 0; from < info.length; from += step) {
        out.set(decodeF32(await call('chunk', info.id, c, from, from + step)), from)
      }
      channels.push(out)
    }
    await call('release', info.id)
    return { info, sr: info.sr, channels }
  }

  return { session: s, page: s.page, call, raw, mix, close: () => s.close(), errors: s.errors }
}
