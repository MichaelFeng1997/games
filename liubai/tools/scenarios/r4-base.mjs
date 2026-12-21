// 战斗基础层的检查：类型与系统表、pace、存档 v2、输入、事件表、控制器钩子、各空壳、调试接口、擂台。
//   node tools/play.mjs tools/scenarios/r4-base.mjs [--hz 30,60,144] [--only tables,state,pace,save,input,hook,shells,lab,world,edge]
//
// 各段（--only 可挑）：
//   tables   新事件在 GameEvents、audio 的 EVENTS、pilot 的 EVENT_NAMES 里都有（读源文件）；系统顺序与 paced 标记
//   state    PlayerState 的新字段与初值；lb.* 都能调
//   pace     没有 hold 时 paced 与非 paced 系统拿到的 dt 逐位相同；hold(100) 让 paced 系统少走 100 毫秒；
//            重叠的 hold 取最强的、不相加；hold 不改 env.timeOfDay（与不 hold 的一遍逐位相同）。每个帧率各跑一遍
//   save     v1 → v2 补齐全部字段；version 7 的档丢掉、不报错；坏 JSON 也一样；真开一次（不是 harness）读 v1 的档
//   input    第一下左键只用来锁指针；锁住后左 / 右 / 中键 = 轻笔 / 撑 / 回正；没有右键菜单；Q = 重笔；
//            手柄 LT / L3 = 疾行，RB / RT / LB / R3 = 轻笔 / 重笔 / 撑 / 回正，RB 不再是疾行；lb.hold 默认按下
//   hook     钩子返回 null 与没设钩子逐位相同；vel / turnLock / noJump / speedScale / yaw 都管用
//   shells   spawn 四种疵（懒加载表）、同步进 list 并发 enemy:spawn；打破 → enemy:break → 淡去 enemy:resolve；
//            令牌最多 2（形 < 30% 时 1）；god、ai、tune、assist.damageTaken；预警进度按 pacedNow 走、顿时停；
//            player.hurt / player:hurt / player:fall；setEngaged 的事件
//   lab      ?lab=combat 载入、白盒在、假靶子每 2 秒横扫、每 5 秒冲撞，预警到出手 600 / 900 毫秒（每个帧率）；&hud=ms
//   world    笔：提笔发 brush:take（演完、略过各一次）；state.brushDrawn 时腰间的笔藏起来；交战中不自动存档；
//            ?posekit=1 才载入 posekit；同样的输入跑两遍结果相同（擂台 + 墨滴）
//   edge     边角：翻沿时顿住不出 NaN、不被送回；spawnSync；遍历时增删疵；同 id 顶替不动新的令牌；过场里预警的钟停

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ROOT } from '../lib.mjs'
import { LAB, atHz, events, install, lastSeq, measure, openLab, run, spawn, substepMs, tap } from './combat-lib.mjs'

/** 最初定的 23 个事件 */
const EVENTS_05 = [
  'brush:take', 'brush:wet', 'combat:engage', 'combat:disengage', 'combat:swing', 'combat:hit', 'combat:guard', 'combat:parry',
  'combat:dodge', 'combat:plunge', 'combat:telegraph', 'pace:baimiao', 'enemy:spawn', 'enemy:break', 'enemy:resolve',
  'player:hurt', 'player:fall', 'player:revive', 'boss:start', 'boss:phase', 'boss:end', 'rest:use', 'draft:fix',
]
/** 后来加的三个：四张表里也都要有 */
const EVENTS_LATER = ['telegraph:scratch', 'enemy:alert', 'enemy:ink']
/** 系统顺序（'colliders' 是合并碰撞体的一步，不是系统，不在 game.systems 里：它夹在 arenas 与 nav 之间，另外从 systems.ts 读） */
const ORDER = [
  'render-tex', 'world', 'interact', 'env', 'pigments', 'props', 'water', 'strokes', 'drafts', 'seats', 'arenas',
  'nav', 'player', 'enemies', 'combat', 'telegraph', 'encounters', 'boat', 'stones', 'fx', 'combat-fx', 'audio', 'ui', 'flow', 'guide', 'lab',
]
const PACED = ['player', 'enemies', 'combat', 'telegraph']

const r1 = (x) => Math.round(x * 10) / 10

/** 源文件里某个数组字面量的全部字符串 */
function arrayStrings(file, marker) {
  const src = readFileSync(resolve(ROOT, file), 'utf8')
  const m = src.indexOf(marker)
  if (m < 0) return null
  const i = src.indexOf('= [', m)
  const j = src.indexOf(']', i)
  return [...src.slice(i, j).matchAll(/'([^']+)'/g)].map((m) => m[1])
}

export default async function (t, args = {}) {
  const HZ = String(args.hz || '30,60,144').split(',').map(Number)
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)

  // ───────────── 表 ─────────────
  if (want('tables')) {
    console.log('— 事件表与系统表 —')
    const audio = arrayStrings('src/audio/index.ts', 'const EVENTS')
    const pilot = arrayStrings('tools/video/pilot.js', 'EVENT_NAMES = [')
    const types = arrayStrings('src/core/types.ts', 'export const COMBAT_EVENTS = [')
    const typesSrc = readFileSync(resolve(ROOT, 'src/core/types.ts'), 'utf8')
    const gameEvents = typesSrc.slice(typesSrc.indexOf('export interface GameEvents'), typesSrc.indexOf('export type DisengageReason'))
    const miss = (list) => [...EVENTS_05, ...EVENTS_LATER].filter((n) => !list?.includes(n))
    t.expect(audio && miss(audio).length === 0, `audio/index.ts 的 EVENTS 有全部 23 + 3 个新事件（缺 ${miss(audio).join(',') || '无'}）`)
    t.expect(pilot && miss(pilot).length === 0, `video/pilot.js 的 EVENT_NAMES 有全部 23 + 3 个新事件（缺 ${miss(pilot).join(',') || '无'}）`)
    t.expect(types && miss(types).length === 0 && types.length === 23 + EVENTS_LATER.length, `types.ts 的 COMBAT_EVENTS 正好是这 23 个加后来的 ${EVENTS_LATER.length} 个（${types?.length}）`)
    const notInGE = [...EVENTS_05, ...EVENTS_LATER].filter((n) => !gameEvents.includes(`'${n}':`))
    t.expect(notInGE.length === 0, `GameEvents 里都有（缺 ${notInGE.join(',') || '无'}）`)

    await t.open('t=0.4')
    const sys = await t.eval(`return game.systems.map((s) => [s.name, !!s.paced])`)
    const names = sys.map((s) => s[0])
    t.expect(JSON.stringify(names) === JSON.stringify(ORDER), `系统顺序（${names.join(' ')}）`)
    const paced = sys.filter((s) => s[1]).map((s) => s[0])
    t.expect(JSON.stringify(paced) === JSON.stringify(PACED), `paced 的系统只有 ${PACED.join('、')}（${paced.join('、')}）`)
    const srcOrder = [...readFileSync(resolve(ROOT, 'src/core/systems.ts'), 'utf8').matchAll(/^\s*\['([a-z-]+)',/gm)].map((m) => m[1])
    const ci = srcOrder.indexOf('colliders')
    t.expect(srcOrder[ci - 1] === 'arenas' && srcOrder[ci + 1] === 'nav', `碰撞体在 arenas 之后、nav 之前合并（${srcOrder.slice(ci - 1, ci + 2).join(' → ')}）`)
    const failed = await t.eval(`return [...game.failed]`)
    t.expect(failed.length === 0, `没有系统初始化失败（${failed.join(',') || '无'}）`)
  }

  // ───────────── 初值与调试接口 ─────────────
  if (want('state')) {
    console.log('— PlayerState 新字段、lb.* —')
    await t.open('t=0.4')
    const c = await t.call('combat')
    const p = c.player
    const init = { hp: 100, hpMax: 100, ink: 100, inkMax: 100, inkUnlocked: false, action: null, actionT: 0, iframe: false, guarding: false, fade: 0, brushDrawn: false }
    const bad = Object.entries(init).filter(([k, v]) => p[k] !== v)
    t.expect(bad.length === 0, `PlayerState 新字段的初值（不对的：${bad.map(([k]) => `${k}=${p[k]}`).join(',') || '无'}）`)
    t.expect(c.engaged === false && c.encounter === null && c.tokens.length === 0 && c.god === false && c.ai === true, '开局：没交战、没令牌、god 关、AI 开')
    t.expect(c.assist.window === 1 && c.assist.damageTaken === 1 && c.assist.maxAttackers === 2, `assist 默认 ${JSON.stringify(c.assist)}`)
    t.expect(c.list.length === 1 && c.list[0].id === 'player', `主角登记为参战者（${c.list.map((x) => x.id).join(',')}）`)
    const fns = await t.eval(`return ['spawn','enemy','despawn','enemies','combat','combatEvents','god','ai','tune','pace','lab','hold'].filter((k) => typeof lb[k] !== 'function')`)
    t.expect(fns.length === 0, `lb.spawn / enemies / combat / god / ai / tune / pace / lab / combatEvents 都在（缺 ${fns.join(',') || '无'}）`)
    const r = await t.eval(`
      const out = { god: lb.god(true), god0: lb.god(false), ai: lb.ai(false), ai1: lb.ai(true) }
      out.tune = lb.tune('dian', { damage: 9 }).damage; lb.tune('dian', { damage: 8 })
      out.pace = lb.pace(); out.enemies = lb.enemies(); out.lab = lb.lab()
      out.apis = [typeof game.combat, typeof game.enemies, typeof game.encounters, typeof game.pace.hold, typeof game.player.hurt, typeof game.player.setActionHook]
      return out`)
    t.expect(r.god === true && r.god0 === false && r.ai === false && r.ai1 === true, 'lb.god / lb.ai 开关')
    t.expect(r.tune === 9, `lb.tune 改得动（dian.damage → ${r.tune}）`)
    t.expect(r.pace.scale === 1 && r.pace.holding === false && Array.isArray(r.pace.holds), `lb.pace() ${JSON.stringify(r.pace).slice(0, 80)}`)
    t.expect(Array.isArray(r.enemies) && r.enemies.length === 0 && r.lab.active === false, 'lb.enemies() 空、不在擂台')
    t.expect(r.apis.every((x) => x === 'object' || x === 'function'), `g.combat / enemies / encounters / pace / player.hurt / setActionHook（${r.apis.join(',')}）`)
  }

  // ───────────── pace ─────────────
  if (want('pace')) {
    console.log('— pace —')
    const PROBES = `
      // 两个探针系统排在最后：一个 paced、一个不是，各自累加三处收到的 dt
      const mk = (paced) => ({ name: paced ? 'probe-paced' : 'probe-real', paced, u: 0, f: 0, l: 0, fn: 0,
        update(dt) { this.u += dt }, fixedUpdate(dt) { this.f += dt; this.fn++ }, lateUpdate(dt) { this.l += dt } })
      window.__P = mk(true); window.__R = mk(false)
      game.systems.push(window.__P, window.__R)
      window.__zero = () => { for (const p of [window.__P, window.__R]) { p.u = 0; p.f = 0; p.l = 0; p.fn = 0 } }
      return 1`
    const res = await atHz(HZ, async (hz) => {
      await t.open('t=0.4')
      await install(t)
      await t.eval(PROBES)
      await run(t, 0.5, hz)
      // 1) 没有 hold：逐位相同
      await t.eval(`window.__zero()`)
      await run(t, 1, hz)
      const a = await t.eval(`const P = window.__P, R = window.__R; return { u: [P.u, R.u], f: [P.f, R.f], l: [P.l, R.l], n: P.fn }`)
      // 2) hold(100)
      await t.eval(`window.__zero(); game.pace.hold(100)`)
      await run(t, 1, hz)
      const b = await t.eval(`const P = window.__P, R = window.__R; return { u: R.u - P.u, f: R.f - P.f, l: R.l - P.l, holding: game.pace.holding }`)
      // 3) 重叠：hold(100) + hold(60) → 只少 100；hold(100, 0.5) + hold(50, 0) → 少 50 + 25
      await t.eval(`window.__zero(); game.pace.hold(100); game.pace.hold(60)`)
      await run(t, 1, hz)
      const c = await t.eval(`return window.__R.f - window.__P.f`)
      await t.eval(`window.__zero(); game.pace.hold(100, 0.5); game.pace.hold(50, 0)`)
      await run(t, 1, hz)
      const d = await t.eval(`return window.__R.f - window.__P.f`)
      // 4) 在一个子步里 hold：从下一个子步起算
      await t.eval(`
        window.__zero()
        const P = window.__P
        let k = 0
        window.__hk = { name: 'probe-hold', fixedUpdate() { if (++k === 3) game.pace.hold(40) } }
        game.systems.push(window.__hk)`)
      await run(t, 0.5, hz)
      const e = await t.eval(`game.systems.splice(game.systems.indexOf(window.__hk), 1); return window.__R.f - window.__P.f`)
      // 5) 预警的进度在顿的时候停
      const tele = await t.eval(`
        const h = game.combat.telegraph({ owner: 'probe', kind: 'line', ms: 500 })
        const p0 = h.progress
        window.__cb.run(0.25, ${hz})
        const p1 = h.progress
        game.pace.hold(200)
        window.__cb.run(0.1, ${hz})
        const p2 = h.progress
        window.__cb.run(0.2, ${hz})
        const p3 = h.progress
        window.__cb.run(0.5, ${hz})
        const p4 = h.progress
        h.cancel()
        return [p0, p1, p2, p3, p4]`)
      return { a, b, c, d, e, tele }
    })
    for (const hz of HZ) {
      const { a, b, c, d, e, tele } = res[hz]
      t.expect(a.u[0] === a.u[1] && a.f[0] === a.f[1] && a.l[0] === a.l[1], `${hz} Hz 没有 hold：paced 与非 paced 的 dt 逐位相同（update ${a.u[0]} / fixed ${a.f[0]}，${a.n} 子步）`)
      const ok = (x, y) => Math.abs(x - y) < 1e-6
      t.expect(ok(b.u, 0.1) && ok(b.f, 0.1) && ok(b.l, 0.1) && !b.holding, `${hz} Hz hold(100)：paced 少走 100 毫秒（update ${r1(b.u * 1000)} / fixed ${r1(b.f * 1000)} / late ${r1(b.l * 1000)}）`)
      t.expect(ok(c, 0.1), `${hz} Hz hold(100) + hold(60)：少 ${r1(c * 1000)} 毫秒（取最强，不是 160）`)
      t.expect(ok(d, 0.075), `${hz} Hz hold(100, 0.5) + hold(50, 0)：少 ${r1(d * 1000)} 毫秒（前 50 停、后 50 半速 = 75）`)
      t.expect(ok(e, 0.04), `${hz} Hz 子步里起的 hold(40)：少 ${r1(e * 1000)} 毫秒`)
      const [p0, p1, p2, p3, p4] = tele
      // 0.25 秒按整帧走：30 Hz 是 8 帧 = 266.7 毫秒；顿 200 毫秒里走 0.1 秒不动；再走 0.2 秒，其中 0.1 秒还在顿
      const e1 = (Math.round(0.25 * hz) / hz) * 2
      const e3 = e1 + ((Math.round(0.1 * hz) + Math.round(0.2 * hz)) / hz - 0.2) * 2
      t.expect(p0 === 0 && Math.abs(p1 - e1) < 1e-6 && p2 === p1 && Math.abs(p3 - e3) < 1e-6 && p4 === 1, `${hz} Hz 预警进度 0 → ${p1.toFixed(3)} → 顿时停在 ${p2.toFixed(3)} → ${p3.toFixed(3)}（应 ${e3.toFixed(3)}）→ ${p4}`)
    }
    // 6) hold 不改昼夜：同样走 3 秒，一遍中途 hold(100)，一遍不 hold
    for (const hz of HZ) {
      const go = async (withHold) => {
        await t.open('t=0.4')
        await install(t)
        await t.eval(`lb.setTimeScale(40); return 1`)
        await run(t, 0.5, hz)
        if (withHold) await t.eval(`game.pace.hold(100)`)
        await run(t, 2.5, hz)
        return t.eval(`return { tod: game.env.timeOfDay, pn: game.pace.pacedNow, now: game.pace.now }`)
      }
      const x = await go(false)
      const y = await go(true)
      t.expect(x.tod === y.tod, `${hz} Hz hold(100) 不改昼夜：${x.tod} vs ${y.tod}`)
      t.expect(Math.abs(x.now - y.now) < 1e-9 && Math.abs(x.pn - y.pn - 100) < 1e-6, `${hz} Hz pacedNow 少 ${r1(x.pn - y.pn)} 毫秒，now 一样`)
    }
  }

  // ───────────── 存档 v2 ─────────────
  if (want('save')) {
    console.log('— 存档 v2 —')
    await t.open('t=0.4')
    const r = await t.eval(`
      const S = await import('/src/core/save.ts')
      localStorage.clear()
      const v1 = { version: 1, pigments: ['green'], pos: [1, 2, 3], yaw: 0.5, timeOfDay: 0.41, landmarks: ['home'], trail: [1, 2, 3, 4],
        introDone: true, endingDone: false, staminaMax: 120, brush: true, strokes: { 'zhandao': 'ff' }, playTime: 33 }
      localStorage.setItem('liubai.save.v1', JSON.stringify(v1))
      const a = S.createSave(true)
      const out = { key: S.SAVE_KEY, ver: S.SAVE_VERSION, a: JSON.parse(JSON.stringify(a.data)) }
      a.commit()
      out.v2 = JSON.parse(localStorage.getItem('liubai.save.v2') || 'null')
      out.v1kept = localStorage.getItem('liubai.save.v1') !== null
      // v2 的键优先
      out.again = S.createSave(true).data.version
      // version 7：丢掉，不报错（v1 也不再读）
      localStorage.setItem('liubai.save.v2', JSON.stringify({ version: 7, pigments: ['blue'], pos: [9, 9, 9] }))
      let threw = false, b
      try { b = S.createSave(true).data } catch (e) { threw = true }
      out.seven = { threw, data: JSON.parse(JSON.stringify(b)), def: S.defaultSave() }
      // 坏 JSON
      localStorage.setItem('liubai.save.v2', '{oops')
      out.broken = JSON.parse(JSON.stringify(S.createSave(true).data))
      // v2 的键里放着 version 1 的数据（老测试这么写）：也迁移
      localStorage.setItem('liubai.save.v2', JSON.stringify(v1))
      out.v1inV2 = JSON.parse(JSON.stringify(S.createSave(true).data))
      // v2 缺了 rests.known / combat 的某些字段：补
      localStorage.setItem('liubai.save.v2', JSON.stringify({ ...S.defaultSave(), combat: { hpMax: 130 }, rests: { last: 'r1' } }))
      out.partial = JSON.parse(JSON.stringify(S.createSave(true).data))
      // reset 两个键都删
      const c = S.createSave(true); c.reset()
      out.afterReset = [localStorage.getItem('liubai.save.v2'), localStorage.getItem('liubai.save.v1')]
      localStorage.clear()
      return out`)
    const a = r.a
    const combat0 = { hpMax: 100, inkUnlocked: false, difficulty: 'sese', xinshou: true }
    t.expect(r.key === 'liubai.save.v2' && r.ver === 2, `键 ${r.key}，版本 ${r.ver}`)
    t.expect(a.version === 2, `v1 → v2：version ${a.version}`)
    t.expect(JSON.stringify(a.pos) === '[1,2,3]' && a.pigments[0] === 'green' && a.staminaMax === 120 && a.brush === true && a.strokes.zhandao === 'ff' && a.playTime === 33 && a.landmarks[0] === 'home' && a.trail.length === 4 && a.introDone === true,
      'v1 的字段原样留着（pos、颜料、气、笔、炭稿、行迹、玩了多久）')
    t.expect(JSON.stringify(a.combat) === JSON.stringify(combat0), `补上 combat ${JSON.stringify(a.combat)}`)
    t.expect(JSON.stringify(a.blight) === '{}' && JSON.stringify(a.bosses) === '{}' && JSON.stringify(a.rests) === '{"last":"","known":[]}', `补上 blight / bosses / rests ${JSON.stringify([a.blight, a.bosses, a.rests])}`)
    t.expect(r.v2 && r.v2.version === 2 && r.v2.combat && r.v2.brush === true && r.v1kept, '写到 v2 的键；v1 的键留着当备份')
    t.expect(r.again === 2, '之后读 v2 的键')
    t.expect(!r.seven.threw && JSON.stringify(r.seven.data) === JSON.stringify(r.seven.def), `version 7 的档丢掉、从头开始、不报错（pos ${JSON.stringify(r.seven.data.pos)}）`)
    t.expect(r.broken.version === 2 && r.broken.pos === null, '坏 JSON：从头开始')
    t.expect(r.v1inV2.version === 2 && r.v1inV2.combat?.hpMax === 100 && r.v1inV2.brush === true, 'v2 的键里是 version 1 的数据：也迁移')
    t.expect(r.partial.combat.hpMax === 130 && r.partial.combat.difficulty === 'sese' && r.partial.rests.last === 'r1' && Array.isArray(r.partial.rests.known), `缺字段的 v2 档补齐 ${JSON.stringify([r.partial.combat, r.partial.rests])}`)
    t.expect(r.afterReset[0] === null && r.afterReset[1] === null, 'reset 删掉两个键')

    // 真开一次：不是 harness，读 v1 的档
    // 游戏在关页面、刷新时会存一次（flow.ts saveNow）。原来先真开一局、在它上面摆 v1 的档、再刷新：
    // 刷新那一下这一局把自己的 v2 存档写了回去，v1 就读不到了。改成在试玩模式（不读写存档）的页面上摆好，再真开
    await t.open('t=0.4')
    const page = t.page
    const sp = await t.eval(`const p = game.world.layout.spawn.pos; return [p.x, p.z]`)
    const y = await t.call('heightAt', sp[0] + 3, sp[1] - 3)
    await page.evaluate(([x, y, z]) => {
      localStorage.clear()
      localStorage.setItem('liubai.save.v1', JSON.stringify({ version: 1, pigments: [], pos: [x, y, z], yaw: 0, timeOfDay: 0.4, landmarks: [], trail: [], introDone: true, endingDone: false, staminaMax: 140, brush: true }))
    }, [sp[0] + 3, y + 0.1, sp[1] - 3])
    await t.open('t=0.4&skipIntro=1', { harness: false })
    const live = await t.eval(`
      const s = game.player.state, d = game.save.data
      game.save.commit()
      const v2 = JSON.parse(localStorage.getItem('liubai.save.v2') || 'null')
      localStorage.clear()
      return { ver: d.version, combat: d.combat, staminaMax: s.staminaMax, hp: s.hp, hpMax: s.hpMax, pos: [s.position.x, s.position.z], v2: v2 && v2.version }`)
    t.expect(live.ver === 2 && live.combat?.hpMax === 100 && live.staminaMax === 140, `真开：读到 v1 的档并迁移（version ${live.ver}，气 ${live.staminaMax}）`)
    t.expect(Math.hypot(live.pos[0] - sp[0] - 3, live.pos[1] - sp[1] + 3) < 1.5, `真开：人在存档的位置（${live.pos.map(r1).join(',')}）`)
    t.expect(live.hp === 100 && live.hpMax === 100 && live.v2 === 2, '真开：形 = save.combat.hpMax；commit 写 v2')
  }

  // ───────────── 输入 ─────────────
  if (want('input')) {
    console.log('— 输入 —')
    await t.open('t=0.4')
    const r = await t.eval(`
      const { Input } = await import('/src/core/input.ts')
      const inp = new Input(game.canvas, { pointerLock: true })
      const md = (b) => window.dispatchEvent(new MouseEvent('mousedown', { button: b }))
      const mu = (b) => window.dispatchEvent(new MouseEvent('mouseup', { button: b }))
      const poll = () => inp.poll(1 / 60)
      const out = {}
      // 没锁住：左键只用来锁指针
      md(0); poll(); out.unlocked = inp.down('attack'); mu(0); poll()
      // 锁住了（模拟 pointerlockchange 之后）
      inp.locked = true
      md(0); poll(); out.left = [inp.down('attack'), inp.pressed('attack')]; mu(0); poll(); out.leftUp = inp.down('attack')
      md(2); poll(); out.right = inp.down('guard'); mu(2); poll()
      md(1); poll(); out.middle = inp.down('recenter'); mu(1); poll()
      // 快点一下（同一帧里按下又松开）也算一次
      md(0); mu(0); poll(); out.quick = inp.pressed('attack'); poll()
      // 右键菜单
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      document.body.dispatchEvent(ev); out.ctxBody = ev.defaultPrevented
      const ev2 = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      game.canvas.dispatchEvent(ev2); out.ctxCanvas = ev2.defaultPrevented
      // Q = 重笔
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ' })); poll(); out.q = inp.down('heavy')
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyQ' })); poll()
      // 手柄
      const pad = { connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) }
      const real = navigator.getGamepads
      navigator.getGamepads = () => [pad]
      const only = (i) => { pad.buttons.forEach((b, k) => { b.pressed = k === i; b.value = k === i ? 1 : 0 }); poll()
        return ['sprint', 'attack', 'heavy', 'guard', 'recenter', 'jump', 'drop'].filter((b) => inp.down(b)) }
      out.pad = { 6: only(6), 10: only(10), 5: only(5), 7: only(7), 4: only(4), 11: only(11), none: only(-1) }
      navigator.getGamepads = real
      // lb.hold 默认按下
      lb.hold('attack'); lb.hold('heavy'); lb.hold('guard'); game.step(1 / 60)
      out.hold = ['attack', 'heavy', 'guard'].map((b) => game.input.down(b))
      lb.hold('attack', false); lb.hold('heavy', false); lb.hold('guard', false); game.step(1 / 60)
      out.release = ['attack', 'heavy', 'guard'].map((b) => game.input.down(b))
      return out`)
    t.expect(r.unlocked === false, '没锁指针时，左键不算轻笔（只用来锁指针）')
    t.expect(r.left[0] && r.left[1] && !r.leftUp, '锁住后左键 = 轻笔（按下、松开）')
    t.expect(r.right === true && r.middle === true, '右键 = 撑，中键 = 回正')
    t.expect(r.quick === true, '同一帧里按下又松开的一下左键也算')
    t.expect(r.ctxBody && r.ctxCanvas, '没有右键菜单（页面、画布都拦了）')
    t.expect(r.q === true, 'Q = 重笔')
    const pad = r.pad
    const is = (k, v) => JSON.stringify(pad[k]) === JSON.stringify(v)
    t.expect(is(6, ['sprint']) && is(10, ['sprint']), `手柄 LT、L3 = 疾行（${JSON.stringify([pad[6], pad[10]])}）`)
    t.expect(is(5, ['attack']) && is(7, ['heavy']) && is(4, ['guard']) && is(11, ['recenter']) && is('none', []), `RB 轻笔、RT 重笔、LB 撑、R3 回正，RB 不再疾行（${JSON.stringify(pad)}）`)
    t.expect(r.hold.every(Boolean) && !r.release.some(Boolean), 'lb.hold(按钮) 默认按下；attack / heavy / guard 都是虚拟键')
  }

  // ───────────── 控制器钩子 ─────────────
  if (want('hook')) {
    console.log('— 控制器钩子 —')
    const trace = async (hook) => {
      await t.open('t=0.4')
      if (hook) await t.eval(`game.player.setActionHook(${hook}); return 1`)
      return t.eval(`
        const out = []
        const s = game.player.state
        const seq = [[0, 1, 0.8], [1, 0.4, 0.6], [-0.7, -0.3, 0.6], [0, 1, 1.2]]
        lb.hold('sprint', true)
        for (const [x, y, sec] of seq) {
          lb.move(x, y)
          for (let i = 0; i < Math.round(sec * 60); i++) { game.step(1 / 60); out.push([s.position.x, s.position.y, s.position.z, s.yaw, s.velocity.x, s.velocity.z, s.stamina]) }
        }
        lb.hold('sprint', false); lb.hold('jump', true); game.step(1 / 60); lb.hold('jump', false)
        for (let i = 0; i < 60; i++) { game.step(1 / 60); out.push([s.position.x, s.position.y, s.position.z, s.yaw, s.velocity.x, s.velocity.z, s.stamina]) }
        lb.move(0, 0)
        return out`)
    }
    const a = await trace(null)
    const b = await trace('() => null')
    const same = a.length === b.length && a.every((row, i) => row.every((v, k) => v === b[i][k]))
    t.expect(same, `钩子返回 null 与没设钩子逐位相同（${a.length} 步，终点 ${a[a.length - 1].slice(0, 3).map(r1).join(',')}）`)
    const moved = Math.hypot(a[a.length - 1][0] - a[0][0], a[a.length - 1][2] - a[0][2])
    t.expect(moved > 5, `（这一段确实在跑：走了 ${r1(moved)} 米、跳了一下）`)

    await t.open('t=0.4')
    const r = await t.eval(`
      const s = game.player.state
      const P = game.player
      const go = (sec) => { for (let i = 0; i < Math.round(sec * 60); i++) game.step(1 / 60) }
      const at = () => [s.position.x, s.position.z]
      const out = {}
      go(0.5)
      // vel = 0：推着摇杆也不动
      P.setActionHook(() => ({ vel: { x: 0, z: 0 } }))
      let p0 = at(); lb.move(0, 1); go(0.6); let p1 = at()
      out.velZero = Math.hypot(p1[0] - p0[0], p1[1] - p0[1])
      // vel 给定：按给的速度走（2 m/s 朝 +x）
      P.setActionHook(() => ({ vel: { x: 2, z: 0 } }))
      p0 = at(); go(1); p1 = at()
      out.velGiven = [p1[0] - p0[0], p1[1] - p0[1]]
      // turnLock：往旁边推，朝向不变
      P.setActionHook(() => ({ turnLock: true }))
      const y0 = s.yaw; lb.move(1, 0); go(0.6); out.turnLock = Math.abs(s.yaw - y0)
      // yaw + turnRate Infinity：立刻转到
      P.setActionHook(() => ({ yaw: 1.234, turnRate: Infinity, vel: { x: 0, z: 0 } }))
      lb.move(0, 0); go(1 / 60); out.yaw = s.yaw
      // noJump：按跳不跳
      P.setActionHook(() => ({ noJump: true }))
      go(0.3)
      lb.hold('jump', true); go(1 / 60); lb.hold('jump', false); go(0.3)
      out.noJump = [s.move, s.grounded]
      // speedScale 0.5：比平常慢一半上下
      P.setActionHook(null)
      lb.move(0, 1); go(1.2); p0 = at(); go(1); p1 = at()
      out.walk = Math.hypot(p1[0] - p0[0], p1[1] - p0[1])
      P.setActionHook(() => ({ speedScale: 0.5 }))
      go(1.2); p0 = at(); go(1); p1 = at()
      out.half = Math.hypot(p1[0] - p0[0], p1[1] - p0[1])
      // 撤掉钩子：恢复
      P.setActionHook(null)
      go(1.2); p0 = at(); go(1); p1 = at()
      out.back = Math.hypot(p1[0] - p0[0], p1[1] - p0[1])
      // 钩子抛错：撤掉、warn 一声，不进 console.error
      P.setActionHook(() => { throw new Error('probe') })
      go(0.1)
      out.afterThrow = game.player.state.move
      lb.move(0, 0)
      return out`)
    t.expect(r.velZero < 0.05, `vel = 0：推着摇杆也不动（${r.velZero.toFixed(3)} 米）`)
    t.expect(Math.abs(r.velGiven[0] - 2) < 0.15 && Math.abs(r.velGiven[1]) < 0.15, `vel = (2, 0)：1 秒走了 (${r.velGiven.map((v) => v.toFixed(2)).join(', ')})`)
    t.expect(r.turnLock < 1e-6, `turnLock：朝向不变（变了 ${r.turnLock}）`)
    t.expect(Math.abs(r.yaw - 1.234) < 1e-9, `yaw 1.234 + turnRate Infinity：一步到（${r.yaw}）`)
    t.expect(r.noJump[0] === 'ground' && r.noJump[1], `noJump：按跳不跳（${r.noJump.join(',')}）`)
    t.expect(r.half > r.walk * 0.4 && r.half < r.walk * 0.6, `speedScale 0.5：${r.half.toFixed(2)} 米/秒（平常 ${r.walk.toFixed(2)}）`)
    t.expect(Math.abs(r.back - r.walk) < 0.05, `撤掉钩子：恢复 ${r.back.toFixed(2)}`)
    t.expect(r.afterThrow === 'ground', '钩子抛错被撤掉（只 warn）')
  }

  // ───────────── 空壳：疵、战斗 ─────────────
  if (want('shells')) {
    console.log('— 疵与战斗的空壳 —')
    await openLab(t)
    await t.eval(`window.__cb.place(0, 12); lb.god(true); return 1`)
    await run(t, 0.3)
    // 生成：同步进 list、同步发 enemy:spawn
    const sync = await t.eval(`
      const seq0 = (lb.combatEvents(0).slice(-1)[0] || { seq: 0 }).seq
      const p = lb.spawn('modi', 6, 14)
      const inList = lb.enemies().length
      const ev = lb.combatEvents(seq0).filter((e) => e.name === 'enemy:spawn')
      const snap = await p
      return { inList, ev: ev.map((e) => e.payload), snap }`)
    t.expect(sync.inList === 1 && sync.ev.length === 1 && sync.ev[0].id === sync.snap.id && sync.ev[0].kind === 'modi', `spawn 同步：返回前已在 list、已发 enemy:spawn ${JSON.stringify(sync.ev)}`)
    t.expect(sync.snap.kind === 'modi' && sync.snap.state === 'idle' && sync.snap.id === 'modi-1' && Math.abs(sync.snap.pos[1] - LAB.y) < 0.01, `lb.spawn('modi') → ${JSON.stringify(sync.snap)}`)
    const kinds = []
    for (const k of ['ban', 'guijiao', 'mozhu']) kinds.push(await spawn(t, k, -10 - kinds.length * 4, 14, { id: `probe-${k}` }))
    t.expect(kinds.every((s, i) => s.kind === ['ban', 'guijiao', 'mozhu'][i] && s.id === `probe-${s.kind}`), `懒加载表：版、圭角、墨猪都生得出来（${kinds.map((s) => s.id).join(',')}）`)
    const onStep = await spawn(t, 'modi', LAB.step.x, LAB.step.z, { id: 'probe-step' })
    t.expect(Math.abs(onStep.pos[1] - (LAB.y + LAB.step.h)) < 0.01, `生在坎上：脚底 y = ${onStep.pos[1]}（坎顶 ${LAB.y + LAB.step.h}）`)
    await t.eval(`for (const id of ['probe-ban', 'probe-guijiao', 'probe-mozhu', 'probe-step']) lb.despawn(id); return 1`)
    t.expect((await t.call('enemies')).length === 1, 'despawn 拿掉了')

    // AI 关：站着不动
    await t.eval(`lb.ai(false); window.__cb.place(4.5, 14.5, 1, 0); return 1`)
    await run(t, 3)
    let en = (await t.call('enemies'))[0]
    t.expect(en.state === 'idle' && Math.abs(en.pos[0] - 6) < 0.01, `lb.ai(false)：墨滴站着（${en.state}，x ${en.pos[0]}）`)
    // AI 开：走近、起预警、出手
    await t.call('ai', true)
    const seqA = await lastSeq(t)
    await run(t, 3)
    const evA = await events(t, { since: seqA, where: (e) => e.payload.owner === 'modi-1' || e.payload.who === 'modi-1' || e.payload.attacker === 'modi-1' })
    const tel = evA.find((e) => e.name === 'combat:telegraph')
    const sw = evA.find((e) => e.name === 'combat:swing')
    t.expect(tel && sw && tel.payload.kind === 'line' && Math.abs(sw.pacedNow - tel.pacedNow - 600) <= substepMs(60) + 1e-6, `lb.ai(true)：墨滴起单线预警，${tel && sw ? r1(sw.pacedNow - tel.pacedNow) : '?'} 毫秒后出手`)
    const hitP = evA.find((e) => e.name === 'combat:hit' && e.payload.target === 'player')
    const hurt = (await events(t, { since: seqA, names: ['player:hurt'] }))[0]
    t.expect(hitP && hitP.payload.outcome === 'hit' && hurt && hurt.payload.amount === 0, `god：挨了打（${hitP?.payload.outcome}）但不掉形（player:hurt amount ${hurt?.payload.amount}）`)

    // 主角打它：na 14 → 剩 6；再一下 → 破 → 2.5 秒后淡去
    const hit = await t.eval(`
      lb.ai(false); window.__cb.run(0.1)
      const e = lb.enemy('modi-1'), me = game.combat.list.find((c) => c.id === 'player')
      const s = game.player.state
      s.position.set(e.combatant.pos.x, e.combatant.pos.y + 0.05, e.combatant.pos.z + 1.5)
      const yaw = 0
      const seq0 = lb.combatEvents(0).slice(-1)[0].seq
      // strike 开的是一道挥：判定在 activeMs 里逐子步扫，碰着才结算。一帧一帧推进到它结算
      const swing = () => {
        const n0 = lb.combatEvents(0).slice(-1)[0].seq
        game.combat.strike(me, game.combat.moves.na, yaw)
        for (let i = 0; i < 30 && !lb.combatEvents(n0).some((x) => x.name === 'combat:hit'); i++) window.__cb.run(1 / 60)
      }
      swing()
      const ink1 = e.combatant.ink, holds = lb.pace().holds
      window.__cb.run(0.3)
      swing()
      const st2 = e.state
      window.__cb.run(2.6)
      return { ink1, holds, st2, st3: e.state, ev: lb.combatEvents(seq0).map((x) => [x.name, x.payload.target || x.payload.id || x.payload.who, x.payload.outcome || x.payload.how || '']) }`)
    t.expect(hit.ink1 === 6, `na 削 14 墨：剩 ${hit.ink1}`)
    t.expect(hit.holds.length >= 1 && hit.holds[0].to - hit.holds[0].from === 80, `打实了顿 80 毫秒（na 的 hitstop）${JSON.stringify(hit.holds)}`)
    const names = hit.ev.map((x) => x[0])
    t.expect(hit.st2 === 'broken' && names.includes('enemy:break'), `再一下：破（${hit.st2}），发 enemy:break`)
    const res = hit.ev.find((x) => x[0] === 'enemy:resolve')
    t.expect(hit.st3 === 'resolved' && res && res[2] === 'fade', `2.5 秒后淡去：${hit.st3}，enemy:resolve how=${res?.[2]}`)

    // 令牌：三只墨滴围上来，同时出手最多 2；形 < 30% 时最多 1
    await openLab(t)
    await t.eval(`window.__cb.place(0, 12); lb.god(true); return 1`)
    for (const [x, z] of [[2, 12], [-2, 12], [0, 14.5]]) await spawn(t, 'modi', x, z)
    const tok = await t.eval(`
      let max = 0, maxLow = 0
      for (let i = 0; i < 60 * 6; i++) { game.step(1 / 60); max = Math.max(max, game.combat.tokens.length) }
      // 形掉下去时已经拿着令牌的把这一招出完（令牌在要的时候才限）：等 3 秒再数
      game.player.state.hp = 20
      for (let i = 0; i < 60 * 3; i++) { game.step(1 / 60); game.player.state.hp = 20 }
      for (let i = 0; i < 60 * 6; i++) { game.step(1 / 60); game.player.state.hp = 20; maxLow = Math.max(maxLow, game.combat.tokens.length) }
      game.player.state.hp = 100
      return { max, maxLow }`)
    t.expect(tok.max === 2, `三只围着：同时拿令牌的最多 ${tok.max}（assist.maxAttackers 2）`)
    t.expect(tok.maxLow === 1, `形 < 30%：最多 ${tok.maxLow}（已经拿着的出完这一招才交回）`)
    await t.eval(`for (const e of lb.enemies()) lb.despawn(e.id); return 1`)

    // 主角挨打：damageTaken、player:hurt、player:fall（一次）
    await openLab(t)
    await t.eval(`window.__cb.place(0, 2.2); return 1`)
    const seqH = await lastSeq(t)
    await run(t, 2.75)
    const h1 = await t.eval(`return game.player.state.hp`)
    const hurt1 = await events(t, { since: seqH, names: ['player:hurt', 'combat:hit'] })
    t.expect(h1 === 92 && hurt1.some((e) => e.name === 'player:hurt' && e.payload.amount === 8 && e.payload.from === 'lab-dummy'), `假靶子横扫打中：形 100 → ${h1}（player:hurt 8）`)
    await t.eval(`game.combat.assist.damageTaken = 0.5; return 1`)
    await run(t, 2)
    const h2 = await t.eval(`return game.player.state.hp`)
    t.expect(h2 === 88, `assist.damageTaken 0.5：再挨一下 → ${h2}`)
    await t.eval(`game.combat.assist.damageTaken = 1; game.player.state.hp = 5; return 1`)
    const seqF = await lastSeq(t)
    await run(t, 4)
    const fall = await events(t, { since: seqF, names: ['player:fall'] })
    const h3 = await t.eval(`return game.player.state.hp`)
    t.expect(fall.length === 1 && fall[0].payload.encounter === 'lab' && fall[0].payload.boss === null, `形到 0：player:fall 一次 ${JSON.stringify(fall.map((e) => e.payload.encounter))}`)
    t.expect(h3 > 0, `擂台：倒下后回满形（${h3}）`)
    // iframe：immune
    const imm = await t.eval(`
      const s = game.player.state; s.iframe = true; s.hp = 100
      const o = game.player.hurt({ attacker: 'x', move: 'dian', amount: 10, pos: s.position.clone(), dir: s.position.clone().set(0, 0, 1), heavy: false, tucked: false })
      s.iframe = false
      return [o, s.hp]`)
    t.expect(imm[0] === 'immune' && imm[1] === 100, `state.iframe：player.hurt → ${imm[0]}`)

    // setEngaged
    const eng = await t.eval(`
      const seq0 = lb.combatEvents(0).slice(-1)[0].seq
      game.combat.setEngaged('probe-a'); game.combat.setEngaged('probe-a'); game.combat.setEngaged(null, 'cleared')
      return lb.combatEvents(seq0).filter((e) => e.name.startsWith('combat:') && e.name.includes('engage')).map((e) => [e.name, e.payload.encounter, e.payload.reason || ''])`)
    t.expect(JSON.stringify(eng) === JSON.stringify([['combat:disengage', 'lab', 'left'], ['combat:engage', 'probe-a', ''], ['combat:disengage', 'probe-a', 'cleared']]), `setEngaged 的事件 ${JSON.stringify(eng)}`)
  }

  // ───────────── 擂台 ─────────────
  if (want('lab')) {
    console.log('— 擂台 —')
    const res = await atHz(HZ, async (hz) => {
      await openLab(t)
      const st = await t.state()
      const lab0 = await t.call('lab')
      const sweep = await measure(t, { seconds: 11, hz, from: (e) => e.name === 'combat:telegraph' && e.payload.owner === 'lab-dummy' && e.payload.kind === 'line', to: (e) => e.name === 'combat:swing' && e.payload.move === 'dummy.sweep' })
      const log = await events(t, { names: ['combat:telegraph'], where: (e) => e.payload.owner === 'lab-dummy' })
      const charge = (await t.call('lab')).log.filter((r) => r.move === 'dummy.charge' && r.swing >= 0).map((r) => r.swing - r.start)
      return { st, lab0, sweep, starts: log.map((e) => [e.payload.kind, e.pacedNow]), charge }
    })
    for (const hz of HZ) {
      const { st, lab0, sweep, starts, charge } = res[hz]
      const sub = substepMs(hz) + 1e-6
      if (hz === HZ[0]) {
        t.expect(lab0.active && Math.abs(st.pos[1] - LAB.y) < 0.1 && st.grounded && st.move === 'ground', `?lab=combat：人站在白盒上（y ${r1(st.pos[1])}，${st.move}）`)
      }
      const lines = starts.filter((s) => s[0] === 'line').map((s) => s[1])
      const dbl = starts.filter((s) => s[0] === 'double').map((s) => s[1])
      const lineOk = lines.length === 5 && lines.every((v, i) => v - 2000 * (i + 1) >= -1e-6 && v - 2000 * (i + 1) <= sub)
      const dblOk = dbl.length === 2 && dbl.every((v, i) => v - 5000 * (i + 1) >= -1e-6 && v - 5000 * (i + 1) <= sub)
      t.expect(lineOk, `${hz} Hz 横扫每 2 秒起一次（${lines.map(r1).join(', ')}）`)
      t.expect(dblOk, `${hz} Hz 冲撞每 5 秒起一次（${dbl.map(r1).join(', ')}）`)
      t.expect(sweep.length === 5 && sweep.every((ms) => ms >= 600 - 1e-6 && ms <= 600 + sub), `${hz} Hz 横扫预警到出手 ${sweep.map(r1).join(' / ')} 毫秒（600，误差 ≤ 一个子步 ${r1(sub)}）`)
      t.expect(charge.length === 2 && charge.every((ms) => ms >= 900 - 1e-6 && ms <= 900 + sub), `${hz} Hz 冲撞预警到出手 ${charge.map(r1).join(' / ')} 毫秒（900）`)
    }
    // lb.tune 改得动假靶子
    await openLab(t)
    await t.call('tune', 'dummy.sweep', { windupMs: 300 })
    const tuned = await measure(t, { seconds: 4.5, from: (e) => e.name === 'combat:telegraph' && e.payload.kind === 'line', to: (e) => e.name === 'combat:swing' && e.payload.move === 'dummy.sweep' })
    t.expect(tuned.length === 2 && tuned.every((ms) => ms >= 300 - 1e-6 && ms <= 300 + substepMs(60)), `lb.tune('dummy.sweep', { windupMs: 300 }) → ${tuned.map(r1).join(' / ')}`)
    // 白盒：墙挡人，坡能走上去
    const geo = await t.eval(`
      window.__cb.place(${LAB.wall.x}, -12, 0, -1)
      lb.move(0, 1); window.__cb.run(3); lb.move(0, 0)
      const wallZ = game.player.state.position.z
      window.__cb.place(${LAB.slope.x}, ${LAB.slope.z0 + 2}, 0, -1)
      lb.move(0, 1); window.__cb.run(1.6); lb.move(0, 0)
      return { wallZ, slopeY: game.player.state.position.y, move: game.player.state.move }`)
    t.expect(geo.wallZ > LAB.wall.z + LAB.wall.t / 2 && geo.wallZ < LAB.wall.z + 1.5, `墙挡住了（停在 z ${r1(geo.wallZ)}）`)
    t.expect(geo.slopeY > LAB.y + 1, `坡走得上去（y ${r1(geo.slopeY)}）`)
    // &hud=ms
    await openLab(t, 'hud=ms')
    await run(t, 6)
    await t.call('render')
    await new Promise((r) => setTimeout(r, 400))
    const hud = await t.eval(`
      const el = [...document.querySelectorAll('.lb-devbanner')].find((e) => e.textContent.includes('实测'))
      return el ? { text: el.textContent, size: parseFloat(getComputedStyle(el).fontSize) } : null`)
    t.expect(hud && /dummy\.sweep\s+出招 600/.test(hud.text) && /dummy\.charge\s+出招 900/.test(hud.text) && hud.size >= 12, `&hud=ms 列出实测（${hud?.text.replace(/\n/g, ' | ')}，${hud?.size}px）`)
    await t.shot('r4-lab')
    // 测试库的另一种写法
    await openLab(t, { query: '' })
    atHz(t, 144)
    const m = await measure(t, () => run(t, 1))
    const ev0 = await events(t, 0)
    await t.eval(`window.__down = 0; game.systems.push({ name: 'probe-attack', update() { if (game.input.down('attack')) window.__down++ } }); return 1`)
    await tap(t, 'attack', 80)
    const down = await t.eval(`return window.__down`)
    atHz(t, 60)
    t.expect(Math.abs(m.paced - 1000) < 1e-6 && Math.abs(m.real - 1000) < 1e-6 && ev0.length >= 1 && ev0[0].name === 'combat:engage' && down === Math.round(0.08 * 144),
      `combat-lib：atHz(t, 144) + measure(t, fn) → ${r1(m.paced)} 毫秒；events(t, 0) 第一条 ${ev0[0]?.name}；tap(t, 'attack', 80) 按住 ${down} 帧`)
  }

  // ───────────── 世界里的几处 ─────────────
  if (want('world')) {
    console.log('— 笔、存档时机、posekit、确定性 —')
    // 提笔：演完、略过各发一次 brush:take
    await t.open('t=0.36', { ui: true })
    await t.advance(0.5)
    const REST = [2.9, 203.5]
    const lift = async (skip) => {
      await t.eval(`lb.strokes.giveBrush(false); lb.move(0, 0); lb.teleport(${REST[0]}, ${REST[1] + 2}, undefined, 0); return 1`)
      await t.advance(0.8)
      const seq0 = await lastSeq(t)
      await t.call('hold', 'interact', true)
      await t.advance(0.05)
      await t.call('hold', 'interact', false)
      if (skip) {
        await t.advance(0.4)
        await t.call('hold', 'jump', true)
        await t.advance(1.6)
        await t.call('hold', 'jump', false)
        await t.advance(0.5)
      } else await t.advance(8)
      const ev = await events(t, { since: seq0, names: ['brush:take'] })
      const brush = await t.eval(`return lb.strokes.brush()`)
      return { n: ev.length, brush }
    }
    const full = await lift(false)
    t.expect(full.n === 1 && full.brush, `提笔演完：brush:take 一次（${full.n}）`)
    const skipped = await lift(true)
    t.expect(skipped.n === 1 && skipped.brush, `提笔略过：brush:take 也是一次（${skipped.n}）`)
    const sash = await t.eval(`
      const h = game.scene.getObjectByName('brush-carried-holder'), m = game.scene.getObjectByName('brush-carried')
      const s = game.player.state
      const a = [h?.visible, m?.visible]
      s.brushDrawn = true; game.step(1 / 60)
      const b = h.visible
      s.brushDrawn = false; game.step(1 / 60)
      return { a, b, c: h.visible, parent: m?.parent === h }`)
    t.expect(sash.parent && sash.a[0] === true && sash.b === false && sash.c === true, `state.brushDrawn：腰间的笔藏起来，放回去又出来（${JSON.stringify(sash)}）`)

    // 交战中不自动存
    await t.open('t=0.4')
    const js = await t.eval(`
      let n = 0
      const real = game.save.commit
      game.save.commit = function () { n++; return real.call(this) }
      lb.move(0, 0.4)
      game.combat.setEngaged('probe')
      for (let i = 0; i < 60 * 14; i++) game.step(1 / 60)
      const during = n
      game.combat.setEngaged(null, 'cleared')
      for (let i = 0; i < 60 * 2; i++) game.step(1 / 60)
      lb.move(0, 0)
      game.save.commit = real
      return { during, after: n - during }`)
    t.expect(js.during === 0 && js.after >= 1, `交战中 14 秒没有自动存档（${js.during} 次）；脱战后存了（${js.after} 次）`)

    // posekit 只在 ?posekit=1 时载入
    const loaded = async (q) => {
      await t.open(q)
      return t.eval(`return performance.getEntriesByType('resource').some((e) => e.name.includes('/src/tools/posekit'))`)
    }
    t.expect((await loaded('t=0.4&posekit=1')) === true && (await loaded('t=0.4')) === false, '?posekit=1 才载入 src/tools/posekit.ts')

    // 确定性：擂台 + 一只墨滴，同样跑两遍
    const once = async () => {
      await openLab(t)
      await t.eval(`window.__cb.place(0, 9); return 1`)
      await spawn(t, 'modi', 3, 3)
      await t.call('move', 0.3, 1)
      await run(t, 6)
      await t.call('move', 0, 0)
      const ev = await events(t)
      const en = await t.call('enemies')
      const st = await t.state()
      return JSON.stringify({ ev: ev.map((e) => [e.name, e.pacedNow, e.payload]), en, pos: st.pos })
    }
    const x = await once()
    const y = await once()
    t.expect(x === y, `同样的输入跑两遍，事件流水、疵、人逐位相同（${x.length} 字节）`)
  }

  // ───────────── 补的边角 ─────────────
  if (want('edge')) {
    console.log('— 边角：顿时翻沿、spawnSync、遍历时增删、同 id 顶替、过场里预警停、圈形预警 —')
    // 1) 翻沿的那一步遇上 hold(·, 0)：不出 NaN、不被送回安全处（以前 stepMantle 拿 0 来除）
    await openLab(t)
    const man = await t.eval(`
      game.combat.setEngaged(null); lb.ai(false)
      const s = game.player.state
      let resp = 0; game.events.on('player:respawn', () => resp++)
      window.__cb.place(${LAB.wall.x}, ${LAB.wall.z + LAB.wall.t / 2 + 0.6}, 0, -1); lb.move(0, 1)
      let k = 0; while (s.move !== 'mantle' && k++ < 1800) { s.stamina = s.staminaMax; game.step(1 / 60) }
      const st = s.move, p0 = s.position.clone()
      game.pace.hold(150, 0)
      game.step(1 / 60)
      const frozen = s.position.distanceTo(p0), v = [s.velocity.x, s.velocity.y, s.velocity.z]
      for (let i = 0; i < 40; i++) game.step(1 / 60)
      lb.move(0, 0)
      return { st, frozen, finite: v.every(Number.isFinite), resp, y: s.position.y }`)
    t.expect(man.st === 'mantle' && man.frozen < 1e-9 && man.finite && man.resp === 0 && man.y > LAB.y + LAB.wall.h - 0.5,
      `翻沿时顿住：人停在原处、速度不是 NaN、没被送回安全处，之后翻上墙顶（${JSON.stringify(man)}）`)

    // 2) spawnSync：同步拿到大脑；在系统里生成、移除别的疵不打乱这一轮
    const ss = await t.eval(`
      const V3 = game.player.state.position.constructor
      const out = {}
      const b = game.enemies.spawnSync('modi', new V3(5, ${LAB.y}, 5), { id: 'sync-1' })
      out.same = b === lb.enemy('sync-1') && b.combatant.id === 'sync-1' && b.state === 'idle'
      try { game.enemies.spawnSync('nope', new V3(0, ${LAB.y}, 0)); out.threw = false } catch (e) { out.threw = true }
      // 一只疵在自己的 update 里把另一只拿掉、再生一只：这一轮被拿掉的不再跑，新生的下一轮才跑
      const victim = game.enemies.spawnSync('modi', new V3(-5, ${LAB.y}, 5), { id: 'victim' })
      let victimRuns = 0, bornRuns = 0, did = false
      const vu = victim.update.bind(victim); victim.update = (dt) => { victimRuns++; vu(dt) }
      const bu = b.update.bind(b)
      b.update = (dt) => {
        bu(dt)
        if (!did) {
          did = true
          game.enemies.despawn('victim')
          const nb = game.enemies.spawnSync('ban', new V3(0, ${LAB.y}, -5), { id: 'born' })
          const nu = nb.update.bind(nb); nb.update = (d) => { bornRuns++; nu(d) }
        }
      }
      game.step(1 / 60)
      out.first = [victimRuns, bornRuns]
      game.step(1 / 60)
      out.second = [victimRuns, bornRuns]
      out.ids = lb.enemies().map((e) => e.id)
      for (const id of out.ids) lb.despawn(id)
      return out`)
    t.expect(ss.same && ss.threw, `spawnSync 直接返回大脑（${ss.same}），认不得的种类抛错（${ss.threw}）`)
    t.expect(ss.first[0] === 0 && ss.first[1] === 0 && ss.second[1] === 1 && JSON.stringify(ss.ids) === '["sync-1","born"]',
      `遍历时增删：被拿掉的当轮不跑（${ss.first[0]}），新生的下一轮才跑（${ss.first[1]} → ${ss.second[1]}）；名单 ${ss.ids.join(',')}`)

    // 3) 同 id 顶替：旧的那份注销函数不碰新的令牌和预警
    const rep = await t.eval(`
      const V3 = game.player.state.position.constructor
      const mk = () => ({ id: 'dup', faction: 'blight', kind: 'modi', pos: new V3(0, ${LAB.y}, 0), radius: 0.4, height: 1, ink: 1, inkMax: 1, lockable: true, lockPoint: new V3(), vulnerable: () => true, onHit: () => 'hit' })
      const a = mk(), b = mk()
      const unA = game.combat.register(a)
      game.combat.lock = a
      const unB = game.combat.register(b)
      const lockCleared = game.combat.lock === null
      game.combat.requestToken('dup')
      const tel = game.combat.telegraph({ owner: 'dup', kind: 'line', ms: 500, path: [new V3()] })
      unA()
      const out = { inList: game.combat.list.includes(b), token: game.combat.tokens.includes('dup'), tel: !tel.cancelled, lockCleared }
      unB()
      out.after = [game.combat.list.includes(b), game.combat.tokens.includes('dup'), tel.cancelled]
      return out`)
    t.expect(rep.inList && rep.token && rep.tel && rep.lockCleared && !rep.after[0] && !rep.after[1] && rep.after[2],
      `同 id 顶替：旧的注销不动新的（${JSON.stringify(rep)}）`)

    // 4) 过场（interact.busy）里预警的钟停着：不会在过场里黑透、一收场就落下来
    const bz = await t.eval(`
      const V3 = game.player.state.position.constructor
      const h = game.combat.telegraph({ owner: 'busy-probe', kind: 'line', ms: 600, path: [new V3(0, ${LAB.y}, 0)] })
      window.__cb.run(0.2, 60)
      const p0 = h.progress
      const desc = Object.getOwnPropertyDescriptor(game.interact, 'busy')
      Object.defineProperty(game.interact, 'busy', { get: () => true, configurable: true })
      window.__cb.run(1.5, 60)
      const p1 = h.progress, onBook = game.combat.telegraphs.includes(h)
      Object.defineProperty(game.interact, 'busy', desc)
      const back = game.interact.busy
      window.__cb.run(0.2, 60)
      const p2 = h.progress
      window.__cb.run(0.3, 60)
      return { p0, p1, onBook, back, p2, p3: h.progress }`)
    t.expect(Math.abs(bz.p1 - bz.p0) < 1e-9 && bz.onBook && bz.back === false && bz.p2 > bz.p1 && bz.p3 === 1,
      `过场里预警不走（${bz.p0.toFixed(3)} → 过场 1.5 秒 → ${bz.p1.toFixed(3)}），收场后接着走（${bz.p2.toFixed(3)} → ${bz.p3}）`)

    // 5) 墨猪的预警形状（涨 8 米双钩圈、滚双钩长线、甩单线）由 boss-mozhu.mjs 的 rules 验（这里原来的那一条删了：
    //    它测的是胶囊空壳，真墨猪只在砚池里开打）
  }
}
