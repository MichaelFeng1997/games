// 山水构图的回归测试：用数字核对“卷首”这一段的设计。
//
//   node tools/play.mjs tools/scenarios/world-check.mjs
//
// 核对的内容：
//   · 烘焙时间、近处网格的三角形数
//   · 出生点、五处颜料、所有地标都在可游玩范围内，脚下站得住、周围有余地
//   · 苔岸、赭坡只靠走就到得了（坡度 ≤ 46°，水深 ≤ 1.1 米）
//   · 青崖、丹岩、主峰之巅走不到，但带 100 点气能爬上去；每一段要爬多高、在哪里歇脚
//   · 主峰至少有两条路线（南壁、东线）各自 100 点气可登
//   · 湖心岛离最近的岸要游多远
//   · 各片水的水面高度；干地上没有水
//   · 几条撑伞滑翔的直线：滑得到、沿途不撞山
// 路线模型见 world-lib.mjs。

import { ANALYSE_JS } from './world-lib.mjs'

/** 每处要爬的颜料：第一段（离开走得到的地面后）要爬的高度范围，每段的上限 */
const CLIMBS = {
  blue: { first: [16, 24], maxPitch: 24 },
  red: { maxPitch: 27 },
  gold: { first: [8, 24], maxPitch: 24, minPitches: 3 },
}

export default async function (t) {
  await t.open('t=0.4')

  // ── 烘焙 ──
  const bake = await t.eval(`
    const m = await import('/src/world/heightfield.ts');
    let best = 1e9;
    for (let k = 0; k < 2; k++) { const t0 = performance.now(); m.bakeHeights(); best = Math.min(best, performance.now() - t0); }
    const near = game.scene.getObjectByName('terrain');
    const far = game.scene.getObjectByName('terrain-far');
    return { ms: best, near: near.geometry.index.count / 3, far: far.geometry.index.count / 3 };
  `)
  console.log(`烘焙 ${bake.ms.toFixed(0)} ms；近处网格 ${(bake.near / 1000).toFixed(0)}k 三角形，远山 ${(bake.far / 1000).toFixed(0)}k`)
  t.expect(bake.ms < 1500, `烘焙时间 ${bake.ms.toFixed(0)} ms < 1500`)
  t.expect(bake.near < 900_000, `近处网格 ${bake.near} 三角形 < 900k`)

  await t.eval(ANALYSE_JS)

  // ── 地点：范围、落脚 ──
  const places = await t.eval(`
    const A = window.__wa, W = game.world, L = W.layout, out = [];
    const add = (kind, name, p, rad, extra) => {
      const f = A.footing(p.x, p.z, rad);
      out.push({ kind, name, x: +p.x.toFixed(1), y: +p.y.toFixed(1), z: +p.z.toFixed(1), r: Math.hypot(p.x, p.z),
        stand: f.standable, relief: f.relief, ground: W.heightAt(p.x, p.z), water: W.waterLevelAt(p.x, p.z), need: A.needAt(p.x, p.z, Math.max(2, rad)), ...extra });
    };
    add('spawn', '卷首', L.spawn.pos, 3);
    for (const p of L.pigments) add('pigment', p.place, p.pos, 2, { id: p.id });
    for (const m of L.landmarks) add(m.kind, m.name, m.pos, m.kind === 'pillar' ? (m.data && m.data.radius) || 5 : 3,
      { id: m.id, access: (m.data && m.data.access) || null, end: m.end ? [m.end.x, m.end.y, m.end.z] : null, scale: m.scale ?? null, endGround: m.end ? W.heightAt(m.end.x, m.end.z) : null, endWater: m.end ? W.waterLevelAt(m.end.x, m.end.z) : null });
    return { list: out, playRadius: L.playRadius, updrafts: L.updrafts.map(u => ({ x: u.pos.x, y: u.pos.y, z: u.pos.z, ground: W.heightAt(u.pos.x, u.pos.z), water: W.waterLevelAt(u.pos.x, u.pos.z), r: u.radius, s: u.strength, h: u.height })) };
  `)
  const PR = places.playRadius
  const fmt = (v) => (v === Infinity ? '∞' : String(v))
  console.log('\n地点                 坐标 (x, y, z)            离中心  站得住  高差   need')
  for (const p of places.list) {
    console.log(
      `${(p.name + '（' + p.kind + '）').padEnd(16, '　')} (${p.x}, ${p.y}, ${p.z})`.padEnd(48) +
        `${p.r.toFixed(0).padStart(4)}  ${(p.stand * 100).toFixed(0).padStart(4)}%  ${p.relief.toFixed(1).padStart(4)}  ${fmt(p.need)}`,
    )
    t.expect(p.r <= PR - 12, `${p.name} 在可游玩范围内（${p.r.toFixed(0)} ≤ ${PR - 12}）`)
    if (p.kind === 'pillar') {
      t.expect(p.water === -Infinity, `${p.name} 立在干地上`)
      t.expect(p.relief < Math.max(6, p.scale * 0.25), `${p.name} 脚下不太斜（高差 ${p.relief.toFixed(1)}）`)
      continue
    }
    if (p.kind === 'waterfall') {
      t.expect(p.end && p.end[1] < p.y - (p.id === 'waterfall' ? 30 : 2.5), `${p.name} 落差 ${(p.y - p.end[1]).toFixed(0)} 米`)
      t.expect(p.ground < p.y + 1.2 && p.ground > p.y - 6, `${p.name} 的瀑顶贴着石沿（地面 ${p.ground.toFixed(1)}）`)
      t.expect(p.endWater > -Infinity, `${p.name} 落进水里`)
      continue
    }
    if (p.kind === 'boat') {
      t.expect(p.water > p.ground + 0.3, `${p.name} 浮在水上`)
      continue
    }
    if (p.kind === 'bridge') {
      t.expect(p.endGround > -0.6 && p.ground > -0.6, `${p.name} 两头搭在岸上（${p.ground.toFixed(1)} / ${p.endGround.toFixed(1)}）`)
      continue
    }
    const need = p.kind === 'peak' ? 0.75 : p.kind === 'pigment' ? 0.85 : 0.9
    t.expect(p.stand >= need, `${p.name} 脚下站得住（${(p.stand * 100).toFixed(0)}%）`)
    t.expect(p.relief < (p.kind === 'pigment' || p.kind === 'peak' ? 1.6 : 2.2), `${p.name} 脚下平整（高差 ${p.relief.toFixed(1)}）`)
    t.expect(p.water === -Infinity || p.water < p.ground, `${p.name} 不在水里`)
  }
  for (const u of places.updrafts) {
    t.expect(Math.hypot(u.x, u.z) <= PR, `气流 (${u.x.toFixed(0)}, ${u.z.toFixed(0)}) 在范围内`)
    t.expect(Math.abs(u.y - Math.max(u.ground, u.water)) < 3, `气流 (${u.x.toFixed(0)}, ${u.z.toFixed(0)}) 从地面/水面起`)
  }

  // ── 只靠走 ──
  const by = (name) => places.list.find((p) => p.name === name || p.id === name)
  for (const id of ['green', 'ochre']) t.expect(by(id).need === 0, `${by(id).name} 只靠走就能到`)
  for (const p of places.list)
    if (['hut', 'pavilion', 'vista', 'stele', 'gate'].includes(p.kind) && p.name !== '湖心亭' && !p.access)
      t.expect(p.need === 0, `${p.name} 只靠走就能到（need=${fmt(p.need)}）`)

  // ── 要爬的 ──
  const routes = await t.eval(`
    const A = window.__wa, L = game.world.layout, out = {};
    for (const p of L.pigments) out[p.id] = { need: A.needAt(p.pos.x, p.pos.z, 2), r100: A.route(100, p.pos.x, p.pos.z, 2), r160: A.route(160, p.pos.x, p.pos.z, 2) };
    const g = L.pigments.find(p => p.id === 'gold').pos;
    // 两条线：只许走南壁（东边山坳一带封掉），只许走东线（南壁封掉）
    // 丹岩的直攀线：从潭边爬上去（瀑布口以北、东西两道山嘴都封掉，只能从潭边上）
    const red = L.pigments.find(p => p.id === 'red').pos;
    out.redDirect = A.route(100, red.x, red.z, 2, { block: (x, z) => z < -184 || (x < 18 && z < -120) || (x > 62 && z < -100) });
    out.goldSouth = A.route(100, g.x, g.z, 2, { block: (x, z) => x > 105 && z < -180 });
    out.goldEast = A.route(100, g.x, g.z, 2, { block: (x, z) => z > -270 && z < -150 && x > -70 && x < 115 });
    return out;
  `)
  const showRoute = (label, segs) => {
    if (!segs) return console.log(`  ${label}: 到不了`)
    console.log(`  ${label}: ${segs.length} 段`)
    for (const s of segs)
      console.log(
        `    (${s.from.join(', ')}) → (${s.to.join(', ')})  爬 ${s.climb < 0 ? '?' : s.climb + ' 米'}，耗气 ${s.cost}${s.open ? '（终点不是歇脚处）' : ''}`,
      )
  }
  console.log('\n要爬的地方')
  for (const id of ['blue', 'red', 'gold']) {
    const r = routes[id]
    const site = by(id)
    console.log(`${site.name}: need=${fmt(r.need)}`)
    showRoute('100 点气', r.r100)
    const spec = CLIMBS[id]
    t.expect(r.need > 0, `${site.name} 不能只靠走就到`)
    t.expect(r.need <= 100, `${site.name} 带 100 点气爬得上去（need=${fmt(r.need)}）`)
    if (!r.r100) continue
    const pitches = r.r100.filter((s) => s.climb > 3)
    const first = pitches[0]
    if (first && spec.first) t.expect(first.climb >= spec.first[0] && first.climb <= spec.first[1], `${site.name} 第一段爬 ${first.climb} 米（${spec.first.join('–')}）`)
    for (const s of pitches) t.expect(s.climb <= spec.maxPitch, `${site.name} 每段不超过 ${spec.maxPitch} 米（这段 ${s.climb}）`)
    if (spec.minPitches) t.expect(pitches.length >= spec.minPitches, `${site.name} 至少 ${spec.minPitches} 段（${pitches.length}）`)
  }
  showRoute('丹岩·潭边直攀', routes.redDirect)
  t.expect(!!routes.redDirect, '丹岩能从潭边直接爬上去')
  if (routes.redDirect) {
    const p = routes.redDirect.filter((s) => s.climb > 3)
    t.expect(p.length === 1 && p[0].climb >= 18 && p[0].climb <= 25, `丹岩从潭边一段爬 18–25 米（${p.map((s) => s.climb).join(' + ')}）`)
  }
  showRoute('主峰·南壁线', routes.goldSouth)
  showRoute('主峰·东线', routes.goldEast)
  t.expect(!!routes.goldSouth, '主峰南壁线 100 点气可登')
  t.expect(!!routes.goldEast, '主峰东线 100 点气可登')

  // ── 湖心岛 ──
  const swim = await t.eval(`
    const A = window.__wa, L = game.world.layout, { n, H, D, stand, idx } = A;
    const isl = L.landmarks.find(m => m.id === 'lake-pavilion').pos;
    // 岛上站得住的格子
    const onIsland = new Uint8Array(n * n); const st = [idx(isl.x, isl.z)]; onIsland[st[0]] = 1;
    const NB = [1, -1, n, -n];
    while (st.length) { const i = st.pop(); for (const k of NB) { const j = i + k; if (!onIsland[j] && stand[j] && D[j] <= 0.05) { onIsland[j] = 1; st.push(j); } } }
    // 从岛岸出发，穿过水，最先碰到的别处干地
    const dist = new Float32Array(n * n).fill(Infinity), deep = new Float32Array(n * n);
    const q = []; for (let i = 0; i < n * n; i++) if (onIsland[i]) { dist[i] = 0; q.push(i); }
    let head = 0, hit = null;
    while (head < q.length && !hit) {
      const i = q[head++];
      for (const k of NB) { const j = i + k; if (dist[j] !== Infinity) continue;
        dist[j] = dist[i] + 1; deep[j] = deep[i] + (D[j] > 1.1 ? 1 : 0);
        if (D[j] <= 0.05 && stand[j] && !onIsland[j]) { hit = { d: dist[j], deep: deep[j], x: A.X(j), z: A.Z(j) }; break; }
        if (D[j] > 0.05 || !stand[j]) q.push(j); }
    }
    return hit;
  `)
  console.log(`\n湖心岛到最近的岸 (${swim?.x}, ${swim?.z})：${swim?.d} 米，其中深水 ${swim?.deep} 米`)
  t.expect(swim && swim.deep >= 28 && swim.deep <= 46, `湖心岛要游 28–46 米深水（${swim?.deep}）`)

  // ── 撑伞滑翔 ──
  // 直线滑过去：每前进 GLIDE 米掉 1 米（约定 10 m/s 前进、1.6 m/s 下沉 = 6.25，留点余量取 5.5）。
  // 沿线每一点离地（或水面、石峰顶）至少 3 米；头 10 米是起跳、最后 12 米是落地，不算。
  const glides = await t.eval(`
    const W = game.world, L = W.layout, P = (await import('/src/world/heightfield.ts')).PLACE;
    const GLIDE = 5.5, pillars = L.landmarks.filter(m => m.kind === 'pillar');
    const site = (id) => L.pigments.find(p => p.id === id).pos;
    const mark = (id) => L.landmarks.find(m => m.id === id).pos;
    const line = (name, a, b) => {
      const len = Math.hypot(b.x - a.x, b.z - a.z); let worst = Infinity, at = null;
      for (let d = 10; d <= len - 12; d += 1) {
        const t = d / len, x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t, y = a.y + 1.6 - d / GLIDE;
        let g = Math.max(W.heightAt(x, z), W.waterLevelAt(x, z));
        for (const p of pillars) if (Math.hypot(x - p.pos.x, z - p.pos.z) < (p.data.radius || 6) * 1.3 + 1) g = Math.max(g, p.pos.y + p.scale);
        if (y - g < worst) { worst = y - g; at = [Math.round(x), Math.round(z)]; }
      }
      return { name, len: Math.round(len), arrive: +(a.y + 1.6 - len / GLIDE - b.y).toFixed(1), clear: +worst.toFixed(1), at };
    };
    const lip = { x: P.fallLip.x, y: P.tarn.level, z: P.fallLip.z - 1.5 };
    const out = [
      line('青崖 → 苔岸（穿石林）', site('blue'), site('green')),
      line('瀑布口 → 湖心亭', lip, mark('lake-pavilion')),
      line('半山亭 → 赭坡', mark('mid-pavilion'), site('ochre')),
      line('主峰之巅 → 湖心亭', site('gold'), mark('lake-pavilion')),
      line('主峰之巅 → 卷首', site('gold'), L.spawn.pos),
      line('万笏台 → 苔岸', mark('pillar-view'), site('green')),
    ];
    // 石林里那股气流：顶上要高过最高的几根石峰，才落得到峰顶
    const u = L.updrafts.find(u => Math.hypot(u.pos.x + 160, u.pos.z + 160) < 30);
    const tops = pillars.map(p => p.pos.y + p.scale).sort((a, b) => b - a);
    return { lines: out, updraftTop: u ? u.pos.y + u.height : null, pillarTops: tops.slice(0, 3).map(v => +v.toFixed(1)) };
  `)
  console.log('\n撑伞滑翔（滑翔比 5.5）')
  for (const g of glides.lines) {
    console.log(`  ${g.name}: ${g.len} 米，到达时高出 ${g.arrive} 米，沿途最低离地 ${g.clear} 米 @ (${g.at})`)
    t.expect(g.arrive > 0 && g.clear >= 3, `${g.name} 滑得过去`)
  }
  console.log(`  石林气流顶 ${glides.updraftTop?.toFixed(1)}，最高的石峰顶 ${glides.pillarTops.join(' / ')}`)
  t.expect(glides.updraftTop > glides.pillarTops[0] + 5, '石林的气流能把人送上最高的石峰')

  // ── 水 ──
  const waters = await t.eval(`
    const W = game.world, L = W.layout, P = (await import('/src/world/heightfield.ts')).PLACE;
    const lv = (x, z) => W.waterLevelAt(x, z);
    return {
      lake: lv(-40, 0), tarn: lv(P.tarn.x, P.tarn.z), pool: lv(P.pool.x, P.pool.z),
      spawn: lv(L.spawn.pos.x, L.spawn.pos.z), summit: lv(P.summit.x, P.summit.z), saddle: lv(P.saddle.x, P.saddle.z),
      tarnLevel: P.tarn.level, poolLevel: P.pool.level,
      surf: { spawn: W.surfaceAt(L.spawn.pos.x, L.spawn.pos.z), lake: W.surfaceAt(-40, 0),
        ochre: W.surfaceAt(L.pigments.find(p => p.id === 'ochre').pos.x, L.pigments.find(p => p.id === 'ochre').pos.z),
        summit: W.surfaceAt(P.summit.x, P.summit.z), trail: W.surfaceAt(206, -124) },
    };
  `)
  console.log('\n水面', JSON.stringify(waters))
  // 湖面是一张 0 米的大平面：低于 0 的地方都会被它淹掉。所以低于 0 的地必须都和湖连着，不能有孤立的水坑
  const stray = await t.eval(`
    const W = game.world, G = 2, half = 460, n = Math.round(2 * half / G) + 1;
    const wet = new Uint8Array(n * n), seen = new Uint8Array(n * n);
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) if (W.heightAt(-half + ix * G, -half + iz * G) < 0) wet[iz * n + ix] = 1;
    const s0 = Math.round(half / G) * n + Math.round(half / G), st = [s0]; seen[s0] = 1;
    while (st.length) { const i = st.pop(); for (const k of [1, -1, n, -n]) { const j = i + k; if (j >= 0 && j < n * n && wet[j] && !seen[j]) { seen[j] = 1; st.push(j); } } }
    const out = [];
    for (let i = 0; i < n * n; i++) if (wet[i] && !seen[i]) { const x = -half + (i % n) * G, z = -half + Math.floor(i / n) * G; if (Math.hypot(x, z) < 430) out.push([x, z]); }
    return out;
  `)
  t.expect(stray.length === 0, `没有和湖不相连的水坑（${stray.length} 处${stray.length ? '，如 ' + stray.slice(0, 3).join(' ') : ''}）`)
  t.expect(waters.lake === 0, '湖面 = 0')
  t.expect(waters.tarn === waters.tarnLevel, '悬湖水面')
  t.expect(waters.pool === waters.poolLevel, '潭水面')
  t.expect(waters.spawn === -Infinity && waters.summit === -Infinity && waters.saddle === -Infinity, '干地上没有水')
  t.expect(waters.surf.spawn === 'grass' && waters.surf.lake === 'water', '脚下材质：卷首是草，湖里是水')
  t.expect(waters.surf.ochre === 'earth' && waters.surf.trail === 'earth' && waters.surf.summit === 'rock', '脚下材质：赭坡、山路是土，峰顶是石')
}
