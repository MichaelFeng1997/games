import { installDebug } from './core/debug'
import { GameImpl } from './core/game'

async function boot() {
  const canvas = document.getElementById('stage') as HTMLCanvasElement
  const game = new GameImpl(canvas)
  const debug = installDebug(game)
  await game.init()
  // 摆姿势的工具：只在 ?posekit=1 时载入
  if (new URLSearchParams(location.search).get('posekit') === '1') (await import('./tools/posekit')).default(game)
  ;(debug as typeof debug & { applyParams: () => void }).applyParams()
  // 先走一小步，让相机、uniform 都就位，再标记就绪
  game.step(1 / 60)
  game.render()
  debug.ready = true
  game.start()
}

boot().catch((err) => {
  console.error('[boot] 启动失败', err)
  const el = document.createElement('pre')
  el.style.cssText = 'position:fixed;inset:0;margin:0;padding:24px;color:#7a1d12;background:#eadfc4;white-space:pre-wrap;font:13px/1.5 ui-monospace,Menlo,monospace'
  el.textContent = `启动失败：\n${err?.stack ?? err}`
  document.body.appendChild(el)
})
