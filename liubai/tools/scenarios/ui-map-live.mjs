// 长卷在真实循环里（不开 harness）：画布不保留绘图缓冲时，俯看那一帧也要能贴进长卷；展卷动画按真实时间走。
//   node tools/play.mjs tools/scenarios/ui-map-live.mjs [--shots 1]
export default async function (t, args = {}) {
  const page = t.page
  await t.open('t=0.4&skipIntro=1&nosave=1&pig=green,ochre', { harness: false, ui: true })
  await page.waitForTimeout(2500)
  // 真按一下（按住一会儿；瞬间按下又抬起的键，输入轮询看不见）
  const tapM = async () => {
    await page.keyboard.down('KeyM')
    await page.waitForTimeout(120)
    await page.keyboard.up('KeyM')
  }
  await tapM()
  await page.waitForTimeout(230)
  if (args.shots) await page.screenshot({ path: '.shots/maplive-mid.png' })
  await page.waitForTimeout(1200)
  if (args.shots) await page.screenshot({ path: '.shots/maplive-open.png' })
  // 画心真的有画：取画心中间一块的像素，不能全是透明
  const filled = await page.evaluate(() => {
    const c = document.querySelector('.lb-map-img')
    const ctx = c.getContext('2d')
    const d = ctx.getImageData(0, 0, c.width, c.height).data
    let n = 0
    for (let i = 3; i < d.length; i += 4 * 7) if (d[i] > 200) n++
    return n
  })
  t.expect(filled > 60, `画心有内容（${filled} 个采样点不透明）`)
  const st = await t.eval(`return { open: game.ui.map.isOpen, paused: game.paused }`)
  t.expect(st.open && st.paused, '打开、停住')
  await tapM()
  await page.waitForTimeout(800)
  const st2 = await t.eval(`return { open: game.ui.map.isOpen, paused: game.paused, shown: getComputedStyle(document.querySelector('.lb-map')).display }`)
  t.expect(!st2.open && !st2.paused && st2.shown === 'none', `收好（${st2.shown}）`)
}
