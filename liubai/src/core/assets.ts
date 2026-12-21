// 素材登记：字体、贴图、声音这些要从网上取的文件，开始加载时在这里登记一下，
// 启动流程（core/game.ts 的 init）等它们都落定了，才画第一帧、出标题、告诉自动化脚本“就绪”。
//
// 等得再久也有个头：超过 8 秒还没回来的，在控制台说一声就先开始——缺一个文件不能把游戏卡住。
// 加载失败同样不会卡住 ready()；失败怎么补救（用程序生成的替身、或者干脆不用）由加载它的模块自己决定。

import type { AssetsApi } from './types'

/** ready() 最多等这么久（毫秒） */
export const ASSET_TIMEOUT_MS = 8000

export class Assets implements AssetsApi {
  private waiting = new Map<Promise<unknown>, string>()
  private settledOnce: (() => void)[] = []

  track<T>(p: Promise<T>, label: string): Promise<T> {
    this.waiting.set(p, label)
    const done = () => {
      this.waiting.delete(p)
      if (this.waiting.size === 0) {
        const w = this.settledOnce
        this.settledOnce = []
        for (const r of w) r()
      }
    }
    // 自己挂上处理：登记了的 promise 失败也不会变成“未处理的拒绝”；调用方照样可以 await 它拿到错误
    p.then(done, (err) => {
      console.warn(`[assets] ${label} 加载失败`, err)
      done()
    })
    return p
  }

  ready(timeoutMs = ASSET_TIMEOUT_MS): Promise<void> {
    if (this.waiting.size === 0) return Promise.resolve()
    return new Promise((resolve) => {
      let over = false
      const finish = () => {
        if (over) return
        over = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        if (over) return
        console.warn(`[assets] 等了 ${(timeoutMs / 1000).toFixed(0)} 秒还没好，先开始：${this.pending.join('、')}`)
        finish()
      }, timeoutMs)
      this.settledOnce.push(finish)
    })
  }

  get pending(): string[] {
    return [...this.waiting.values()]
  }
}
