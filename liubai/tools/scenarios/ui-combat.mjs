// 战斗的界面：形一竖、笔锋墨量、锁定的点、Boss 题签、战斗提示的键名（键鼠 / 手柄）、
// 暂歇卡的招式、设置里的难度和心手（存进存档，重开还在）。
//
//   node tools/play.mjs tools/scenarios/ui-combat.mjs [--size 1280x800] [--shots 1] [--hz 60] [--only hud,boss,hints,fonts,save]
//
// 字号按 1280×800 量（新加的字都 ≥ 12px）。HUD 的变化按画布上墨的多少（alpha 之和）量，不看像素位置。
import { atHz, openLab, run, spawn } from './combat-lib.mjs'

const KEY = 'liubai.save.v2'
const r2 = (x) => Math.round(x * 100) / 100

const PAGE = `
const uc = (window.__uc = {})
uc.ink = (sel) => {
  const c = document.querySelector(sel)
  if (!c || !c.width) return 0
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
  let s = 0
  for (let i = 3; i < d.length; i += 4) s += d[i]
  return s / 255
}
/** 画布上有墨的最上、最下一行（屏幕坐标，CSS 像素）：看笔画立在哪儿 */
uc.rows = (sel) => {
  const c = document.querySelector(sel)
  if (!c || !c.width) return null
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
  let top = -1, bottom = -1
  for (let y = 0; y < c.height; y++) {
    let any = false
    for (let x = 0; x < c.width && !any; x++) any = d[(y * c.width + x) * 4 + 3] > 40
    if (any) { if (top < 0) top = y; bottom = y }
  }
  const r = c.getBoundingClientRect(), k = r.height / c.height
  return top < 0 ? null : { top: r.top + top * k, bottom: r.top + (bottom + 1) * k }
}
uc.op = (sel) => { const e = document.querySelector(sel); return e ? +getComputedStyle(e).opacity : -1 }
uc.text = (sel) => { const e = document.querySelector(sel); return e ? e.textContent : null }
/** 选中的元素里，凡是有字的，最小的字号（px） */
uc.minFont = (sel) => {
  let min = Infinity, at = ''
  for (const root of document.querySelectorAll(sel)) {
    const walk = (e) => {
      for (const n of e.childNodes) if (n.nodeType === 3 && n.textContent.trim()) {
        const f = parseFloat(getComputedStyle(e).fontSize)
        if (f < min) { min = f; at = (e.className || e.tagName) + '：' + n.textContent.trim().slice(0, 12) }
      }
      for (const c of e.children) walk(c)
    }
    walk(root)
  }
  return { min, at }
}
return true
`

export default async function (t, args = {}) {
  const only = args.only ? new Set(String(args.only).split(',')) : null
  const want = (k) => !only || only.has(k)
  // --hz 30 / 144：形、墨的淡影和淡出、题签的枯、提示的计时按别的帧率走一遍（默认 60）
  if (args.hz) atHz(t, Number(args.hz))
  const vp = await t.eval(`return [innerWidth, innerHeight]`).catch(() => [0, 0])

  if (want('hud') || want('boss') || want('hints') || want('fonts')) {
    await openLab(t, { ui: true })
    await t.eval(PAGE)
    await t.eval(`lb.god(true); lb.ai(false); return true`)
    const size = await t.eval(`return [innerWidth, innerHeight]`)
    t.expect(size[0] === 1280 && size[1] === 800, `窗口 ${size.join('×')}（字号按 1280×800 量）`)

    // ── 形一竖 ──
    if (want('hud')) {
      await run(t, 2.0)
      let st = await t.eval(`return { a: window.__uc.op('.lb-vital-shu'), b: window.__uc.op('.lb-vital-brush'), unlocked: game.player.state.inkUnlocked }`)
      t.expect(st.a === 0, `形满着：那一竖不在（不透明度 ${st.a}）`)
      t.expect(st.unlocked || st.b === 0, `笔还没湿：笔尖不在（${st.b}）`)
      await t.eval(`game.player.state.hp = game.player.state.hpMax * 0.6; return true`)
      await run(t, 0.6)
      const a60 = await t.eval(`return { op: window.__uc.op('.lb-vital-shu'), ink: window.__uc.ink('.lb-vital-shu'), rows: window.__uc.rows('.lb-vital-shu') }`)
      t.expect(a60.op > 0.9 && a60.ink > 50, `挨了打：那一竖出来了（不透明度 ${r2(a60.op)}，墨 ${Math.round(a60.ink)}）`)
      await t.eval(`game.player.state.hp = game.player.state.hpMax * 0.25; return true`)
      await run(t, 0.1)
      const ghost = await t.eval(`return window.__uc.ink('.lb-vital-shu')`)
      await run(t, 1.2)
      const a25 = await t.eval(`return window.__uc.ink('.lb-vital-shu')`)
      const rows25 = await t.eval(`return window.__uc.rows('.lb-vital-shu')`)
      t.expect(a25 < a60.ink * 0.55, `形 25%：竖短了、干了（墨 ${Math.round(a25)}，60% 时 ${Math.round(a60.ink)}）`)
      // 竖立在气那一横的高度上：短了是起笔往下落，收笔不离开那一横（不悬在半空，也不往上缩到人的腿上）；
      // 短笔的出锋短一些，下沿差几个像素
      t.expect(a60.rows && rows25 && Math.abs(rows25.bottom - a60.rows.bottom) < 8 && rows25.top > a60.rows.top + 20, `形少了：收笔还在原处（下沿 ${r2(a60.rows?.bottom)} → ${r2(rows25?.bottom)}），起笔落下来（上沿 ${r2(a60.rows?.top)} → ${r2(rows25?.top)}）`)
      t.expect(ghost > a25 * 1.15, `刚失去的那一截留一道淡影，随后干掉（刚挨打 ${Math.round(ghost)} → ${Math.round(a25)}）`)
      if (args.shots) await t.shot('ui-combat-hp25')
      await t.eval(`game.player.state.hp = game.player.state.hpMax; return true`)
      await run(t, 2.6)
      st = await t.eval(`return window.__uc.op('.lb-vital-shu')`)
      t.expect(st === 0, `回满了停一停就淡去（${st}）`)

      // ── 笔锋墨量 ──
      await t.eval(`const s = game.player.state; s.inkUnlocked = true; s.ink = s.inkMax * 0.9; return true`)
      await run(t, 1.2)
      const b90 = await t.eval(`return { op: window.__uc.op('.lb-vital-brush'), ink: window.__uc.ink('.lb-vital-brush') }`)
      t.expect(b90.op > 0.9, `笔湿了、在打：笔尖在（${r2(b90.op)}）`)
      await t.eval(`game.player.state.ink = game.player.state.inkMax * 0.1; return true`)
      await run(t, 1.2)
      const b10 = await t.eval(`return window.__uc.ink('.lb-vital-brush')`)
      t.expect(b10 < b90.ink * 0.8, `墨少了：笔尖上的墨少了（${Math.round(b90.ink)} → ${Math.round(b10)}）`)
      await t.eval(`game.player.state.ink = game.player.state.inkMax; return true`)
      await run(t, 1.2)
      const b100 = await t.eval(`return window.__uc.ink('.lb-vital-brush')`)
      t.expect(b100 > b90.ink, `墨满：笔头蓄满（${Math.round(b100)}）`)

      // ── 锁定的点 ──
      const a = await spawn(t, 'modi', 3, 1)
      await t.eval(`lb.ai(false); lb.camFocus('${a.id}'); return true`)
      await run(t, 1.0)
      const lm = await t.eval(`
        const e = document.querySelector('.lb-lockmark'), c = game.combat.lock
        const m = /translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/.exec(e.style.transform)
        const v = c.lockPoint.clone(); v.y = Math.max(v.y, c.pos.y + c.height) + 0.32; game.camera.updateMatrixWorld(); v.project(game.camera)
        return { op: +getComputedStyle(e).opacity, x: m ? +m[1] : NaN, y: m ? +m[2] : NaN, px: (v.x * 0.5 + 0.5) * innerWidth, py: (-v.y * 0.5 + 0.5) * innerHeight }`)
      t.expect(lm.op > 0.9 && Math.abs(lm.x - lm.px) < 3 && Math.abs(lm.y - lm.py) < 3, `锁上：那只头上点了一个点（不透明度 ${r2(lm.op)}，在 ${r2(lm.x)},${r2(lm.y)}，应在 ${r2(lm.px)},${r2(lm.py)}）`)
      await t.eval(`lb.camFocus(null); return true`)
      await run(t, 0.5)
      const lm2 = await t.eval(`return window.__uc.op('.lb-lockmark')`)
      t.expect(lm2 === 0, `解开：点没了（${lm2}）`)
      if (args.shots) {
        await t.eval(`const s = game.player.state; s.hp = s.hpMax * 0.45; s.ink = s.inkMax * 0.35; lb.camFocus('${a.id}'); return true`)
        await run(t, 1.0)
        await t.shot('ui-combat-hud')
        await t.eval(`const s = game.player.state; s.hp = s.hpMax; s.ink = s.inkMax; lb.camFocus(null); return true`)
      }
    }

    // ── Boss 题签 ──
    if (want('boss')) {
      const b = await spawn(t, 'mozhu', -7, -7)
      await t.eval(`lb.ai(false); game.events.emit('boss:start', { id: 'mozhu' }); return true`)
      await run(t, 4.0)
      const card = await t.eval(`return { op: window.__uc.op('.lb-boss'), name: window.__uc.text('.lb-boss-name'), line: window.__uc.text('.lb-boss-line'), by: window.__uc.text('.lb-boss-by'), ink: window.__uc.ink('.lb-boss-stroke') }`)
      t.expect(card.op > 0.9, `boss:start：题签出来了（${r2(card.op)}）`)
      t.expect(card.name === '墨猪' && card.line === '多肉微骨者，谓之墨猪。' && card.by === '卫夫人《笔阵图》', `题签：${card.name}｜${card.line}｜${card.by}`)
      await t.eval(`const c = game.combat.list.find((o) => o.id === '${b.id}'); c.ink = c.inkMax * 0.4; return true`)
      await run(t, 2.5)
      const ink40 = await t.eval(`return window.__uc.ink('.lb-boss-stroke')`)
      t.expect(ink40 < card.ink * 0.85 && ink40 > card.ink * 0.3, `墨剩四成：那一笔下半截枯成飞白，笔还在（${Math.round(card.ink)} → ${Math.round(ink40)}）`)
      if (args.shots) await t.shot('ui-combat-boss')
      // 暂歇时不显示
      await t.call('hold', 'pause', true)
      await run(t, 0.05)
      await t.call('hold', 'pause', false)
      await t.page.waitForTimeout(200)
      await t.eval(`game.ui.update?.(0.1); return true`).catch(() => {})
      const inPause = await t.eval(`return { paused: game.paused, op: window.__uc.op('.lb-boss') }`)
      t.expect(inPause.paused && inPause.op === 0, `暂歇时题签收起（${inPause.op}）`)
      await t.page.keyboard.press('Escape')
      await run(t, 0.3)
      await t.eval(`game.events.emit('boss:end', { id: 'mozhu', how: 'win' }); return true`)
      await run(t, 1.4)
      const ending = await t.eval(`return { op: window.__uc.op('.lb-boss'), ink: window.__uc.ink('.lb-boss-stroke') }`)
      await run(t, 3.5)
      const gone = await t.eval(`return window.__uc.op('.lb-boss')`)
      t.expect(ending.op > 0.5 && ending.ink < ink40, `赢了：那一笔整条枯掉（${Math.round(ink40)} → ${Math.round(ending.ink)}）`)
      t.expect(gone === 0, `然后淡出（${gone}）`)
      await t.eval(`lb.despawn('${b.id}'); return true`)
    }

    // ── 提示：键名两套、什么时候提 ──
    if (want('hints')) {
      // 含扇（fan）、坠（plunge）两条提示
      const ids = ['attack', 'lock', 'heavy', 'guard', 'dodge', 'dianhua', 'fan', 'plunge']
      const kb = { attack: '〔左键〕', lock: '〔R〕', heavy: '〔Q〕', guard: '〔右键〕', dodge: '〔C〕', dianhua: '〔左键〕', fan: '〔右键〕', plunge: '〔左键〕' }
      const pad = { attack: '〔RB〕', lock: '〔R3〕', heavy: '〔RT〕', guard: '〔LB〕', dodge: '〔B〕', dianhua: '〔RB〕', fan: '〔LB〕', plunge: '〔RB〕' }
      const html = await t.eval(`
        const h = game.ui.hints, out = { keyboard: {}, gamepad: {} }
        for (const d of ['keyboard', 'gamepad']) { game.input.device = d; for (const id of ${JSON.stringify(ids)}) out[d][id] = h.html(id).replace(/<[^>]+>/g, '') }
        game.input.device = 'keyboard'
        return out`)
      for (const id of ids) {
        t.expect(html.keyboard[id].includes(kb[id]) && html.gamepad[id].includes(pad[id]), `提示 ${id}：键鼠「${html.keyboard[id]}」 手柄「${html.gamepad[id]}」`)
      }
      // 什么时候提：清掉学过的，按事件一个个触发
      const trig = await t.eval(`
        const h = game.ui.hints, V = game.camera.position.constructor
        for (const id of ${JSON.stringify(ids)}) h.learned.delete(id)
        h.queue = []; h.active = null
        const ev = game.events, seen = {}
        const q = () => [...h.queue, h.active].filter(Boolean)
        ev.emit('combat:engage', { encounter: 'lab' }); seen.engage = q().includes('attack')
        for (let i = 0; i < 6; i++) ev.emit('combat:swing', { who: 'player', move: 'light.dian', pos: new V(), yaw: 0 })
        seen.attackLearned = h.has('attack'); seen.heavy = q().includes('heavy'); seen.lock = q().includes('lock')
        ev.emit('combat:telegraph', { owner: 'modi-x', kind: 'line', ms: 600, pos: new V() }); seen.guard = q().includes('guard')
        ev.emit('combat:telegraph', { owner: 'modi-x', kind: 'double', ms: 600, pos: new V() }); seen.dodge = q().includes('dodge')
        ev.emit('enemy:break', { id: 'modi-x', kind: 'modi', pos: new V() }); seen.dianhua = q().includes('dianhua')
        ev.emit('combat:parry', { target: 'modi-x', pos: new V(), elite: false }); seen.guardLearned = h.has('guard')
        ev.emit('combat:dodge', { pos: new V(), perfect: false }); seen.dodgeLearned = h.has('dodge')
        // 笔在版的正面滑开 → 教扇；扇中了算会了。坠一下算会了坠。
        // 开打时正在显示的走路提示收起来，“落笔”排到最前
        ev.emit('combat:hit', { attacker: 'player', target: 'ban-x', move: 'dian', amount: 0, pos: new V(), heavy: false, tucked: false, outcome: 'slid' }); seen.fan = q().includes('fan')
        ev.emit('combat:hit', { attacker: 'player', target: 'ban-x', move: 'fan', amount: 0, pos: new V(), heavy: false, tucked: false, outcome: 'hit' }); seen.fanLearned = h.has('fan')
        ev.emit('combat:plunge', { pos: new V(), height: 4 }); seen.plungeLearned = h.has('plunge')
        h.learned.delete('attack'); h.queue = ['guard']; h.active = 'jump'
        ev.emit('combat:engage', { encounter: 'lab' }); seen.attackFirst = h.queue[0] === 'attack' && h.active !== 'jump'
        h.learn('attack'); h.queue = []; h.active = null
        return seen`)
      t.expect(trig.engage && trig.attackLearned && trig.heavy && trig.lock && trig.guard && trig.dodge && trig.dianhua && trig.guardLearned && trig.dodgeLearned && trig.fan && trig.fanLearned && trig.plungeLearned && trig.attackFirst, `提示按情境出来、做了就算会了（${JSON.stringify(trig)}）`)
      // 画面上那一行跟着设备换键名：清空队列，只提“让”一条（擂台里没人出招，不会被学掉）
      await t.eval(`const h = game.ui.hints; h.queue = []; h.active = null; h.learned.delete('dodge'); h.line.hide(); return true`)
      await run(t, 1.2)
      await t.eval(`game.ui.hints.request('dodge'); return true`)
      await run(t, 1.5)
      const line = await t.eval(`return { a: game.ui.hints.active, text: document.querySelector('.lb-hint').textContent, op: window.__uc.op('.lb-hint') }`)
      await t.eval(`game.input.device = 'gamepad'; return true`)
      await run(t, 2.0)
      const line2 = await t.eval(`return { a: game.ui.hints.active, text: document.querySelector('.lb-hint').textContent }`)
      await t.eval(`game.input.device = 'keyboard'; return true`)
      t.expect(line.op > 0.5 && line.a && line.text.includes(kb[line.a]) && line2.text.includes(pad[line2.a]), `画面上：「${line.text}」→ 手柄「${line2.text}」`)
    }

    // ── 字号：新加的字 ≥ 12px（1280×800） ──
    if (want('fonts')) {
      await t.eval(`game.events.emit('boss:start', { id: 'mozhu' }); game.ui.hints.request('guard'); return true`)
      await run(t, 4)
      const f1 = await t.eval(`return [window.__uc.minFont('.lb-boss'), window.__uc.minFont('.lb-hint')]`)
      t.expect(f1[0].min >= 12, `Boss 题签最小的字 ${r2(f1[0].min)}px（${f1[0].at}）`)
      t.expect(f1[1].min >= 12, `提示最小的字 ${r2(f1[1].min)}px（${f1[1].at}）`)
      if (args.shots) await t.shot('ui-combat-card')
      await t.eval(`game.events.emit('boss:end', { id: 'mozhu', how: 'quit' }); return true`)
      // 暂歇卡的按键（有笔：擂台里在打）和设置页
      await t.call('hold', 'pause', true)
      await run(t, 0.05)
      await t.call('hold', 'pause', false)
      await t.page.waitForTimeout(500)
      const ctl = await t.eval(`return [...document.querySelectorAll('.lb-ctl')].map((e) => e.textContent)`)
      t.expect(['左键', 'Q', '右键', 'R'].every((k) => ctl.some((c) => c.startsWith(k))) && ctl.some((c) => c.includes('让')), `暂歇卡（键鼠）有招式：${ctl.join(' / ')}`)
      const f2 = await t.eval(`return window.__uc.minFont('.lb-pause-controls')`)
      t.expect(f2.min >= 12, `暂歇卡最小的字 ${r2(f2.min)}px（${f2.at}）`)
      if (args.shots) await t.shot('ui-combat-pause')
      await t.page.keyboard.press('ArrowDown')
      await t.page.keyboard.press('Enter')
      await t.page.waitForTimeout(300)
      const rows = await t.eval(`return [...document.querySelectorAll('.lb-pause-settings .lb-pause-item, .lb-pause-settings > *')].map((e) => e.textContent.replace(/\\s+/g, ''))`)
      t.expect(rows.some((r) => r.includes('难度') && r.includes('淡彩') && r.includes('设色') && r.includes('重彩')) && rows.some((r) => r.includes('心手')), `设置页有难度、心手（${rows.filter((r) => r.includes('难度') || r.includes('心手')).join(' / ')}）`)
      const f3 = await t.eval(`return window.__uc.minFont('.lb-pause-settings')`)
      t.expect(f3.min >= 12, `设置页最小的字 ${r2(f3.min)}px（${f3.at}）`)
      if (args.shots) await t.shot('ui-combat-settings')
      // 键盘走到“难度”，往右一格（设色 → 重彩）：立刻写进 assist（擂台不存档）
      for (let i = 0; i < 4; i++) await t.page.keyboard.press('ArrowDown')
      await t.page.keyboard.press('ArrowRight')
      const as = await t.eval(`return { a: { ...game.combat.assist }, d: game.save.data.combat.difficulty }`)
      t.expect(as.d === 'zhongcai' && Math.abs(as.a.window - 0.8) < 1e-9 && as.a.damageTaken === 1 && as.a.maxAttackers === 2, `重彩：窗口 ×${as.a.window}，受伤 ×${as.a.damageTaken}，同时 ${as.a.maxAttackers} 只`)
      await t.page.keyboard.press('ArrowLeft')
      await t.page.keyboard.press('ArrowLeft')
      const as2 = await t.eval(`return { a: { ...game.combat.assist }, d: game.save.data.combat.difficulty }`)
      t.expect(as2.d === 'danca' && as2.a.window === 1.5 && as2.a.damageTaken === 0.5 && as2.a.maxAttackers === 1, `淡彩：窗口 ×${as2.a.window}，受伤 ×${as2.a.damageTaken}，同时 ${as2.a.maxAttackers} 只`)
      // 心手：歇处传来 1.15 倍；关掉以后只剩难度的；再开回来
      await t.page.keyboard.press('ArrowDown')
      const xs = await t.eval(`return { on: lb.xinshou(1 + 0.03 * 5).window }`)
      await t.page.keyboard.press('ArrowRight')
      const off = await t.eval(`return { w: game.combat.assist.window, x: game.save.data.combat.xinshou }`)
      await t.page.keyboard.press('ArrowLeft')
      const back = await t.eval(`return { w: game.combat.assist.window, x: game.save.data.combat.xinshou }`)
      t.expect(Math.abs(xs.on - 1.5 * 1.15) < 1e-9 && off.w === 1.5 && !off.x && Math.abs(back.w - 1.5 * 1.15) < 1e-9 && back.x, `心手：5 个残稿 ×1.15（窗口 ${r2(xs.on)}），关掉 ${off.w}，开回 ${r2(back.w)}`)
      await t.eval(`lb.xinshou(1); return true`)
      await t.page.keyboard.press('Escape')
      await t.page.keyboard.press('Escape')
    }
  }

  // ── 真存档：难度改了，重开以后还在（不开 harness） ──
  if (want('save')) {
    const page = t.page
    const ready = () => page.waitForFunction(() => window.__lb && window.__lb.ready === true, null, { timeout: 90_000 })
    await t.open('t=0.36', { harness: false, ui: true })
    await page.evaluate((k) => localStorage.removeItem(k), KEY)
    await page.reload({ waitUntil: 'load' })
    await ready()
    await page.waitForTimeout(1500)
    await page.keyboard.press('KeyX')
    await page.waitForTimeout(4600)
    await page.keyboard.down('Space')
    await page.waitForTimeout(2200)
    await page.keyboard.up('Space')
    await page.waitForTimeout(2600)
    let st = await t.eval(`return { flow: lb.flow.phase, d: game.save.data.combat.difficulty, w: game.combat.assist.window }`)
    t.expect(st.flow === 'play' && st.d === 'sese' && st.w === 1, `新开一局：设色（窗口 ×${st.w}）`)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowRight')
    await page.waitForTimeout(200)
    const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), KEY)
    t.expect(saved && saved.combat && saved.combat.difficulty === 'zhongcai' && saved.combat.xinshou === false, `设置里改成重彩、关心手，写进存档（${saved && JSON.stringify(saved.combat)}）`)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    // 打着的时候改：只改存档里这两项，不把打到一半的位置存进去
    const before = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), KEY)
    // 内存里的存档改一个记号（当作“打到一半、还没该存的状态”），看它会不会被带进 localStorage
    await t.eval(`game.combat.setEngaged('ui-combat'); game.save.data.playTime = 424242; return true`)
    await page.waitForTimeout(400)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowLeft')
    await page.waitForTimeout(200)
    const mid = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), KEY)
    t.expect(mid.combat.difficulty === 'sese' && mid.playTime !== 424242 && mid.playTime === before.playTime, `打着的时候改成设色：存档里只改了难度，别的没带进去（playTime ${mid.playTime}，内存里是 424242）`)
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await t.eval(`game.combat.setEngaged(null); return true`)
    // 重开
    await page.reload({ waitUntil: 'load' })
    await ready()
    await page.waitForTimeout(1500)
    st = await t.eval(`return { d: game.save.data.combat.difficulty, x: game.save.data.combat.xinshou, a: { ...game.combat.assist } }`)
    t.expect(st.d === 'zhongcai' && st.x === false && Math.abs(st.a.window - 0.8) < 1e-9, `重开以后还是重彩、心手关（窗口 ×${st.a.window}）`)
    await page.evaluate((k) => localStorage.removeItem(k), KEY)
  }
  void vp
}
