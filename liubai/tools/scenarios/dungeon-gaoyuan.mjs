// 稿院的测试：先行后画、一处一稿、两条捷径、遭遇的进退、茅屋那只墨滴。
//   node tools/play.mjs tools/scenarios/dungeon-gaoyuan.mjs [--only grid,walk,fix,excl,reload,enc,flee,rooms] [--hz 30,60,144]
//
//   grid    每处摆放对 world-lib 的 1 米格网核一遍：房间、歇处、疵的家都站得住、不在水里、不在竹子跟前；
//           相邻房间之间有走得通的路；稿院的炭稿离竹子的碰撞杆够远
//   walk    机器人从回望坡（歇处①）一路走：院门 → 前院 → 画室 → 晒画场 → 墙头（真的爬上去、落成）→ 砚堂屋顶 → 砚堂（坐下歇）
//           只在起点传送一次；疵的 AI 关着（这一段只看路）。--ai 1：AI 开着、god（真疵醒着、追着、挡着路，看路还走不走得通）
//   fix     四种走法各落成各自那一稿：爬（真的推着摇杆顶上牌坊的柱子）、飞（真的从牌坊顶上撑伞飞过爬山廊）、
//           劈（直接发 combat:swing，不经招式层）、坠（直接发 combat:plunge）；落成的稿立刻变实、发 draft:fix
//   excl    院门两稿互斥：先劈柴门，牌坊褪成灰痕、再怎么爬也不落；反过来一样
//   reload  不开 harness 的真存档：落成两条捷径（爬山廊、后门）→ 刷新 → 还是落成的、实的
//   enc     每个遭遇：进半径交战、出入画半径（40 米，晒画场 19 米）收稿（一次）；在头顶 8 米以上待 6 秒收稿（一次）；收稿后疵回家
//   flee    茅屋的第一只墨滴：没拿笔时不在；拿笔（brush:take）以后，墨滴往南逃、到回望坡下的竹篱，才算在场
//   rooms   画室：题壁那句字、画案“看稿”、坐处（歇处②）；砚堂（歇处③）能坐、发 rest:use
import { BOT, open, r2 } from './move-lib.mjs'
import { ANALYSE_JS } from './world-lib.mjs'

const KEY = 'liubai.save.v2'

/**
 * 页面里的一段：从牌坊顶上朝爬山廊的脚走出去，一离开顶面、往下掉了就点一下跳开伞，顺着廊飞到底。
 * （move-lib 的 drive 在 30 Hz 下开伞那一下常常赶上跳键还按着，没有新的一按，伞开不了；这里自己按）
 */
export const GLIDE_OFF = (hz) => `
  const S = game.player.state, d = lb.drafts(), mv = window.__mv
  const foot = d.spots.corridorFoot, to = [foot[0] - 4, foot[2] - 3]
  let opened = false, maxY = -1e9, landed = null, nextTry = 0
  lb.hold('jump', false)
  for (let i = 0; i < ${hz} * 20; i++) {
    const P = S.position
    mv.toInput(to[0] - P.x, to[1] - P.z, 1)
    if (S.move === 'glide') opened = true
    // 离开顶面过了“土狼时间”（那时按跳是再跳一下）才按；没开成就隔一会儿再按
    if (!opened && S.move === 'air' && S.airTime > 0.22 && S.velocity.y < 0 && game.time > nextTry) {
      lb.hold('jump', true); game.step(1 / ${hz}); lb.hold('jump', false)
      nextTry = game.time + 0.12
      continue
    }
    game.step(1 / ${hz})
    maxY = Math.max(maxY, P.y)
    if ((opened || S.move === 'ground' && i > ${hz}) && (S.move === 'ground' || Math.hypot(to[0] - P.x, to[1] - P.z) < 4)) { landed = [+P.x.toFixed(1), +P.y.toFixed(1), +P.z.toFixed(1), S.move]; break }
  }
  lb.move(0, 0)
`

export default async function (t, args = {}) {
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)
  const HZ = String(args.hz || '60').split(',').map(Number)
  // walk 段开着 AI 走一遍（god，只看路）
  const walkAi = String(args.ai || '0') === '1'

  /** 开一局新的（harness），装好走路的工具 */
  const fresh = async (q = '') => {
    await open(t, 't=0.4&pig=all' + (q ? '&' + q : ''))
    await t.eval(ANALYSE_JS + '; return true')
    await t.eval(BOT)
  }
  const pieces = async () => Object.fromEntries((await t.eval(`return lb.drafts().pieces()`)).map((p) => [p.id, p]))
  const draftEvents = () => t.eval(`return lb.drafts().events.slice()`)
  const ps = () => t.eval(`const s = game.player.state; return { move: s.move, pos: [s.position.x, s.position.y, s.position.z], hp: s.hp }`)

  // ───────────── 格网核对 ─────────────
  if (want('grid')) {
    console.log('— 摆放与 1 米格网 —')
    await fresh()
    // 竹子是按镜头远近摆的实例：先站到稿院当中，让它们都摆出来
    await t.eval(`lb.teleport(-132, 282); return true`)
    await t.advance(0.5)
    const r = await t.eval(`
      const A = window.__wa, mv = window.__mv
      const enc = lb.encounters()
      const d = lb.drafts()
      // 竹子（碰撞杆）
      const bamboo = []
      for (const name of ['bamboo-0-hi', 'bamboo-0-lo', 'bamboo-1-hi', 'bamboo-1-lo']) {
        const m = game.scene.getObjectByName(name); if (!m) continue
        const a = m.instanceMatrix.array
        for (let i = 0; i < m.count; i++) { const x = a[i * 16 + 12], z = a[i * 16 + 14]; if (x > -200 && x < -20 && z > 200 && z < 360) bamboo.push([x, z]) }
      }
      const nearBamboo = (x, z) => Math.min(99, ...bamboo.map((b) => Math.hypot(b[0] - x, b[1] - z)))
      const cell = (x, z) => { const i = A.idx(x, z); return { slope: A.slope[i], depth: A.D[i] } }
      const spots = {
        huiwang: [-50.3, 327.6], gate: [${-97}, ${315}], court: [-124, 295], studio: [-135.4, 251.4], yard: [-164, 262], hall: [d.spots.hallFront[0], d.spots.hallFront[2]],
        wallStart: [d.spots.wallStart[0], d.spots.wallStart[2]], bridgeEnd: [d.spots.bridgeEnd[0], d.spots.bridgeEnd[2]], backDoor: [d.spots.backDoor[0], d.spots.backDoor[2]],
      }
      const out = { spots: {}, homes: [], legs: [], bamboo: bamboo.length }
      for (const [k, p] of Object.entries(spots)) { const c = cell(p[0], p[1]); out.spots[k] = { slope: +c.slope.toFixed(2), depth: c.depth, bamboo: +nearBamboo(p[0], p[1]).toFixed(1) } }
      for (const e of enc.encounters) for (const s of e.slots) { const c = cell(s.home[0], s.home[2]); out.homes.push({ id: s.id, slope: +c.slope.toFixed(2), depth: c.depth, bamboo: +nearBamboo(s.home[0], s.home[2]).toFixed(1) }) }
      const order = ['huiwang', 'gate', 'court', 'studio', 'yard', 'wallStart', 'hall']
      for (let i = 0; i + 1 < order.length; i++) {
        const a = spots[order[i]], b = spots[order[i + 1]]
        const p = mv.path(a[0], a[1], b[0], b[1])
        out.legs.push([order[i] + '→' + order[i + 1], p ? p.length : -1])
      }
      return out`)
    t.expect(r.bamboo > 0, `找到了竹子的位置（${r.bamboo} 根）`)
    for (const [k, c] of Object.entries(r.spots)) {
      t.expect(c.slope < Math.tan((46 * Math.PI) / 180) && c.depth === 0, `${k}：站得住（坡 ${c.slope}、水 ${c.depth}）`)
    }
    for (const k of ['studio', 'backDoor', 'bridgeEnd', 'gate', 'court', 'yard', 'hall']) t.expect(r.spots[k].bamboo > 1.2, `${k}：离竹子 ${r.spots[k].bamboo} 米`)
    for (const h of r.homes) {
      t.expect(h.slope < 1 && h.depth === 0, `${h.id} 的家站得住（坡 ${h.slope}）`)
      // 竹林里不打锁定战：疵的家离竹子至少 2 米
      t.expect(h.bamboo >= 4, `${h.id} 离竹子 ${h.bamboo} 米`)
    }
    for (const [name, n] of r.legs) t.expect(n > 0, `格网上 ${name} 走得通（${n} 段）`)
    // 砚池（x ∈ [−188, −152]、z ∈ [288, 312]）是墨猪的场地：稿院的几何、碰撞一点也不伸进去
    const south = await t.eval(`
      let mz = -1e9
      for (const n of ['drafts-ink', 'drafts-charcoal']) {
        const a = game.scene.getObjectByName(n).geometry.getAttribute('position')
        for (let i = 0; i < a.count; i++) if (a.getX(i) > -188 && a.getX(i) < -152) mz = Math.max(mz, a.getZ(i))
      }
      const col = game.world.collider.geometry.getAttribute('position'), rg = game.world.colliderRange('drafts')
      for (let i = rg[0]; i < rg[1]; i++) if (col.getX(i) > -188 && col.getX(i) < -152) mz = Math.max(mz, col.getZ(i))
      return +mz.toFixed(2)`)
    t.expect(south <= 288, `砚堂一带最南到 z ${south}（砚池从 288 起）`)
  }

  // ───────────── 机器人走一遍 ─────────────
  if (want('walk')) {
    console.log('— 机器人：回望坡 → 六个房间 —')
    await fresh()
    for (const hz of HZ) {
      await t.eval(`
        lb.ai(${walkAi}); lb.god(${walkAi})
        lb.move(0, 0); for (const b of ['jump', 'sprint', 'drop']) lb.hold(b, false)
        game.save.data.brush = true
        const s = game.player.state; s.staminaMax = 160; s.stamina = 160
        lb.teleport(-50.3, 327.6, undefined, 1.4); lb.setCam(1.4)
        window.__mv.run(0.5, 60)
        return true`)
      const d = await t.eval(`return lb.drafts().spots`)
      const legs = [
        { name: '回望坡 → 院门', to: [-93.5, 318.5], sprint: true },
        { name: '院门 → 前院', to: [-122, 293] },
        { name: '前院 → 画室', to: [-134.8, 251.8] },
        { name: '画室 → 晒画场', to: [-162, 263] },
        { name: '晒画场 → 墙头脚下', to: [d.wallStart[0] + 1.2, d.wallStart[2] - 1.6] },
      ]
      const res = await t.eval(`
        const mv = window.__mv
        const legs = ${JSON.stringify(legs)}
        const out = []
        for (const L of legs) {
          const path = mv.path(game.player.state.position.x, game.player.state.position.z, L.to[0], L.to[1])
          if (!path) { out.push({ name: L.name, ok: false, why: 'no path' }); break }
          const r = mv.drive(path.map((p, i) => ({ to: p, tol: i === path.length - 1 ? 1.6 : 2.5, sprint: L.sprint, maxT: 60 })), { hz: ${hz} })
          out.push({ name: L.name, ok: !r.stuck, why: r.stuck ? r.stuck.why : '', end: r.legs.at(-1)?.end, T: r.T })
          if (r.stuck) break
        }
        return out`)
      for (const l of res) t.expect(l.ok, `${hz} Hz：${l.name}${l.ok ? `（${l.T} 秒）` : `：${l.why} ${JSON.stringify(l.end)}`}`)
      // 墙头：顶着墙推，炭稿落成、爬上去、顺着墙头走到砚堂的檐口、上屋面
      const wall = await t.eval(`
        const S = game.player.state, d = lb.drafts()
        const h = d.hint('qiangtou', 0)
        lb.teleport(h.pos[0], h.pos[2], undefined, h.yaw); lb.setCam(h.yaw)
        let climbed = false, top = -1
        for (let i = 0; i < ${hz} * 6; i++) {
          lb.move(0, 1); game.step(1 / ${hz})
          if (S.move === 'climb') climbed = true
          if (climbed && S.move === 'ground') { top = S.position.y; break }
        }
        lb.move(0, 0)
        const st = d.pieces().find((p) => p.id === 'qiangtou')
        return { climbed, top, ground: game.world.heightAt(S.position.x, S.position.z), state: st.state, solid: st.solid, segs: st.segs, pos: [S.position.x, S.position.y, S.position.z] }`)
      t.expect(wall.state === 'inked' && wall.solid === wall.segs, `${hz} Hz：墙头一爬就落成（${wall.solid}/${wall.segs} 段实了）`)
      t.expect(wall.climbed && wall.top > wall.ground + 2, `${hz} Hz：爬上墙头（脚下 ${r2(wall.top)}，地面 ${r2(wall.ground)}）`)
      // 沿墙头的折线走到尽头，再一步上砚堂屋面
      const along = await t.eval(`
        const mv = window.__mv, d = lb.drafts()
        const pts = ${JSON.stringify([[-160.2, 276.4], [-164.8, 279.4], [d.hallRoof[0], d.hallRoof[2]]])}
        const r = mv.drive(pts.map((p, i) => ({ to: p, tol: i === pts.length - 1 ? 1.2 : 0.9, maxT: 25, stuckT: 4 })), { hz: ${hz} })
        const S = game.player.state
        return { ok: !r.stuck, why: r.stuck?.why, legs: r.legs.map((l) => l.end), y: S.position.y, minY: Math.min(...r.trace.map((p) => p[1])), roof: d.spots.hallRoof[1] }`)
      t.expect(along.ok && along.y > along.roof - 1.6, `${hz} Hz：顺墙头上了砚堂的屋顶（${r2(along.y)}，屋脊 ${r2(along.roof)}）${along.ok ? '' : ' ' + along.why + ' ' + JSON.stringify(along.legs)}`)
      t.expect(along.minY > 27, `${hz} Hz：一路没掉下墙头（最低 ${r2(along.minY)}）`)
      // 从屋檐下到堂前，坐下歇
      const hall = await t.eval(`
        const mv = window.__mv, d = lb.drafts()
        // 从屋面西头跳下，绕到西头的踏跺，上台基，顺前廊走到当中两间（南边是砚池，不往那边下）
        const sp = d.spots
        const r = mv.drive([
          { to: [sp.hallSteps[0] + 0.5, sp.hallSteps[2] - 3.2], tol: 1.2, maxT: 20 },
          { to: [sp.hallSteps[0], sp.hallSteps[2]], tol: 0.8, maxT: 20 },
          { to: [sp.hallPorch[0], sp.hallPorch[2]], tol: 0.6, maxT: 20 },
          { to: [sp.hallFront[0], sp.hallFront[2]], tol: 0.8, maxT: 20 },
        ], { hz: ${hz} })
        const onFloor = Math.abs(game.player.state.position.y - sp.hallFront[1]) < 0.2
        const maxZ = Math.max(...r.trace.map((p) => p[2]))
        // 晒画场那一仗（AI 关着，人走过去就交战了）：走到砚堂时可能已经出了它的半径（19 米）收了稿，
        // 也可能还没（帧率不同，走的快慢差一点）。交战中坐不了：没在交战就借擂台的名字交一下战来验
        const enc = game.combat.encounter
        if (!enc) game.combat.setEngaged('test')
        const refused = lb.act('seat:yantang')
        if (!enc) game.combat.setEngaged(null)
        // 打完（把那几只点化掉）
        if (enc) for (const e of lb.enemies()) if (String(e.id).startsWith('nanlu:' + enc + ':') && e.state !== 'resolved') lb.enemy(e.id)?.resolve('dianhua')
        for (let i = 0; i < 30; i++) game.step(1 / 60)
        const it = lb.interact().items.find((i) => i.id === 'seat:yantang')
        const act = lb.act('seat:yantang')
        game.step(1 / 60)
        return { ok: !r.stuck, end: r.legs.at(-1).end, onFloor, maxZ, enc, refused, after: game.combat.encounter, it: it ? { when: it.when, dist: it.dist } : null, act, seated: lb.seats.seated, lastRest: lb.encounters().lastRest }`)
      t.expect(hall.ok && hall.onFloor, `${hz} Hz：从屋面下来，走西头的踏跺上台基、顺前廊到堂前（${JSON.stringify(hall.end)}）`)
      t.expect(hall.maxZ < 288.5, `${hz} Hz：一路没踩进砚池的门槛线（最南 z ${r2(hall.maxZ)}）`)
      t.expect(!hall.refused.ok, `${hz} Hz：交战中（${hall.enc ?? 'test'}）坐不了（${hall.refused.reason}）`)
      t.expect(!hall.after, `${hz} Hz：打完就收（${hall.after}）`)
      t.expect(!!hall.it && hall.act.ok, `${hz} Hz：砚堂的坐处在、能坐（${JSON.stringify(hall.act)}）`)
      t.expect(hall.lastRest === 'yantang', `${hz} Hz：坐下就是歇（最后一处歇：${hall.lastRest}）`)
      await t.eval(`lb.drafts().reset(); lb.ai(true); lb.god(false); return true`)
      if (HZ.length > 1) await fresh()
    }
  }

  // ───────────── 四种走法 ─────────────
  if (want('fix')) {
    console.log('— 四种走法各落一稿 —')
    for (const hz of HZ) {
      await fresh()
      // 爬：从牌坊外侧推着摇杆顶上柱子
      const climb = await t.eval(`
        lb.ai(false)
        const S = game.player.state, d = lb.drafts()
        const h = d.hint('paifang', 1)
        lb.teleport(h.pos[0], h.pos[2], h.pos[1] + 0.05, h.yaw); lb.setCam(h.yaw)
        let climbed = false, maxY = -1e9, onTop = false, t0 = game.time, firstFixT = -1
        for (let i = 0; i < ${hz} * 8; i++) {
          lb.move(0, 1); game.step(1 / ${hz})
          if (firstFixT < 0 && d.pieces().find((p) => p.id === 'paifang').state === 'inked') firstFixT = game.time - t0
          if (S.move === 'climb') climbed = true
          maxY = Math.max(maxY, S.position.y)
          if (climbed && S.move === 'ground' && S.position.y > d.spots.gateTop[1] + 4) { onTop = true; break }
        }
        lb.move(0, 0)
        return { climbed, onTop, y: S.position.y, base: d.spots.gateTop[1], fixT: firstFixT }`)
      t.expect(climb.fixT >= 0 && climb.fixT < 1, `${hz} Hz：推着柱子爬，牌坊落成（${r2(climb.fixT)} 秒）`)
      t.expect(climb.climbed && climb.onTop, `${hz} Hz：一路爬到柱顶（高出台基 ${r2(climb.y - climb.base)} 米）`)
      // 飞：从柱顶起跳撑伞，顺爬山廊往前院飞
      const glide = await t.eval(`
        ${GLIDE_OFF(hz)}
        const ev = d.events.find((e) => e.id === 'huilang')
        return { how: ev?.how, end: landed, st: d.pieces().find((p) => p.id === 'huilang') }`)
      t.expect(glide.st.state === 'inked' && glide.how === 'glide', `${hz} Hz：从牌坊顶上撑伞飞过爬山廊，廊落成（${glide.st.state}，${glide.st.inked}/${glide.st.segs} 段，落在 ${JSON.stringify(glide.end)}）`)
      // 劈：后门。横劈不算、竖劈才算（顺着门缝）
      const cleave = await t.eval(`
        const d = lb.drafts(), V = game.camera.position.constructor
        const h = d.hint('houmen')
        lb.teleport(h.pos[0], h.pos[2], undefined, h.yaw)
        const at = new V(h.pos[0], game.world.heightAt(h.pos[0], h.pos[2]), h.pos[2])
        game.events.emit('combat:swing', { who: 'player', move: 'heavy.heng', pos: at, yaw: h.yaw })
        game.step(1 / ${hz})
        const afterHeng = d.pieces().find((p) => p.id === 'houmen').state
        game.events.emit('combat:swing', { who: 'e1', move: 'heavy.shu', pos: at, yaw: h.yaw })
        game.step(1 / ${hz})
        const afterEnemy = d.pieces().find((p) => p.id === 'houmen').state
        // 背对着劈也不算
        game.events.emit('combat:swing', { who: 'player', move: 'heavy.shu', pos: at, yaw: h.yaw + Math.PI })
        game.step(1 / ${hz})
        const afterBack = d.pieces().find((p) => p.id === 'houmen').state
        game.events.emit('combat:swing', { who: 'player', move: 'heavy.shu', pos: at, yaw: h.yaw })
        for (let i = 0; i < ${hz} * 4; i++) game.step(1 / ${hz})
        return { afterHeng, afterEnemy, afterBack, st: d.pieces().find((p) => p.id === 'houmen') }`)
      t.expect(cleave.afterHeng === 'charcoal' && cleave.afterEnemy === 'charcoal' && cleave.afterBack === 'charcoal', `${hz} Hz：后门不吃横劈、不吃疵的招、不吃背着劈`)
      t.expect(cleave.st.state === 'inked' && cleave.st.solid === cleave.st.segs, `${hz} Hz：顺门缝竖劈，后门和桥落成（${cleave.st.solid}/${cleave.st.segs} 段实了）`)
      // 走过桥：后门 → 回望坡的西坡
      const bridge = await t.eval(`
        const d = lb.drafts(), mv = window.__mv, S = game.player.state
        const a = d.spots.backDoor, m = d.spots.bridgeMid, b = d.spots.bridgeEnd
        lb.teleport(a[0], a[2], a[1] + 0.3); game.step(1 / 60)
        const r = mv.drive([{ to: [m[0], m[2]], tol: 1.2, maxT: 20 }, { to: [b[0], b[2]], tol: 1.2, maxT: 20 }], { hz: ${hz} })
        const lowest = Math.min(...r.trace.map((p) => p[1]))
        return { ok: !r.stuck, end: r.legs.at(-1).end, lowest, deckMid: m[1] }`)
      t.expect(bridge.ok && bridge.lowest > bridge.deckMid - 6, `${hz} Hz：从后门走过桥，到回望坡西坡（最低 ${r2(bridge.lowest)}，终点 ${JSON.stringify(bridge.end)}）`)
      // 坠：石台
      const plunge = await t.eval(`
        const d = lb.drafts(), V = game.camera.position.constructor, S = game.player.state
        const c = d.spots.terrace
        // 不在地盘里的不算
        game.events.emit('combat:plunge', { pos: new V(c[0] + 6, c[1] - 1.3, c[2] + 6), height: 5 })
        game.step(1 / ${hz})
        const outside = d.pieces().find((p) => p.id === 'shitai').state
        lb.teleport(c[0], c[2], undefined, 0); game.step(1 / ${hz})
        game.events.emit('combat:plunge', { pos: S.position.clone(), height: 5 })
        for (let i = 0; i < ${hz}; i++) game.step(1 / ${hz})
        return { outside, st: d.pieces().find((p) => p.id === 'shitai'), y: S.position.y, top: c[1], move: S.move }`)
      t.expect(plunge.outside === 'charcoal', `${hz} Hz：坠在石台外面不算`)
      t.expect(plunge.st.state === 'inked' && plunge.st.solid === plunge.st.segs, `${hz} Hz：坠在石台上，石台落成`)
      t.expect(Math.abs(plunge.y - plunge.top) < 0.3, `${hz} Hz：人被托上台面（${r2(plunge.y)}，台面 ${r2(plunge.top)}）`)
      const ev = await draftEvents()
      const hows = Object.fromEntries(ev.map((e) => [e.id, e.how]))
      t.expect(hows.paifang === 'climb' && hows.huilang === 'glide' && hows.houmen === 'cleave' && hows.shitai === 'plunge', `${hz} Hz：draft:fix 各记一次走法 ${JSON.stringify(hows)}`)
      const save = await t.eval(`return game.save.data.strokes`)
      t.expect(['paifang', 'huilang', 'houmen', 'shitai'].every((k) => save['gaoyuan:' + k]), `${hz} Hz：落成的稿记进 save.strokes['gaoyuan:*']`)
    }
  }

  // ───────────── 一处一稿 ─────────────
  if (want('excl')) {
    console.log('— 院门：一处一稿 —')
    await fresh()
    const a = await t.eval(`
      lb.ai(false)
      const d = lb.drafts(), V = game.camera.position.constructor, S = game.player.state
      const h = d.hint('chaimen')
      lb.teleport(h.pos[0], h.pos[2], h.pos[1], h.yaw)
      game.events.emit('combat:swing', { who: 'player', move: 'heavy.heng', pos: S.position.clone(), yaw: h.yaw })
      for (let i = 0; i < 60; i++) game.step(1 / 60)
      const p1 = d.pieces()
      // 再去爬牌坊
      const c = d.hint('paifang', 1)
      lb.teleport(c.pos[0], c.pos[2], c.pos[1] + 0.05, c.yaw); lb.setCam(c.yaw)
      let maxY = -1e9
      for (let i = 0; i < 240; i++) { lb.move(0, 1); game.step(1 / 60); maxY = Math.max(maxY, S.position.y) }
      lb.move(0, 0)
      // 柴门两边的竹篱（1.6 米）落成了、横在牌坊的柱脚：翻得过篱笆，上不了柱顶
      return { p1, p2: d.pieces(), up: maxY - d.spots.gateTop[1] }`)
    const get = (arr, id) => arr.find((p) => p.id === id)
    t.expect(get(a.p1, 'chaimen').state === 'inked' && get(a.p1, 'paifang').state === 'faded', `劈了柴门：柴门落成，牌坊褪成灰痕`)
    t.expect(get(a.p2, 'paifang').state === 'faded' && get(a.p2, 'paifang').solid === 0 && a.up < 2.5, `再去推牌坊：不落、不实、爬不上（最高离台基 ${r2(a.up)} 米）`)
    await fresh()
    const b = await t.eval(`
      lb.ai(false)
      const d = lb.drafts(), S = game.player.state
      d.fix('paifang', 'climb')
      const h = d.hint('chaimen')
      lb.teleport(h.pos[0], h.pos[2], h.pos[1], h.yaw)
      game.events.emit('combat:swing', { who: 'player', move: 'heavy.heng', pos: S.position.clone(), yaw: h.yaw })
      for (let i = 0; i < 30; i++) game.step(1 / 60)
      return d.pieces()`)
    t.expect(get(b, 'paifang').state === 'inked' && get(b, 'chaimen').state === 'faded' && get(b, 'chaimen').solid === 0, `落了牌坊：柴门褪掉，再劈也不落`)
  }

  // ───────────── 真存档：两条捷径刷新以后还在 ─────────────
  if (want('reload')) {
    console.log('— 刷新以后捷径还在 —')
    const page = t.page
    const ready = () => page.waitForFunction(() => window.__lb && window.__lb.ready === true, null, { timeout: 90_000 })
    await t.open('t=0.4', { harness: false })
    await page.evaluate((k) => localStorage.removeItem(k), KEY)
    await page.reload({ waitUntil: 'load' })
    await ready()
    await t.eval(`
      const d = game.save.data
      d.introDone = true; d.brush = true
      d.pos = [-104, 30, 300]
      game.save.commit()
      lb.drafts().fix('huilang', 'glide'); lb.drafts().fix('houmen', 'cleave')
      return true`)
    const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), KEY)
    t.expect(saved?.strokes?.['gaoyuan:huilang'] && saved?.strokes?.['gaoyuan:houmen'], `两条捷径写进存档 ${JSON.stringify(saved?.strokes)}`)
    await page.reload({ waitUntil: 'load' })
    await ready()
    await page.waitForTimeout(800)
    const r = await t.eval(`
      const d = lb.drafts(), W = game.world
      return { pieces: d.pieces(), mid: d.spots.bridgeMid, ground: W.heightAt(d.spots.bridgeMid[0], d.spots.bridgeMid[2]), top: d.spots.corridorTop }`)
    const get = (id) => r.pieces.find((p) => p.id === id)
    for (const id of ['huilang', 'houmen']) t.expect(get(id).state === 'inked' && get(id).solid === get(id).segs, `刷新后 ${id} 还是落成的、实的（${get(id).solid}/${get(id).segs}）`)
    t.expect(get('paifang').state === 'charcoal' && get('yuanqiang').state === 'charcoal', `没落的还是炭稿`)
    // 真站上去：放在桥当中、廊里头一米高处，等一秒，看脚下
    for (const [name, p] of [['桥', r.mid], ['爬山廊', r.top]]) {
      await t.eval(`lb.teleport(${p[0]}, ${p[2]}, ${p[1] + 1}); return true`)
      await page.waitForTimeout(1200)
      const s = await t.eval(`const s = game.player.state; return { y: s.position.y, move: s.move }`)
      t.expect(Math.abs(s.y - p[1]) < 0.6 && s.move === 'ground', `刷新后${name}接得住人（脚下 ${r2(s.y)}，面 ${r2(p[1])}，${s.move}）`)
    }
    await page.evaluate((k) => localStorage.removeItem(k), KEY)
  }

  // ───────────── 遭遇：半径、收稿 ─────────────
  if (want('enc')) {
    console.log('— 遭遇的进与退 —')
    await fresh()
    await t.eval(`lb.god(true); game.save.data.brush = true; game.events.emit('brush:take', {}); return true`)
    await t.advance(14)
    const encs = (await t.eval(`return lb.encounters().encounters.map((e) => e.id)`))
    let hoverTested = false
    for (const id of encs) {
      const r = await t.eval(`
        const S = game.player.state
        const snap = () => lb.encounters().encounters.find((e) => e.id === '${id}')
        const e0 = snap()
        const c = e0.slots.reduce((a, s) => [a[0] + s.home[0] / e0.slots.length, a[1] + s.home[2] / e0.slots.length], [0, 0])
        // 远处（60 米，挑离别的遭遇最远的那个方向）站一会儿：生成了、没交战
        const others = lb.encounters().encounters.filter((e) => e.id !== '${id}').map((e) => e.slots[0].home)
        let off = [60, 0], best = -1
        for (const o of [[60, 0], [-60, 0], [0, 60], [0, -60]]) {
          const m = Math.min(...others.map((h) => Math.hypot(c[0] + o[0] - h[0], c[1] + o[1] - h[2])))
          if (m > best) { best = m; off = o }
        }
        lb.teleport(c[0] + off[0], c[1] + off[1], undefined, 0)
        for (let i = 0; i < 30; i++) game.step(1 / 60)
        const far = { cur: game.combat.encounter, spawned: snap().spawned }
        // 走进半径：交战
        lb.teleport(c[0] + 6, c[1] + 2, undefined, 0)
        let engagedAt = -1
        for (let i = 0; i < 120 && engagedAt < 0; i++) { game.step(1 / 60); if (game.combat.encounter === '${id}') engagedAt = i }
        // 打一会儿：AI 开着，疵追过来；再把头一只挪开 3 米、削掉大半墨（收稿要把这些都还原）
        for (let i = 0; i < 90; i++) game.step(1 / 60)
        const b0 = lb.enemy(snap().slots[0].id)
        if (b0) { b0.combatant.pos.x += 3; b0.combatant.ink = Math.max(1, b0.combatant.inkMax * 0.3) }
        game.step(1 / 60)
        const dist = () => snap().slots.map((s) => { const b = lb.enemies().find((x) => x.id === s.id); return b ? Math.hypot(b.pos[0] - s.home[0], b.pos[2] - s.home[2]) : -1 })
        const moved = Math.max(...dist())
        // 入画半径的两边：差 1.5 米在里头还打着，出去 1.5 米就收稿（量的是到场中心的水平距离）
        const L = e0.leash, ec = e0.center, ux = off[0] / 60, uz = off[1] / 60
        lb.teleport(ec[0] + ux * (L - 1.5), ec[1] + uz * (L - 1.5), undefined, 0)
        for (let i = 0; i < 30; i++) game.step(1 / 60)
        const inside = game.combat.encounter === '${id}'
        lb.teleport(ec[0] + ux * (L + 1.5), ec[1] + uz * (L + 1.5), undefined, 0)
        let leftAt = -1
        for (let i = 0; i < 60 && leftAt < 0; i++) { game.step(1 / 60); if (game.combat.encounter !== '${id}') leftAt = i }
        for (let i = 0; i < 120; i++) game.step(1 / 60)
        const back = dist()
        const full = snap().slots.every((s) => { const b = lb.enemies().find((x) => x.id === s.id); return b && b.ink === b.inkMax })
        return { far, engagedAt, inside, L, leftAt, back, moved, full, log: lb.encounters().log.slice(-4) }`)
      t.expect(!r.far.cur && r.far.spawned, `${id}：60 米外已生成、不交战`)
      t.expect(r.engagedAt >= 0, `${id}：进半径就交战（第 ${r.engagedAt} 帧）`)
      t.expect(r.inside, `${id}：入画半径（${r.L} 米）以内还打着`)
      t.expect(r.leftAt >= 0 && r.log.some((l) => l.what === 'shoushao:leash' && l.enc === id), `${id}：出了 ${r.L} 米就收稿（第 ${r.leftAt} 帧）`)
      t.expect(r.moved > 2 && r.back.every((d) => d >= 0 && d < 1) && r.full, `${id}：收稿后都回了家、墨回满（收稿前离家最远 ${r2(r.moved)} 米；收稿后 ${JSON.stringify(r.back.map(r2))}）`)
      if (!hoverTested) {
        hoverTested = true
        const h = await t.eval(`
          const S = game.player.state
          const e0 = lb.encounters().encounters.find((e) => e.id === '${id}')
          const c = e0.slots.reduce((a, s) => [a[0] + s.home[0] / e0.slots.length, a[1] + s.home[2] / e0.slots.length], [0, 0])
          lb.teleport(c[0] + 5, c[1] + 2, undefined, 0)
          for (let i = 0; i < 90; i++) { game.step(1 / 60); if (game.combat.encounter === '${id}') break }
          const engaged = game.combat.encounter
          // 头顶 9 米悬着（每帧放回去，模拟待在上升气流里）：5 秒时还在交战，6 秒过后收稿
          const hover = (sec) => { for (let i = 0; i < sec * 60; i++) { const g0 = game.world.heightAt(c[0] + 5, c[1] + 2); lb.teleport(c[0] + 5, c[1] + 2, g0 + 9.2, 0); game.step(1 / 60); if (game.combat.encounter !== '${id}') return i / 60 } return -1 }
          const t5 = hover(5)
          const still = game.combat.encounter
          const t6 = hover(1.5)
          const log = lb.encounters().log.slice(-3)
          lb.teleport(c[0] + 80, c[1], undefined, 0); for (let i = 0; i < 30; i++) game.step(1 / 60)
          return { engaged, t5, still, t6, log }`)
        t.expect(h.engaged === id && h.t5 < 0 && h.still === id, `${id}：头顶悬着 5 秒还在交战`)
        t.expect(h.t6 >= 0 && h.log.some((l) => l.what === 'shoushao:hover' && l.enc === id), `${id}：悬满 6 秒收稿（又悬了 ${r2(h.t6)} 秒）`)
      }
    }
    // 交战中不存档
    const ns = await t.eval(`
      let commits = 0
      const orig = game.save.commit.bind(game.save)
      game.save.commit = () => { commits++; return orig() }
      const e0 = lb.encounters().encounters.find((e) => e.id === 'huiwang')
      const h = e0.slots[0].home
      lb.teleport(h[0] + 3, h[2] + 2, undefined, 0)
      for (let i = 0; i < 60; i++) game.step(1 / 60)
      const engaged = game.combat.encounter
      const last0 = lb.encounters().lastRest
      lb.drafts().fix('yuanqiang', 'climb')
      lb.rest('huiwang')
      // 日志的自动存档每 10 秒一次：交战 12 秒
      for (let i = 0; i < 60 * 12; i++) game.step(1 / 60)
      const during = commits, still = game.combat.encounter
      game.save.commit = orig
      return { engaged, still, during, last0, last: lb.encounters().lastRest }`)
    t.expect(ns.engaged === 'huiwang' && ns.still === 'huiwang' && ns.during === 0, `交战中不存档（12 秒里 ${ns.during} 次）`)
    t.expect(ns.last === ns.last0, `交战中歇不了（最后一处歇还是 ${JSON.stringify(ns.last)}）`)
  }

  // ───────────── 茅屋的第一只墨滴 ─────────────
  if (want('flee')) {
    console.log('— 茅屋的第一只墨滴 —')
    await fresh()
    const r0 = await t.eval(`
      lb.teleport(-30, 262, undefined, 0)
      for (let i = 0; i < 120; i++) game.step(1 / 60)
      const e = lb.encounters()
      return { flee: e.flee.state, present: e.encounters.find((x) => x.id === 'diyidi').present, spawned: lb.enemies().filter((x) => String(x.id).includes('diyidi')).length }`)
    t.expect(r0.flee === 'wait' && !r0.present && r0.spawned === 0, `没拿笔：墨滴不在（${JSON.stringify(r0)}）`)
    const r1 = await t.eval(`
      lb.teleport(4, 206, undefined, 0)
      game.save.data.brush = true
      game.events.emit('brush:take', {})
      const track = []
      let arrived = -1
      for (let i = 0; i < 60 * 14; i++) {
        game.step(1 / 60)
        const e = lb.encounters()
        if (i % 60 === 0 && e.flee.bead) track.push(e.flee.bead.map((v) => +v.toFixed(1)))
        if (arrived < 0 && e.flee.state === 'done') arrived = i / 60
      }
      const e = lb.encounters()
      return { arrived, track, present: e.encounters.find((x) => x.id === 'diyidi').present, dots: e.flee.dots }`)
    t.expect(r1.track.length > 2 && r1.track[1][2] > r1.track[0][2], `拿了笔：墨滴往南逃 ${JSON.stringify(r1.track.slice(0, 4))}`)
    t.expect(r1.arrived > 0 && r1.present, `逃到竹篱（${r2(r1.arrived)} 秒）以后才在场`)
    const r2b = await t.eval(`
      lb.teleport(-33, 266, undefined, 0)
      for (let i = 0; i < 120; i++) game.step(1 / 60)
      return { spawned: lb.enemies().filter((x) => String(x.id).includes('diyidi')).length, cur: game.combat.encounter }`)
    t.expect(r2b.spawned === 1 && r2b.cur === 'diyidi', `走近竹篱：那一只在、交战 ${JSON.stringify(r2b)}`)
  }

  // ───────────── 画室与砚堂 ─────────────
  if (want('rooms')) {
    console.log('— 画室、砚堂 —')
    await fresh()
    const r = await t.eval(`
      lb.ai(false)
      const d = lb.drafts()
      const items = () => lb.interact().items
      const seats = lb.seats.list().map((s) => s.id)
      // 画案：看稿
      const desk = items().find((i) => i.id === 'draft:desk')
      const act = lb.act('draft:desk')
      let busy = lb.interact().busy
      for (let i = 0; i < 60 * 7; i++) game.step(1 / 60)
      const after = lb.interact().busy
      // 画室的坐处 = 歇处②
      const sit = lb.act('seat:huashi')
      for (let i = 0; i < 60; i++) game.step(1 / 60)
      const rest = lb.encounters().lastRest
      for (let i = 0; i < 60 * 8 && lb.interact().busy; i++) { if (i === 60 * 3) lb.hold('interact', true); if (i === 60 * 3 + 2) lb.hold('interact', false); game.step(1 / 60) }
      // 题壁：走到墙前，字显出来；院门：头一回走到，轻声一句
      const said = []
      const ui = game.ui, ins0 = ui.inscribe, wh0 = ui.whisper
      ui.inscribe = (text, ...a) => { said.push(['inscribe', text]); return ins0.call(ui, text, ...a) }
      ui.whisper = (text, ...a) => { said.push(['whisper', text]); return wh0.call(ui, text, ...a) }
      const ins = d.spots.inscription
      lb.teleport(ins[0], ins[2], undefined, 0)
      for (let i = 0; i < 30; i++) game.step(1 / 60)
      const gt = d.spots.gateTop
      lb.teleport(gt[0] + 6, gt[2] + 4, undefined, 0)
      for (let i = 0; i < 30; i++) game.step(1 / 60)
      ui.inscribe = ins0; ui.whisper = wh0
      return { seats, desk: !!desk, act, busy, after, sit, rest, said }`)
    t.expect(r.seats.includes('huashi') && r.seats.includes('yantang'), `画室、砚堂两处坐处登记了 ${JSON.stringify(r.seats)}`)
    t.expect(r.desk && r.act.ok && r.busy && !r.after, `画案“看稿”能看、看完交还`)
    t.expect(r.sit.ok && r.rest === 'huashi', `坐画室：歇处② (${r.rest})`)
    t.expect(r.said.some(([k, s]) => k === 'inscribe' && s.includes('墨猪无骨')), `题壁跟前显出“墨猪无骨，以竹为骨” ${JSON.stringify(r.said)}`)
    t.expect(r.said.some(([k, s]) => k === 'whisper' && s.startsWith('画师只起了稿')), `头一回走到院门：轻声一句`)
  }
}
