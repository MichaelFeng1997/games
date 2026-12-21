// 山水构图的分析工具（在页面里执行的代码片段），world-map.mjs 和 world-check.mjs 共用。
//
// ANALYSE_JS 定义页面里的 window.__wa = analyse()：把世界采样成 1 米格网，然后回答
// “带着 S 点气，从卷首出发，只靠走、游、爬，能到哪里”。模型用的数字：
//   走：脚下坡度 ≤ 46°，水深 ≤ 1.1 米，不耗气
//   歇：一块 3×3 米都站得住的平地（不是刀刃、不是石尖）才算歇脚处，到了气就满
//   游：每米 2 点气（3 m/s，6 点/秒）
//   爬：向上每米 3.9 点（2.3 m/s，9 点/秒），横移每米 3.5 点，向下松手滑落不耗气
// need[i] = 到达这一格所需的最小气量上限（0 = 走得到，Infinity = 200 点也到不了）。
// route(S, x, z) 给出带 S 点气到 (x,z) 的一条路：每一段“歇脚处 → 爬/游 → 下一个歇脚处”。

export const ANALYSE_JS = `
window.__wa = window.__wa || (() => {
  const W = game.world, L = W.layout;
  const G = 1, half = 500, n = Math.round(2 * half / G) + 1;
  const H = new Float32Array(n * n), D = new Float32Array(n * n);
  for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
    const x = -half + ix * G, z = -half + iz * G, i = iz * n + ix;
    const h = W.heightAt(x, z); H[i] = h;
    const wl = W.waterLevelAt(x, z); D[i] = wl > h ? wl - h : 0;
  }
  const tan46 = Math.tan(46 * Math.PI / 180);
  // 站得住：坡度 ≤ 46°，水不过腰
  const stand = new Uint8Array(n * n), slope = new Float32Array(n * n);
  for (let iz = 1; iz < n - 1; iz++) for (let ix = 1; ix < n - 1; ix++) {
    const i = iz * n + ix;
    const gx = (H[i + 1] - H[i - 1]) / (2 * G), gz = (H[i + n] - H[i - n]) / (2 * G);
    const s = Math.hypot(gx, gz); slope[i] = s;
    stand[i] = s <= tan46 && D[i] <= 1.1 ? 1 : 0;
  }
  // 歇得住：自己和周围八格都站得住，而且不在水里
  const rest = new Uint8Array(n * n);
  const NB = [1, -1, n, -n, n + 1, n - 1, -n + 1, -n - 1];
  const RUN = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];
  for (let iz = 1; iz < n - 1; iz++) for (let ix = 1; ix < n - 1; ix++) {
    const i = iz * n + ix; if (!stand[i] || D[i] > 0.3) continue;
    let c = 0; for (let k = 0; k < 8; k++) c += stand[i + NB[k]];
    rest[i] = c === 8 ? 1 : 0;
  }
  const idx = (x, z) => Math.round((z + half) / G) * n + Math.round((x + half) / G);
  const X = (i) => -half + (i % n) * G, Z = (i) => -half + Math.floor(i / n) * G;
  const pr = L.playRadius + 40, pr2 = pr * pr;
  const inPlay = new Uint8Array(n * n);
  for (let iz = 1; iz < n - 1; iz++) for (let ix = 1; ix < n - 1; ix++) {
    const x = -half + ix * G, z = -half + iz * G; inPlay[iz * n + ix] = x * x + z * z <= pr2 ? 1 : 0;
  }
  const Q = 4; // 每点气分成 4 档
  /**
   * 带着 S 点气能到的格子。opts.climb / opts.swim = false 禁止爬 / 游；opts.block(x,z) = true 的格子不许进。
   * 返回 { cost, lastRest, restFrom, restClimb, restCost }：cost = 离上次歇脚花了多少气（到不了为 Infinity）。
   */
  const reach = (S, opts = {}) => {
    const climb = opts.climb !== false, swim = opts.swim !== false;
    const cost = new Float32Array(n * n).fill(Infinity);
    const lastRest = new Int32Array(n * n).fill(-1), restFrom = new Int32Array(n * n).fill(-1);
    const climbSince = new Float32Array(n * n), restClimb = new Float32Array(n * n), restCost = new Float32Array(n * n);
    // 一路上最费气的那一段：气量相同时，取最难一段更省的路（路线才是“最好爬的那条”）
    const pathMax = new Float32Array(n * n).fill(Infinity);
    let ok = inPlay;
    if (opts.block) {
      ok = new Uint8Array(inPlay);
      for (let i = 0; i < n * n; i++) if (ok[i] && opts.block(X(i), Z(i))) ok[i] = 0;
    }
    const nb = Math.floor(S * Q) + 2;
    const buckets = Array.from({ length: nb }, () => []);
    const heads = new Int32Array(nb);
    const start = idx(L.spawn.pos.x, L.spawn.pos.z);
    cost[start] = 0; lastRest[start] = start; pathMax[start] = 0; buckets[0].push(start);
    let b = 0;
    while (b < nb) {
      const q = buckets[b];
      if (heads[b] >= q.length) { b++; continue; }
      const i = q[heads[b]++]; const ci = cost[i];
      if (Math.floor(ci * Q) !== b) continue;
      if (q.length > 4 * n * n) break;
      for (let k = 0; k < 8; k++) {
        const j = i + NB[k]; if (!ok[j]) continue;
        const run = RUN[k] * G, dh = H[j] - H[i];
        let c, up = 0;
        if (D[j] > 1.1) { if (!swim) continue; c = ci + 2.0 * run; }              // 游
        else if (stand[i] && stand[j] && Math.abs(dh) <= 1.15 * run) c = ci;      // 走
        else if (D[i] > 1.1 && stand[j] && dh < 0.8) c = ci;                      // 上岸
        else {
          if (!climb) { if (dh > -0.2) continue; c = ci; }                        // 不许爬时只能往下滑
          else if (dh <= 0) c = ci;                                               // 松手滑落
          else { const d3 = Math.hypot(run, dh); c = ci + d3 * (dh > 0.3 * d3 ? 3.91 : 3.46); up = dh; }
        }
        if (c > S) continue;
        const reset = rest[j] === 1;
        const cc = reset ? 0 : c;
        const pm = Math.max(pathMax[i], c);
        if (cc > cost[j] || (cc === cost[j] && pm >= pathMax[j] - 0.5)) continue;
        cost[j] = cc; pathMax[j] = pm;
        if (reset) { lastRest[j] = j; restFrom[j] = lastRest[i]; restClimb[j] = climbSince[i] + up; restCost[j] = c; climbSince[j] = 0; }
        else { lastRest[j] = lastRest[i]; climbSince[j] = climbSince[i] + up; }
        const bb = Math.floor(cc * Q); buckets[bb].push(j);
        if (bb < b) b = bb;                                                       // 歇过脚，气又满了：回头再走
      }
    }
    return { cost, lastRest, restFrom, restClimb, restCost };
  };
  const LEVELS = [0, 20, 40, 60, 70, 80, 90, 100, 120, 140, 160, 180, 200];
  let need = null;
  const getNeed = () => {
    if (need) return need;
    need = new Float32Array(n * n).fill(Infinity);
    // 第 0 档：只走（不爬、不游）
    const c0 = reach(0, { climb: false, swim: false }).cost;
    for (let i = 0; i < n * n; i++) if (c0[i] < Infinity) need[i] = 0;
    for (let li = 1; li < LEVELS.length; li++) {
      const c = reach(LEVELS[li]).cost;
      for (let i = 0; i < n * n; i++) if (c[i] < Infinity && need[i] === Infinity) need[i] = LEVELS[li];
    }
    return need;
  };
  /** (x,z) 附近 rad 米内最容易到的格子的 need */
  const needAt = (x, z, rad = 1.5) => {
    const nd = getNeed(); let best = Infinity; const r = Math.ceil(rad / G);
    const cx = Math.round((x + half) / G), cz = Math.round((z + half) / G);
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dz * dz > r * r) continue;
      const i = (cz + dz) * n + cx + dx; if (stand[i] && nd[i] < best) best = nd[i];
    }
    return best;
  };
  /**
   * 带 S 点气到 (x,z) 附近（rad 米内）的路线：返回爬/游的各段 [{from:[x,z,h], to:[x,z,h], climb, cost}]，
   * 只列真正花了气的段（走路的段省略）。到不了返回 null。
   */
  const route = (S, x, z, rad = 2, opts = {}) => {
    const R = reach(S, opts); const r = Math.ceil(rad / G);
    const cx = Math.round((x + half) / G), cz = Math.round((z + half) / G);
    let tgt = -1;
    for (let dz = -r; dz <= r && tgt < 0; dz++) for (let dx = -r; dx <= r; dx++) {
      const i = (cz + dz) * n + cx + dx; if (R.cost[i] < Infinity && R.lastRest[i] >= 0) { tgt = i; break; }
    }
    if (tgt < 0) return null;
    const segs = []; let cur = R.lastRest[tgt]; let guard = 0;
    while (cur >= 0 && guard++ < 100000) {
      const from = R.restFrom[cur]; if (from < 0) break;
      if (R.restCost[cur] > 0.5) segs.push({ from: [X(from), Z(from), +H[from].toFixed(1)], to: [X(cur), Z(cur), +H[cur].toFixed(1)], climb: +R.restClimb[cur].toFixed(1), cost: +R.restCost[cur].toFixed(0) });
      cur = from;
    }
    segs.reverse();
    // 终点不是歇脚处时（尖顶、窄台），最后一段单独算
    if (R.lastRest[tgt] !== tgt && R.cost[tgt] > 0.5) { const lr = R.lastRest[tgt]; segs.push({ from: [X(lr), Z(lr), +H[lr].toFixed(1)], to: [X(tgt), Z(tgt), +H[tgt].toFixed(1)], climb: -1, cost: +R.cost[tgt].toFixed(0), open: true }); }
    return segs;
  };
  /** (x,z) 周围 rad 米内站得住的格子占比，以及高差 */
  const footing = (x, z, rad = 2) => {
    let tot = 0, ok = 0, lo = 1e9, hi = -1e9; const r = Math.ceil(rad / G);
    const cx = Math.round((x + half) / G), cz = Math.round((z + half) / G);
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dz * dz > r * r) continue;
      const i = (cz + dz) * n + cx + dx; tot++; ok += stand[i]; lo = Math.min(lo, H[i]); hi = Math.max(hi, H[i]);
    }
    return { standable: ok / tot, relief: hi - lo };
  };
  return { G, half, n, H, D, stand, rest, slope, idx, X, Z, reach, getNeed, needAt, route, footing, LEVELS };
})();
`
