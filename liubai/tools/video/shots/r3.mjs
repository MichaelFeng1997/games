// 第三版的游玩视频（约两分半）：一卷没画完的山水，一个人走进去，路、舟、石、颜色一样样跟上来。
//
//   LB_URL=http://127.0.0.1:5173 node tools/record.mjs tools/video/shots/r3.mjs --out liubai-r3 [--fast --fps 30]
//
// 次序按第一次玩的样子：卷首题名 → 提笔 → 栈道（瀑布后面爬上去、路跟着上墨）→ 栈道画完 → 苔岸研石绿 →
// 九曲桥上看鱼 → 湖心亭坐看到入夜 → 孤舟 → 石林踏顶、鸣石 → 峰顶研泥金、卷首·终、落款。
// 爬、跳这两段用一个“每一步”的小机器人（every），和 tools/scenarios/strokes-lib.mjs、move-pillarline.mjs 的做法一样。

/** 栈道第一段（瀑布后面）：贴着炭稿往前爬，朝“还没上墨的第一块往前三块”那一点；在地上就走到崖脚推上去 */
const CLIMB_LEG0 = /* js */ `
const S = game.player.state, m = S.move, p = S.position
const Z = rec.zd || (rec.zd = { k: 0, pushT: 0 })
if (Z.k++ % 6 === 0 || !Z.P) Z.P = lb.strokes.planks('zhandao')
const P = Z.P
const ids = []
for (let i = 0; i < P.length; i++) if (P[i][7] === 0) ids.push(i)
let fk = ids.findIndex((i) => !P[i][8]); if (fk < 0) fk = ids.length - 1
const toInput = (dx, dz, mag) => {
  const cy = game.player.rig.yaw, c = Math.cos(cy), sn = Math.sin(cy), l = Math.hypot(dx, dz) || 1
  dx /= l; dz /= l; lb.move((c * dx - sn * dz) * mag, (-sn * dx - c * dz) * mag)
}
S.stamina = Math.max(S.stamina, 60)
if (m === 'climb') {
  Z.pushT = 0
  const q = P[ids[Math.min(ids.length - 1, fk + 3)]]
  const tg = { x: q[5] + q[3] * 0.36, y: q[1] + 0.55, z: q[6] + q[4] * 0.36 }
  const n = S.climbNormal, h = Math.hypot(n.x, n.z) || 1, rx = n.z / h, rz = -n.x / h
  const cy = game.player.rig.yaw, cr = rx * Math.cos(cy) - rz * Math.sin(cy)
  const C = game.player.controller
  const flip = cr > 0.3 ? 1 : cr < -0.3 ? -1 : (C && C.flip) || 1
  const lat = (tg.x - p.x) * rx + (tg.z - p.z) * rz, dy = tg.y - p.y, l = Math.hypot(lat, dy) || 1
  lb.move((lat / l) * flip, dy / l)
} else if (m === 'ground' || m === 'still') {
  const q = P[ids[0]]
  const sp = { x: q[5] + q[3] * 0.55, z: q[6] + q[4] * 0.55 }
  const dx = sp.x - p.x, dz = sp.z - p.z, dh = Math.hypot(dx, dz)
  if (dh > 0.5 && Z.pushT === 0) toInput(dx, dz, dh > 1.5 ? 0.8 : 0.5)
  else { toInput(-q[3], -q[4], 1); Z.pushT += 1 / 60; if (Z.pushT > 0.9) { press('jump', 0.1); Z.pushT = 0.01 } }
} else if (m === 'air') {
  const q = P[ids[0]]; toInput(-q[3], -q[4], 1)
}
`

/** 石林踏顶：从一个顶跑到崖口起跳、过了顶点开伞、对着下一个顶飞，正上方还高就收伞落下；落稳站一会儿再跳下一个 */
const hop = (route, stand = 1.0) => /* js */ `
const S = game.player.state, m = S.move, p = S.position
const H = rec.hop || (rec.hop = { tops: game.scene.getObjectByName('pillars').userData.tops, route: ${JSON.stringify(route)}, i: 0, phase: 'stand', t0: t, opened: false, closed: false })
const top = (n) => H.tops.find((x) => x.name === n)
S.stamina = Math.max(S.stamina, 70)
game.env.targetWind = 0; game.env.windStrength = 0
if (H.i >= H.route.length - 1) { lb.move(0, 0); return }
const A = top(H.route[H.i]), B = top(H.route[H.i + 1])
const toward = (x, z, mag) => {
  const cy = game.player.rig.yaw, c = Math.cos(cy), sn = Math.sin(cy)
  let dx = x - p.x, dz = z - p.z; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l
  lb.move((c * dx - sn * dz) * mag, (-sn * dx - c * dz) * mag)
}
const d = Math.hypot(B.top[0] - p.x, B.top[2] - p.z), alt = p.y - B.top[1]
if (H.phase === 'stand') {
  lb.move(0, 0)
  if (t - H.t0 > ${stand} && (m === 'ground' || m === 'still')) H.phase = 'run'
} else if (H.phase === 'run') {
  toward(B.top[0], B.top[2], 1)
  const out = Math.hypot(p.x - A.top[0], p.z - A.top[2])
  if (m === 'ground' && out > A.crownR - 1.1) { press('jump', 0.35); H.phase = 'air'; H.jt = t }
  if (m === 'air' || m === 'glide') H.phase = 'air'
} else {
  if (m === 'air' || m === 'glide') {
    H.flew = true
    if (!H.opened && m === 'air' && S.airTime > 0.2 && S.velocity.y < 0.5 && t - (H.jt ?? -9) > 0.42) { press('jump', 0.15); H.opened = true }
    if (m === 'glide' && d < 1.6 && alt > 3.5 && !H.closed) { press('drop', 0.1); H.closed = true }
    const mag = d > 9 ? 1 : Math.max(0, Math.min(1, (d - 0.5) / 7))
    if (mag < 0.12) lb.move(0, 0); else toward(B.top[0], B.top[2], mag)
  } else if ((m === 'ground' || m === 'still') && H.flew) {
    // 起跳键按下后要过一两步才离地：没真的飞过就不算落到了下一个顶上
    lb.move(0, 0)
    H.i++; H.phase = 'stand'; H.t0 = t; H.opened = false; H.closed = false; H.flew = false
  } else {
    toward(B.top[0], B.top[2], 1)
  }
}
`

const SHOTS = {
  fps: 60,
  size: [1920, 1080],
  fadeIn: 1.0,
  fadeOut: 1.8,
  transition: { kind: 'ink', dur: 0.9 },
  loudness: -18,
  segments: [
    // 一、卷首：题名「留白」，按一下展卷
    {
      name: 'title',
      query: { flow: 'title', t: 0.27 },
      duration: 9,
      transition: { kind: 'silk', dur: 1.2 },
      timeline: [{ at: 4.2, press: 'jump', for: 0.1 }],
    },
    // 二、提笔：卷首茅屋旁的笔架，跪下、拿起笔、别进腰带，满卷的炭稿亮一下——「笔还是湿的。」
    {
      name: 'brush',
      query: { t: 0.31, pos: '-1.2,209.5', cam: '2.6,-0.14,7.2', weather: 'clear' },
      preroll: 4,
      duration: 13,
      camera: { mode: 'follow', lag: 1.2, side: 0.3, pitch: -0.14, dist: 7.2 },
      timeline: [
        { at: -3.9, eval: 'lb.strokes.giveBrush(false)' },
        { at: 0.3, go: [[2.2, 204.9]], run: 'walk', speed: 0.6 },
        { at: 2.6, press: 'interact' },
        { at: 9.2, cam: 'follow' },
        { at: 10.2, go: [[-6, 196], [-14, 186]], run: 'walk' },
      ],
    },
    // 三、栈道：一线瀑后面，沿着炭稿往上爬，手到之处木板一块块上墨（湿墨 → 淡彩 → 干木）
    {
      name: 'zhandao',
      query: { t: 0.38, pos: '26.6,-175.6', cam: '3.3,-0.1,6.5', weather: 'clear' },
      preroll: 3,
      duration: 14,
      camera: { mode: 'auto' },
      timeline: [
        { at: -2.9, eval: 'lb.strokes.giveBrush(true)' },
        { at: 0, every: CLIMB_LEG0 },
        { at: 0, free: { pos: [31.5, 8.5, -163], target: [35, 12, -184], fov: 46 }, to: { pos: [33, 11.5, -165], target: [37, 15.5, -184], fov: 44 }, over: 14 },
      ],
    },
    // 四、栈道画完：最后一段收笔，镜头退远——「人先到了，路才跟上来。」
    {
      name: 'zhandao-done',
      query: { t: 0.42, pos: '51.5,-186.6', weather: 'clear' },
      preroll: 3.5,
      duration: 8.5,
      camera: { mode: 'auto' },
      timeline: [
        { at: -3.3, eval: "lb.strokes.giveBrush(true); const n = lb.strokes.planks('zhandao').length; lb.strokes.ink('zhandao', 0, n - 14, 'load', true)" },
        { at: -1.6, eval: "const n = lb.strokes.planks('zhandao').length; lb.strokes.ink('zhandao', n - 14, n, 'shoubi')" },
      ],
    },
    // 五、苔岸研色：跪下研石绿，颜色从脚下晕开，漫过整个山谷
    {
      name: 'green',
      query: { t: 0.36, pos: '-116.4,-53.6', cam: '0.42,-0.14,8.2', weather: 'clear' },
      duration: 19,
      camera: { mode: 'follow', lag: 1.2, side: 0.3, pitch: -0.14, dist: 8.2 },
      timeline: [
        { at: 0.3, go: [[-120.1, -62.0]], run: 'walk', speed: 0.75 },
        { at: 3.0, press: 'interact' },
      ],
    },
    // 六、濠梁：九曲桥中段站定，墨色的鱼从桥下聚过来，抬眼看人——「子非鱼，安知鱼之乐？」
    {
      name: 'haoliang',
      query: { t: 0.44, pig: 'green', pos: '-2.9,35.95', weather: 'clear' },
      preroll: 5,
      duration: 14,
      camera: { mode: 'auto' },
      timeline: [
        // 桥面在水面上 0.75 米：pos= 会落到湖底，这里重新放到桥上；沿中间那一折走到正中站定，
        // 镜头转到桥的外侧（那一折的法线方向）往水里看——鱼聚在镜头看得见的那一边
        { at: -4.8, eval: 'lb.teleport(-2.9, 35.95, 0.85, 2.58); lb.setCam(2.45, -0.24, 6.5)' },
        { at: 0.1, go: [[-4.5, 38.5]], run: 'walk', speed: 0.6 },
        { at: 3.2, cam: { yaw: 1.0, pitch: -0.42, dist: 6.2 }, over: 3.0 },
      ],
    },
    // 七、湖心亭坐看：坐下，眼前的景裱成一柄团扇，题诗、钤印，时辰流过去，入夜——「月出惊山鸟」
    {
      name: 'seat',
      query: { t: 0.715, pig: 'green,ochre', pos: '-34.1,54.6', cam: '3.1,-0.12,5.4', weather: 'clear' },
      preroll: 3,
      duration: 17,
      // 人迎着镜头走进亭子坐下：镜头定住朝向（跟随模式会想绕到人身后，半路撞上亭柱、一下子被推近一米多），
      // 距离也放在亭子里放得下的地方
      camera: { mode: 'hold', yaw: 3.1, lag: 1.2, pitch: -0.12, dist: 5.4 },
      timeline: [
        { at: 0.2, go: [[-34.06, 51.4]], run: 'walk', speed: 0.5 },
        { at: 1.9, press: 'interact' },
      ],
    },
    // 八、孤舟：野渡无人舟自横。蹚水上船、撑篙离岸，再撑起油纸伞当帆
    {
      name: 'boat',
      query: { t: 0.3, pig: 'green,ochre,blue', weather: 'clear' },
      preroll: 3,
      duration: 20,
      camera: { mode: 'auto' },
      timeline: [
        { at: -2.9, eval: 'const b = game.boat; lb.teleport(b.pos.x + Math.cos(b.yaw) * 1.6, b.pos.z - Math.sin(b.yaw) * 1.6, undefined, b.yaw)' },
        { at: 0.6, press: 'interact' },
        { at: 4.4, stick: [0.9, 1], ease: 0.4 },
        { at: 8.0, stick: [0, 1], ease: 0.6 },
        { at: 12.5, press: 'jump', for: 0.15 },
        { at: 13, stick: [0, 0.6], ease: 0.6 },
      ],
    },
    // 九、石林踏顶：从擎天起跳，一顶一顶落下去，每落一顶，石头按高低响一声（五声音阶）
    {
      name: 'stones',
      query: { t: 0.4, pig: 'green,ochre,blue,red', pos: '-203.2,85.6,-161.0', weather: 'clear' },
      preroll: 2,
      duration: 21.5,
      camera: { mode: 'follow', lag: 1.0, side: 0.2, pitch: -0.2, dist: 9, glidePitch: -0.3 },
      timeline: [{ at: -1.9, every: hop(['擎天', '问云', '孤直', '藏锋'], 0.9) }],
    },
    // 十、峰顶研泥金：入夜，金线勾出整个山谷；卷首·终；落款，钤上「留白」
    {
      name: 'ending',
      query: { t: 0.36, pig: 'green,ochre,blue,red', weather: 'clear' },
      preroll: 6,
      duration: 23,
      camera: { mode: 'auto' },
      timeline: [
        {
          at: -5.9,
          eval: "const s = game.world.layout.pigments.find((p) => p.id === 'gold'); const sp = game.world.layout.spawn.pos; const dx = sp.x - s.pos.x, dz = sp.z - s.pos.z, l = Math.hypot(dx, dz) || 1; lb.teleport(s.pos.x + dx / l * 1.8, s.pos.z + dz / l * 1.8, undefined, Math.atan2(dx, dz))",
        },
        { at: -4.6, press: 'interact' },
        { at: 18.0, press: 'interact' },
      ],
    },
  ],
}

// 卷首两段之后，开头那几句操作提示（WASD 行走、空格跳……）已经看过了：每段开拍前当作学会了，
// 不然每段都重新从“行走、环顾”教起（交互的〔E〕提示照常出）
const LEARNED = "for (const h of ['move', 'jump', 'sprint', 'climb', 'letgo', 'leap', 'glide', 'closeUmb', 'swim', 'map']) game.ui.hints.learn(h)"
for (const seg of SHOTS.segments) {
  if (seg.name === 'title' || seg.name === 'brush') continue
  seg.timeline = [{ at: -(seg.preroll ?? 4) + 0.02, eval: LEARNED }, ...(seg.timeline ?? [])]
}

export default SHOTS
