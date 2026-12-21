// 设计用的分析图：俯视的坡度/等高线/可达性地图，外加任意一条线上的剖面。
// 不是游戏画面，是做地形时看的“施工图”。
//
//   node tools/play.mjs tools/scenarios/world-map.mjs                       整张图 → .shots/map.png
//   node tools/play.mjs tools/scenarios/world-map.mjs --region -80,-330,180,-80 --scale 4 --out map-peak
//   node tools/play.mjs tools/scenarios/world-map.mjs --line 36,-120,60,-310 --out prof-south   剖面 → .shots/prof-south.png
//
// 图例：绿 = 走得上去（坡度 ≤ 46°），黄 = 会滑（46°–58°），红褐 = 崖（> 58°），蓝 = 水（浅蓝能蹚）。
// 能站的地方按“从卷首出发至少要多少气才到得了”上色：绿 = 走得到，黄绿 ≤ 60，黄 ≤ 100，橙 ≤ 160，粉 ≤ 200，灰 = 到不了。
// 细线 10 米等高线，粗线 50 米。终端里同时打印每个地点所需的气量。

import { writeFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { SHOT_DIR } from '../lib.mjs'
import { ANALYSE_JS } from './world-lib.mjs'

export default async function (t, args) {
  await t.open('t=0.4')
  mkdirSync(SHOT_DIR, { recursive: true })
  const out = String(args.out || (args.line ? 'profile' : 'map'))

  if (args.line) {
    const [x0, z0, x1, z1] = String(args.line).split(',').map(Number)
    const url = await t.eval(`
      const W = game.world;
      const x0=${x0}, z0=${z0}, x1=${x1}, z1=${z1};
      const len = Math.hypot(x1-x0, z1-z0);
      const N = Math.ceil(len / 0.5);
      const hs = [], ws = [];
      let lo = 1e9, hi = -1e9;
      for (let i = 0; i <= N; i++) {
        const x = x0 + (x1-x0)*i/N, z = z0 + (z1-z0)*i/N;
        const h = W.heightAt(x, z); hs.push(h); ws.push(W.waterLevelAt(x, z));
        lo = Math.min(lo, h); hi = Math.max(hi, h);
      }
      lo = Math.floor(lo/10)*10 - 5; hi = Math.ceil(hi/10)*10 + 5;
      const S = Math.min(6, Math.max(2, 1300 / len));
      const cw = Math.ceil(len*S) + 80, ch = Math.ceil((hi-lo)*S) + 50;
      const c = document.createElement('canvas'); c.width = cw; c.height = ch;
      const g = c.getContext('2d');
      g.fillStyle = '#f4efe2'; g.fillRect(0,0,cw,ch);
      const X = (d) => 60 + d*S, Y = (h) => ch - 30 - (h-lo)*S;
      g.font = '11px monospace'; g.fillStyle = '#555'; g.strokeStyle = '#ddd';
      for (let h = Math.ceil(lo/10)*10; h <= hi; h += 10) { g.beginPath(); g.moveTo(60, Y(h)); g.lineTo(cw, Y(h)); g.stroke(); g.fillText(String(h), 8, Y(h)+4); }
      for (let d = 0; d <= len; d += 10) { g.beginPath(); g.moveTo(X(d), 0); g.lineTo(X(d), ch-30); g.stroke(); if (d % 20 === 0) g.fillText(String(d), X(d)-8, ch-10); }
      // 水
      g.fillStyle = 'rgba(80,140,200,0.45)';
      for (let i = 0; i < N; i++) if (ws[i] > hs[i]) g.fillRect(X(len*i/N), Y(ws[i]), S*0.5+1, (ws[i]-hs[i])*S);
      // 地面：按坡度上色
      for (let i = 0; i < N; i++) {
        const a = Math.atan2(Math.abs(hs[i+1]-hs[i]), 0.5) * 180/Math.PI;
        g.strokeStyle = a <= 46 ? '#3a7d44' : a <= 58 ? '#c9a227' : '#8a3324';
        g.lineWidth = 2; g.beginPath(); g.moveTo(X(len*i/N), Y(hs[i])); g.lineTo(X(len*(i+1)/N), Y(hs[i+1])); g.stroke();
      }
      g.fillStyle = '#222'; g.fillText('(' + x0 + ',' + z0 + ') → (' + x1 + ',' + z1 + ')  1格=10m', 70, 14);
      return c.toDataURL('image/png');
    `)
    const path = resolve(SHOT_DIR, `${out}.png`)
    writeFileSync(path, Buffer.from(url.split(',')[1], 'base64'))
    console.log(`saved ${path}`)
    return
  }

  const region = args.region ? String(args.region).split(',').map(Number) : [-500, -500, 500, 500]
  const scale = Number(args.scale || 1)
  await t.eval(ANALYSE_JS)
  const table = await t.eval(`
    const A = window.__wa, L = game.world.layout; const out = [];
    const row = (name, p, rad) => out.push(name.padEnd(8, '　') + ' (' + p.x.toFixed(0) + ', ' + p.y.toFixed(1) + ', ' + p.z.toFixed(0) + ')  need=' + A.needAt(p.x, p.z, rad || 2));
    row('卷首', L.spawn.pos);
    for (const p of L.pigments) row(p.place, p.pos);
    for (const m of L.landmarks) if (m.kind !== 'pillar') row(m.name, m.pos, 3);
    return out.join('\\n');
  `)
  console.log(table)
  const url = await t.eval(`
    const W = game.world, L = W.layout;
    const [rx0, rz0, rx1, rz1] = ${JSON.stringify(region)};
    const S = ${scale};
    const cw = Math.round((rx1-rx0)*S), ch = Math.round((rz1-rz0)*S);
    const A = window.__wa, need = A.getNeed(), half = A.half, n = A.n, G = A.G;
    const sp = L.spawn.pos;
    const c = document.createElement('canvas'); c.width = cw; c.height = ch;
    const g = c.getContext('2d');
    const img = g.createImageData(cw, ch); const D = img.data;
    const hAt = (x,z) => W.heightAt(x,z);
    for (let py = 0; py < ch; py++) for (let px = 0; px < cw; px++) {
      const x = rx0 + (px+0.5)/S, z = rz0 + (py+0.5)/S;
      const h = hAt(x,z);
      const e = 0.7;
      const gx = (hAt(x+e,z)-hAt(x-e,z))/(2*e), gz = (hAt(x,z+e)-hAt(x,z-e))/(2*e);
      const slope = Math.atan(Math.hypot(gx,gz))*180/Math.PI;
      const wl = W.waterLevelAt(x,z);
      let r,gg,b;
      // 光从西北来的晕渲
      const nl = Math.hypot(gx,gz,1); const shade = Math.max(0.35, Math.min(1.25, 0.75 + (gx*0.6 + gz*0.6)/nl*0.6));
      if (wl > h) {
        const d = wl - h; const k = d <= 1.1 ? 0 : Math.min(1, d/7);
        r = 150 - 70*k; gg = 195 - 60*k; b = 225 - 30*k;
      } else {
        const wi = Math.round((z+half)/G)*n + Math.round((x+half)/G);
        const nd = (x>=-half&&x<=half&&z>=-half&&z<=half) ? need[wi] : Infinity;
        if (slope <= 46) {
          // 能站的地方按“至少要多少气才到得了”上色
          if (nd === 0) { r = 140; gg = 190; b = 120; }
          else if (nd <= 60) { r = 200; gg = 220; b = 120; }
          else if (nd <= 100) { r = 245; gg = 225; b = 110; }
          else if (nd <= 160) { r = 245; gg = 170; b = 100; }
          else if (nd <= 200) { r = 235; gg = 130; b = 170; }
          else { r = 120; gg = 120; b = 125; }
          if (slope > 30) { r -= 14; gg -= 14; b -= 14; }
        }
        else if (slope <= 58) { r = 190; gg = 150; b = 70; }
        else { r = 160; gg = 78; b = 58; if (slope > 76) { r = 105; gg = 46; b = 62; } }
        if (slope > 46 && nd > 200) { r = r*0.5+40; gg = gg*0.5+40; b = b*0.5+40; }
        r *= shade; gg *= shade; b *= shade;
        // 等高线
        const c10 = Math.abs(h/10 - Math.round(h/10))*10, c50 = Math.abs(h/50 - Math.round(h/50))*50;
        const gw = Math.max(0.02, Math.hypot(gx,gz));
        if (c50/gw < 0.9/S) { r*=0.45; gg*=0.45; b*=0.45; } else if (c10/gw < 0.5/S) { r*=0.72; gg*=0.72; b*=0.72; }
      }
      const o = (py*cw+px)*4; D[o]=r; D[o+1]=gg; D[o+2]=b; D[o+3]=255;
    }
    g.putImageData(img, 0, 0);
    const PX = (x) => (x-rx0)*S, PY = (z) => (z-rz0)*S;
    // 可游玩范围
    g.strokeStyle = 'rgba(0,0,0,0.6)'; g.setLineDash([6,5]); g.beginPath(); g.arc(PX(0), PY(0), L.playRadius*S, 0, 7); g.stroke(); g.setLineDash([]);
    // 网格刻度
    g.font = '10px monospace'; g.fillStyle = 'rgba(0,0,0,0.55)'; g.strokeStyle = 'rgba(0,0,0,0.10)';
    const step = S >= 3 ? 20 : 100;
    for (let x = Math.ceil(rx0/step)*step; x <= rx1; x += step) { g.beginPath(); g.moveTo(PX(x),0); g.lineTo(PX(x),ch); g.stroke(); g.fillText(String(x), PX(x)+2, 10); }
    for (let z = Math.ceil(rz0/step)*step; z <= rz1; z += step) { g.beginPath(); g.moveTo(0,PY(z)); g.lineTo(cw,PY(z)); g.stroke(); g.fillText(String(z), 2, PY(z)-2); }
    const label = (x, z, text, col) => {
      g.fillStyle = col; g.beginPath(); g.arc(PX(x), PY(z), 4, 0, 7); g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.stroke();
      g.font = 'bold 12px sans-serif'; g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.85)'; g.strokeText(text, PX(x)+7, PY(z)+4); g.fillStyle = '#111'; g.fillText(text, PX(x)+7, PY(z)+4);
    };
    for (const f of L.forests) { g.strokeStyle = 'rgba(20,90,40,0.55)'; g.lineWidth = 1; g.beginPath(); g.arc(PX(f.center.x), PY(f.center.y), f.radius*S, 0, 7); g.stroke(); g.fillStyle = 'rgba(20,90,40,0.8)'; g.font = '10px sans-serif'; g.fillText(f.kind, PX(f.center.x)-10, PY(f.center.y)); }
    for (const u of L.updrafts) { g.strokeStyle = 'rgba(200,60,200,0.9)'; g.lineWidth = 2; g.beginPath(); g.arc(PX(u.pos.x), PY(u.pos.z), u.radius*S, 0, 7); g.stroke(); }
    for (const w of L.waters) { if (w.radius > 300) continue; g.strokeStyle = 'rgba(30,80,200,0.9)'; g.lineWidth = 1; g.beginPath(); g.arc(PX(w.center.x), PY(w.center.y), w.radius*S, 0, 7); g.stroke(); }
    const cols = { green:'#2e8b57', ochre:'#b06a2c', blue:'#2456a6', red:'#c0281c', gold:'#d4a017' };
    for (const m of L.landmarks) {
      if (m.end) { g.strokeStyle = m.kind === 'waterfall' ? '#1e6fd0' : '#5b3a1e'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(PX(m.pos.x), PY(m.pos.z)); g.lineTo(PX(m.end.x), PY(m.end.z)); g.stroke(); }
      label(m.pos.x, m.pos.z, m.name + (m.kind === 'pillar' ? ' ' + m.scale : '') + ' ' + m.pos.y.toFixed(0), m.kind === 'pillar' ? '#555' : '#222');
    }
    for (const p of L.pigments) label(p.pos.x, p.pos.z, p.place + ' ' + p.pos.y.toFixed(0), cols[p.id]);
    label(sp.x, sp.z, '卷首 ' + sp.y.toFixed(0), '#000');
    return c.toDataURL('image/png');
  `)
  const path = resolve(SHOT_DIR, `${out}.png`)
  writeFileSync(path, Buffer.from(url.split(',')[1], 'base64'))
  console.log(`saved ${path}`)
}
