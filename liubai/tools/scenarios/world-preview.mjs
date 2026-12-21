// 构图预览：给还没做出来的布景（石峰、瀑布、九曲桥、颜料矿点）放上示意的替身，再截图。
// 石峰、瀑布这些在布景里正式做；这里的替身只用来判断“摆在这里好不好看”，不进游戏。
//
//   node tools/play.mjs tools/scenarios/world-preview.mjs --out vista --q "t=0.4&pos=0,206&cam=0,0.04,7"
//   node tools/play.mjs tools/scenarios/world-preview.mjs --views          一次拍完一组标准机位
//   node tools/play.mjs tools/scenarios/world-preview.mjs --views spawn,peak,aerial --prefix a1   只拍其中几个
//
// 可加 --bare 不放替身。

/** 标准机位：名字 → URL 参数 */
export const VIEWS = {
  spawn: 't=0.4&pos=0,206&cam=0,0.04,7',
  'spawn-low': 't=0.4&pos=0,206&cam=0,-0.12,7',
  'spawn-color': 't=0.4&pig=all&pos=0,206&cam=0,0.04,7',
  'spawn-dawn': 't=0.27&pos=0,206&cam=0,0.04,7',
  'spawn-dusk': 't=0.73&pig=all&pos=0,206&cam=0,0.04,7',
  'spawn-night': 't=0.0&pig=all&pos=0,206&cam=0,0.04,7',
  top: 't=0.5&pig=all&free=0,1600,1,0,0,0,30',
  aerial: 't=0.4&pig=all&free=0,330,560,30,40,-120,50',
  // 主峰：从镜湖北岸仰看、从东边台地看、从西边石林上空看
  peak: 't=0.4&free=40,40,-40,50,110,-290,50',
  'peak-east': 't=0.4&free=330,80,-90,60,110,-290,50',
  'peak-west': 't=0.4&pig=all&free=-260,120,-120,40,120,-290,50',
  // 各处落脚点
  saddle: 't=0.4&pos=164,-285&cam=1.45,-0.05,7',
  summit: 't=0.45&pig=all&pos=55,-304&cam=3.14,-0.3,8',
  pool: 't=0.4&pos=36,-134&cam=0,0.35,7',
  pillars: 't=0.4&free=-90,25,-20,-200,40,-200,55',
  green: 't=0.4&pos=-126,-52&cam=0.9,-0.05,7',
  blue: 't=0.4&pos=-196,-214&cam=0.2,0.25,8',
  ochre: 't=0.4&pos=180,-60&cam=-1.0,0.0,7',
  gorge: 't=0.4&pig=all&free=176,14,108,300,2,116,55',
  'lake-low': 't=0.4&pig=all&free=-150,3,120,40,60,-200,50',
  island: 't=0.4&pig=all&pos=-34,50&cam=0.25,-0.02,8',
  'view-pavilion': 't=0.4&pig=all&pos=150,240&cam=0.35,-0.08,8',
  north: 't=0.4&pig=all&free=40,260,-640,40,80,-200,50',
}

/** 在页面里放替身。返回放了多少个。 */
export const PREVIEW_JS = `
  const W = game.world, L = W.layout;
  const { makePaintMaterial } = await import('/src/render/materials.ts');
  const terrain = game.scene.getObjectByName('terrain');
  const Mesh = terrain.constructor, Geo = terrain.geometry.constructor, Attr = terrain.geometry.attributes.position.constructor;
  const group = new (game.scene.children.find(o => o.isGroup)?.constructor ?? terrain.parent.constructor)();
  group.name = 'world-preview';
  const build = (pos, idx) => { const g = new Geo(); g.setAttribute('position', new Attr(new Float32Array(pos), 3)); g.setAttribute('uv', new Attr(new Float32Array(pos.length/3*2), 2)); g.setIndex(idx); g.computeVertexNormals(); return g; };
  // 旋转体：profile = [[半径, 高度], …]
  const lathe = (profile, seg, wob) => {
    const pos = [], idx = [];
    for (let j = 0; j < profile.length; j++) for (let i = 0; i < seg; i++) {
      const a = i/seg*Math.PI*2; const r = profile[j][0] * (1 + wob*Math.sin(a*3 + j*0.9) + wob*0.6*Math.sin(a*5 - j*1.7));
      pos.push(Math.cos(a)*r, profile[j][1], Math.sin(a)*r);
    }
    for (let j = 0; j < profile.length-1; j++) for (let i = 0; i < seg; i++) {
      const a = j*seg+i, b = j*seg+(i+1)%seg, c = a+seg, d = b+seg; idx.push(a,c,b, b,c,d);
    }
    return build(pos, idx);
  };
  const rockMat = makePaintMaterial({ name: 'pv-rock', id: 20, idVariation: 12, fragment: \`
void paint(inout vec3 col, inout float line, vec3 N) {
  float light = softLight(N);
  vec2 su = vec2(atan(N.z, N.x) * 6.0 + vWorldPos.x * 0.3, vWorldPos.y * 0.12);
  float cun = vnoise(su) * 0.6 + vnoise(su * vec2(2.7, 1.9) + 3.0) * 0.4;
  float v = mix(0.55, 0.92, light) - (cun - 0.45) * 0.35;
  col = inkWash(v);
  float top = smoothstep(0.3, 0.9, N.y);
  col = layPigment(col, C_OCHRE, 0.5 * (1.0 - top), PIG_OCHRE, vWorldPos);
  col = layPigment(col, C_AZURITE, top * 0.9, PIG_BLUE, vWorldPos);
  col = layPigment(col, C_MALACHITE, 0.5 * top, PIG_GREEN, vWorldPos);
}\` });
  const flatMat = (name, glsl, id) => makePaintMaterial({ name, id, fragment: 'void paint(inout vec3 col, inout float line, vec3 N) { ' + glsl + ' }' });
  let count = 0;
  for (const m of L.landmarks) {
    if (m.kind === 'pillar') {
      const h = m.scale, r = (m.data && m.data.radius) || h*0.13;
      const prof = [[r*1.35,-3],[r*1.12,h*0.06],[r,h*0.3],[r*0.94,h*0.6],[r*0.86,h*0.84],[r*0.66,h*0.95],[r*0.3,h*1.0],[0.01,h*1.005]];
      const mesh = new Mesh(lathe(prof, 14, 0.07), rockMat);
      mesh.position.set(m.pos.x, m.pos.y, m.pos.z); mesh.rotation.y = m.pos.x*0.37; group.add(mesh); count++;
    } else if (m.kind === 'waterfall' && m.end) {
      const a = m.pos, b = m.end, w = (m.scale || 3) * 0.5;
      const pos = [a.x-w,a.y+0.3,a.z+0.8, a.x+w,a.y+0.3,a.z+0.8, b.x-w*1.5,b.y,b.z, b.x+w*1.5,b.y,b.z];
      const mesh = new Mesh(build(pos, [0,2,1, 1,2,3, 0,1,2, 1,3,2]), flatMat('pv-fall', 'col = C_WHITE; line = 0.0;', 21));
      group.add(mesh); count++;
    } else if (m.kind === 'bridge' && m.end) {
      // 九曲桥：之字形的窄木板
      const a = m.pos, b = m.end; const n = 6; const pos = [], idx = [];
      const dx = b.x-a.x, dz = b.z-a.z, len = Math.hypot(dx,dz), px = -dz/len, pz = dx/len;
      const pts = []; for (let i = 0; i <= n; i++) { const t = i/n; const off = (i === 0 || i === n) ? 0 : (i%2 ? 3.2 : -3.2); pts.push([a.x+dx*t+px*off, a.z+dz*t+pz*off]); }
      for (let i = 0; i < n; i++) { const p = pts[i], q = pts[i+1]; const ex = q[0]-p[0], ez = q[1]-p[1], el = Math.hypot(ex,ez), nx = -ez/el*0.9, nz = ex/el*0.9; const y = Math.max(a.y, 0.7); const o = pos.length/3;
        pos.push(p[0]-nx,y,p[1]-nz, p[0]+nx,y,p[1]+nz, q[0]-nx,y,q[1]-nz, q[0]+nx,y,q[1]+nz); idx.push(o,o+1,o+2, o+1,o+3,o+2, o,o+2,o+1, o+1,o+2,o+3); }
      group.add(new Mesh(build(pos, idx), flatMat('pv-bridge', 'col = inkWash(0.5); col = layPigment(col, C_OCHRE_DEEP, 0.8, PIG_OCHRE, vWorldPos);', 22))); count++;
    }
  }
  // 卷首的孤松：茅屋 data 里的 pineX/pineZ
  const home = L.landmarks.find(m => m.id === 'home');
  if (home && home.data && home.data.pineX !== undefined) {
    const px = home.data.pineX, pz = home.data.pineZ, py = W.heightAt(px, pz);
    const trunk = new Mesh(lathe([[0.32,-1],[0.26,4],[0.16,7.5],[0.01,8]], 8, 0.05), flatMat('pv-trunk', 'col = inkWash(0.35);', 24));
    trunk.position.set(px, py, pz); group.add(trunk);
    for (const [y, r] of [[4.2, 2.6], [5.6, 2.1], [6.8, 1.5]]) {
      const c = new Mesh(lathe([[r, 0], [r*0.8, 0.5], [0.01, 0.9]], 10, 0.12), flatMat('pv-crown', 'col = inkWash(0.3); col = layPigment(col, C_MALACHITE, 0.8, PIG_GREEN, vWorldPos);', 25));
      c.position.set(px + (y-5)*0.3, py + y, pz); group.add(c);
    }
    count++;
  }
  // 颜料矿点：放大成远处看得见的一点颜色
  const cols = { green: 'C_MALACHITE', ochre: 'C_OCHRE', blue: 'C_AZURITE', red: 'C_CINNABAR', gold: 'C_GOLD_BRIGHT' };
  for (const p of L.pigments) {
    const prof = []; const R = 1.5; for (let j = 0; j <= 8; j++) { const t = j/8*Math.PI; prof.push([Math.sin(t)*R + 0.01, 1.2 - Math.cos(t)*R]); }
    const mesh = new Mesh(lathe(prof, 10, 0), flatMat('pv-' + p.id, 'col = ' + cols[p.id] + ';', 23));
    mesh.position.set(p.pos.x, p.pos.y, p.pos.z); group.add(mesh); count++;
  }
  game.scene.add(group);
  return count;
`

export default async function (t, args) {
  const only = typeof args.views === 'string' ? args.views.split(',') : null
  const prefix = String(args.prefix || 'pv')
  const shots = args.views
    ? Object.entries(VIEWS).filter(([name]) => !only || only.includes(name))
    : [[String(args.out || 'preview'), String(args.q || VIEWS.spawn)]]
  for (const [name, q] of shots) {
    await t.open(q)
    if (!args.bare) await t.eval(PREVIEW_JS)
    if (args.eval) await t.eval(String(args.eval))
    await t.advance(Number(args.advance ?? 0.5))
    const path = await t.shot(args.views ? `${prefix}-${name}` : name)
    console.log(`saved ${path}`)
  }
}
