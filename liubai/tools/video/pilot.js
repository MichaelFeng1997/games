// 录像的页面一侧：由 tools/record.mjs 注入到游戏页面（harness 模式）里。
//
// 做四件事：
//   1. 逐帧推进模拟——每个视频帧推进整数个 1/60 秒的物理步，再渲染一帧，所以画面的运动绝对均匀；
//   2. 当“玩家”——按镜头单（shot list）的时间线给虚拟输入：摇杆、按键、沿路线走、镜头跟随与推拉；
//   3. 记下声音要用的一切：每一步的 Scene 快照（和游戏里声音系统读的是同一份）、每一个游戏事件、
//      界面直接点名的声音；
//   4. 录完之后，用游戏自己的声音引擎（engine.ts，sync 模式）在 OfflineAudioContext 里把整段重放出来——
//      和 src/audio/lab.ts 的离线混音是同一条路，只是场景不是编的，是刚才真玩出来的。
//
// 墙上时钟：界面里有少数东西按真实时间走（长卷展开、CSS 动画）。setup() 之后 performance.now()
// 只随模拟前进，CSS 动画逐帧对准这只钟，所以再慢的截图也不会让它们“快进”。
//
// 时间线的写法见 tools/record.mjs 开头。

;(() => {
  const lb = window.__lb
  const game = lb.game
  const H = 1 / 60
  const TAU = Math.PI * 2
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
  const ang = (from, to) => {
    let d = (to - from) % TAU
    if (d > Math.PI) d -= TAU
    if (d < -Math.PI) d += TAU
    return d
  }
  const smoother = (k) => {
    k = clamp(k, 0, 1)
    return k * k * k * (k * (k * 6 - 15) + 10)
  }

  // ───────────────────────────── 墙上时钟 ─────────────────────────────
  const realNow = performance.now.bind(performance)
  let vnow = 0
  let clockOn = false
  const seenAnims = new WeakMap()
  function installClock() {
    if (clockOn) return
    clockOn = true
    vnow = realNow()
    const dateBase = Date.now() - vnow
    performance.now = () => vnow
    Date.now = () => Math.round(dateBase + vnow)
  }
  /** CSS 动画、过渡：第一次见到时记下起点并暂停，之后每帧把它拨到“模拟时间”上 */
  function syncAnimations() {
    for (const a of document.getAnimations()) {
      let t0 = seenAnims.get(a)
      if (t0 === undefined) {
        t0 = vnow
        seenAnims.set(a, t0)
        try {
          a.pause()
        } catch {}
      }
      try {
        a.currentTime = vnow - t0
      } catch {}
    }
  }

  // ───────────────────────────── 记录声音要用的东西 ─────────────────────────────
  const EVENT_NAMES = [
    'player:jump',
    'player:land',
    'player:step',
    'player:state',
    'player:exhausted',
    'player:respawn',
    'climb:grab',
    'climb:leap',
    'glide:open',
    'glide:close',
    'water:enter',
    'water:exit',
    'pigment:near',
    'pigment:found',
    'pigment:bloomed',
    'landmark:discover',
    'env:phase',
    'ui:map',
    'game:start',
    'game:ending',
    'edge:near',
    // 战斗（与 src/audio/index.ts 的 EVENTS 同步；离线重放时才有打击声）
    'brush:take',
    'brush:wet',
    'combat:engage',
    'combat:disengage',
    'combat:swing',
    'combat:hit',
    'combat:guard',
    'combat:parry',
    'combat:dodge',
    'combat:plunge',
    'combat:telegraph',
    'pace:baimiao',
    'enemy:spawn',
    'enemy:break',
    'enemy:resolve',
    'player:hurt',
    'player:fall',
    'player:revive',
    'boss:start',
    'boss:phase',
    'boss:end',
    'rest:use',
    'draft:fix',
    'telegraph:scratch',
    'enemy:alert',
    'enemy:ink',
  ]
  /** 事件的负载里有 Vector3（会被游戏继续改写）：拷成普通对象 */
  const plain = (v) => {
    if (v === null || typeof v !== 'object') return v
    if (v.isVector3) return { x: v.x, y: v.y, z: v.z }
    const o = {}
    for (const k of Object.keys(v)) o[k] = plain(v[k])
    return o
  }

  let SceneReader = null
  let createScene = null
  let reader = null
  let scene = null
  /** 每一步一条：{ scene, paused, ev: [{k:'e'|'play'|'cue', ...}] } */
  let steps = []
  let pending = []
  let edgeAmount = 0
  let stepIndex = 0
  /** 视频帧号（捕获开始后才计） */
  let frameNo = 0
  let lastQ = null

  // ───────────────────────────── 驾驶员 ─────────────────────────────
  let spec = null
  let actions = []
  /** 相对“开拍”的模拟时间（预滚时为负） */
  let t = 0
  let stepsPerFrame = 1

  const pilot = {
    // 摇杆（相对镜头）：当前值与目标；tau = 拇指推杆的时间常数
    sx: 0,
    sy: 0,
    tx: 0,
    ty: 0,
    tau: 0.12,
    // 路线
    path: null,
    pathIdx: 0,
    pathMag: 1,
    pathStop: true,
    pathArrive: 1.2,
    pathLook: 3,
    pathDir: null,
    keepDir: null,
    sprint: false,
    // 按键：按住的与定时松开的
    holds: new Set(),
    taps: [],
    // 镜头
    cam: {
      mode: 'follow',
      lag: 0.9,
      side: 0,
      pitch: -0.13,
      glidePitch: -0.24,
      dist: 8.6,
      maxRate: 1.5,
      yawVel: 0,
      pitchVel: 0,
      target: null,
      tween: null,
      fixedYaw: 0,
      fixedPitch: -0.13,
    },
    free: null,
    airT: 0,
  }

  const rig = () => game.player.rig
  const st = () => game.player.state

  /** Catmull-Rom 把路点连成顺滑的曲线，再按 0.4 米重采样 */
  function smoothPath(pts) {
    const P = pts.map((p) => ({ x: p[0], z: p[1] }))
    if (P.length < 2) return P
    const out = []
    for (let i = 0; i < P.length - 1; i++) {
      const p0 = P[Math.max(0, i - 1)]
      const p1 = P[i]
      const p2 = P[i + 1]
      const p3 = P[Math.min(P.length - 1, i + 2)]
      const len = Math.hypot(p2.x - p1.x, p2.z - p1.z)
      const n = Math.max(2, Math.ceil(len / 0.4))
      for (let k = 0; k < n; k++) {
        const u = k / n
        const u2 = u * u
        const u3 = u2 * u
        const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u2 + (-a + 3 * b - 3 * c + d) * u3)
        out.push({ x: f(p0.x, p1.x, p2.x, p3.x), z: f(p0.z, p1.z, p2.z, p3.z) })
      }
    }
    out.push(P[P.length - 1])
    return out
  }

  /** 世界里的水平方向 → 相对镜头的摇杆（y 前 x 右） */
  function stickFor(dx, dz, camYaw) {
    const s = Math.sin(camYaw)
    const c = Math.cos(camYaw)
    // 前 = (-sin, -cos)，右 = (cos, -sin)
    return { x: dx * c - dz * s, y: -dx * s - dz * c }
  }

  // ───────────────────────────── 时间线 ─────────────────────────────
  // 每条动作至多触发一次。触发条件：at（秒）/ near（[x,z] 与半径 r）/ on（'air'|'glide'|'ground'|'swim'|'climb'，
  // 配 after 秒：处在这个状态已经这么久）。没写条件的动作在开拍（t=0）时触发。

  function due(a) {
    if (a.done) return false
    if (a.at !== undefined && t + 1e-9 < a.at) return false
    if (a.near) {
      const p = st().position
      if (Math.hypot(p.x - a.near[0], p.z - a.near[1]) > (a.r ?? 1.5)) return false
    }
    if (a.on) {
      const s = st()
      const want = a.on
      const ok = want === 'air' ? s.move === 'air' : s.move === want
      if (!ok) return false
      if ((a.after ?? 0) > s.stateTime) return false
    }
    if (a.at === undefined && !a.near && !a.on && t < 0) return false
    return true
  }

  function fire(a) {
    a.done = true
    a.firedAt = +t.toFixed(4)
    const cam = pilot.cam
    if (a.stick) {
      pilot.path = null
      pilot.keepDir = null
      pilot.tx = a.stick[0]
      pilot.ty = a.stick[1]
      if (a.ease !== undefined) pilot.tau = Math.max(0.01, a.ease / 3)
    }
    if (a.stop !== undefined && a.stop !== false) {
      pilot.path = null
      pilot.keepDir = null
      pilot.tx = 0
      pilot.ty = 0
      pilot.tau = Math.max(0.01, (typeof a.stop === 'number' ? a.stop : 0.4) / 3)
      if (pilot.sprint) {
        pilot.sprint = false
        pilot.holds.delete('sprint')
      }
    }
    if (a.go) {
      const pts = Array.isArray(a.go[0]) ? a.go : [a.go]
      const p = st().position
      pilot.path = smoothPath([[p.x, p.z], ...pts])
      pilot.pathIdx = 0
      pilot.pathMag = a.speed ?? 1
      pilot.pathStop = a.stopAtEnd ?? true
      pilot.pathArrive = a.arrive ?? 1.2
      pilot.pathLook = a.lookahead ?? (a.run === 'sprint' ? 4.5 : 3)
      pilot.keepDir = null
      pilot.tau = a.ease !== undefined ? Math.max(0.01, a.ease / 3) : 0.15
      pilot.sprint = a.run === 'sprint'
      if (pilot.sprint) pilot.holds.add('sprint')
      else pilot.holds.delete('sprint')
    }
    if (a.press) {
      const dur = a.for ?? (a.press === 'jump' ? 0.45 : 0.12)
      // 这个键还按着（上一次点的还没松）：先松一步再按，否则游戏看不到“按下”
      const busy = pilot.holds.has(a.press) || pilot.taps.some((x) => x.b === a.press && t < x.until)
      if (busy) {
        for (const x of pilot.taps) if (x.b === a.press) x.until = Math.min(x.until, t)
        pilot.holds.delete(a.press)
      }
      const from = busy ? t + H : t
      pilot.taps.push({ b: a.press, from, until: from + dur })
    }
    if (a.down) pilot.holds.add(a.down)
    if (a.up) pilot.holds.delete(a.up)
    if (a.cam !== undefined) setCam(a.cam, a)
    if (a.free !== undefined) setFree(a)
    if (a.hud !== undefined) lb.hud(!!a.hud)
    if (a.time !== undefined) lb.setTime(a.time)
    if (a.timeScale !== undefined) lb.setTimeScale(a.timeScale)
    if (a.weather) game.env.setWeather(a.weather, !!a.now)
    if (a.grant) lb.grant(a.grant, !!a.immediate)
    if (a.cue) pending.push({ k: 'cue', cue: a.cue, mode: a.mode })
    if (a.eval) new Function('lb', 'game', 'rec', a.eval)(lb, game, window.__rec)
    // every：每一步（在摇杆、按键之后、game.step 之前）跑一段 JS——给“像人一样爬、跳”的小机器人用。
    // 函数体里有 lb、game、rec、t（开拍后的秒数）、press(键, 秒)；every: null 停掉
    if (a.every !== undefined) {
      pilot.every = a.every ? new Function('lb', 'game', 'rec', 't', 'press', a.every) : null
    }
  }

  /** 镜头：'follow' | 'auto' | { yaw | dyaw, pitch, dist, over } | { follow 的参数 } */
  function setCam(c, a) {
    const cam = pilot.cam
    if (c === 'auto') {
      cam.mode = 'auto'
      return
    }
    if (c === 'follow' || (c && c.mode === 'follow')) {
      cam.mode = 'follow'
      if (c && typeof c === 'object') {
        for (const k of ['lag', 'side', 'pitch', 'glidePitch', 'dist', 'maxRate']) if (c[k] !== undefined) cam[k] = c[k]
      }
      cam.target = null
      return
    }
    // 推一个固定的角度：五次缓动，over 秒到位，然后停住
    const r = rig()
    const over = Math.max(H, a.over ?? 1.5)
    const yaw1 = c.yaw !== undefined ? r.yaw + ang(r.yaw, c.yaw) : r.yaw + (c.dyaw ?? 0)
    const pitch1 = c.pitch ?? r.pitch
    cam.tween = { t0: t, over, yaw0: r.yaw, yaw1, pitch0: r.pitch, pitch1, dist0: r.distance, dist1: c.dist ?? r.distance }
    cam.mode = 'tween'
  }

  /** 自由机位：{ free: {pos, target, fov}, to?: {pos, target, fov}, over?, blend? }；free: null 交还跟随相机 */
  function setFree(a) {
    const r = rig()
    if (!a.free) {
      pilot.free = null
      r.override(null, a.blend ?? 1.2)
      return
    }
    const V = (p) => new game.camera.position.constructor(p[0], p[1], p[2])
    const view = { pos: V(a.free.pos), target: V(a.free.target), fov: a.free.fov }
    pilot.free = a.to
      ? { view, t0: t, over: a.over ?? 4, from: { pos: V(a.free.pos), target: V(a.free.target), fov: a.free.fov }, to: { pos: V(a.to.pos), target: V(a.to.target), fov: a.to.fov ?? a.free.fov } }
      : { view }
    r.override(view, a.blend ?? 0)
  }

  /** 这一步的输入：摇杆、按键、镜头 */
  function drive() {
    const s = st()
    const r = rig()
    const p = s.position

    // —— 路线：纯追踪（看前方 lookahead 米处的点），终点前减速 ——
    if (pilot.path) {
      const P = pilot.path
      let best = pilot.pathIdx
      let bd = Infinity
      for (let i = pilot.pathIdx; i < Math.min(P.length, pilot.pathIdx + 60); i++) {
        const d = Math.hypot(P[i].x - p.x, P[i].z - p.z)
        if (d < bd) {
          bd = d
          best = i
        }
      }
      pilot.pathIdx = best
      let j = best
      let acc = 0
      while (j < P.length - 1 && acc < pilot.pathLook) {
        acc += Math.hypot(P[j + 1].x - P[j].x, P[j + 1].z - P[j].z)
        j++
      }
      const end = P[P.length - 1]
      const toEnd = Math.hypot(end.x - p.x, end.z - p.z)
      const aim = P[j]
      let dx = aim.x - p.x
      let dz = aim.z - p.z
      const dl = Math.hypot(dx, dz) || 1
      dx /= dl
      dz /= dl
      pilot.pathDir = { x: dx, z: dz }
      let mag = pilot.pathMag
      if (pilot.pathStop) mag *= clamp(toEnd / 2.2, 0.25, 1)
      const done = best >= P.length - 2 && toEnd < pilot.pathArrive
      if (done) {
        pilot.path = null
        if (pilot.pathStop) {
          pilot.tx = 0
          pilot.ty = 0
          pilot.tau = 0.12
          if (pilot.sprint) {
            pilot.sprint = false
            pilot.holds.delete('sprint')
          }
        } else pilot.keepDir = { x: dx, z: dz, mag }
      } else {
        const k = stickFor(dx, dz, r.yaw)
        pilot.tx = k.x * mag
        pilot.ty = k.y * mag
      }
    } else if (pilot.keepDir) {
      const k = stickFor(pilot.keepDir.x, pilot.keepDir.z, r.yaw)
      pilot.tx = k.x * pilot.keepDir.mag
      pilot.ty = k.y * pilot.keepDir.mag
      pilot.pathDir = { x: pilot.keepDir.x, z: pilot.keepDir.z }
    }
    // 拇指：一阶平滑（有路线时摇杆方向跟着镜头转，本来就是连续的）
    const kk = 1 - Math.exp(-H / pilot.tau)
    pilot.sx += (pilot.tx - pilot.sx) * kk
    pilot.sy += (pilot.ty - pilot.sy) * kk
    if (Math.abs(pilot.sx) < 1e-4 && pilot.tx === 0) pilot.sx = 0
    if (Math.abs(pilot.sy) < 1e-4 && pilot.ty === 0) pilot.sy = 0
    lb.move(pilot.sx, pilot.sy)

    // —— 按键 ——
    for (let i = pilot.taps.length - 1; i >= 0; i--) if (t >= pilot.taps[i].until - 1e-9) pilot.taps.splice(i, 1)
    for (const b of ['jump', 'sprint', 'drop', 'interact', 'map', 'pause', 'recenter']) {
      const tapped = pilot.taps.some((x) => x.b === b && t >= x.from - 1e-9)
      lb.hold(b, pilot.holds.has(b) || tapped)
    }

    // —— 镜头 ——
    const cam = pilot.cam
    const cinematic = !!r.ov || !s.control
    let lx = 0
    let ly = 0
    if (pilot.free && pilot.free.to) {
      const f = pilot.free
      const k = smoother((t - f.t0) / f.over)
      f.view.pos.lerpVectors(f.from.pos, f.to.pos, k)
      f.view.target.lerpVectors(f.from.target, f.to.target, k)
      if (f.from.fov !== undefined) f.view.fov = f.from.fov + ((f.to.fov ?? f.from.fov) - f.from.fov) * k
    }
    if (cinematic || cam.mode === 'auto') {
      cam.yawVel = 0
      cam.pitchVel = 0
    } else if (cam.mode === 'tween') {
      const tw = cam.tween
      const k = smoother((t + H - tw.t0) / tw.over)
      const yaw = tw.yaw0 + (tw.yaw1 - tw.yaw0) * k
      const pitch = tw.pitch0 + (tw.pitch1 - tw.pitch0) * k
      lx = ang(yaw, r.yaw)
      ly = pitch - r.pitch
      r.distance = tw.dist0 + (tw.dist1 - tw.dist0) * k
      if (k >= 1) {
        cam.mode = 'hold'
        cam.fixedYaw = tw.yaw1
        cam.fixedPitch = tw.pitch1
      }
    } else {
      // 跟随：像一只稳的手——目标是去路的方向（有路线时看路线前方，否则看速度方向），
      // 二阶临界阻尼的弹簧：起转、停转都没有突变；角速度设上限，再急的弯也只是缓缓转过去
      let targetYaw = cam.target
      let targetPitch = cam.pitch
      if (cam.mode === 'hold') {
        targetYaw = cam.fixedYaw
        targetPitch = cam.fixedPitch
      } else {
        const v = s.velocity
        const hs = Math.hypot(v.x, v.z)
        if (s.move === 'climb') targetYaw = Math.atan2(s.climbNormal.x, s.climbNormal.z) + cam.side
        else if (pilot.pathDir && (pilot.path || pilot.keepDir)) targetYaw = Math.atan2(-pilot.pathDir.x, -pilot.pathDir.z) + cam.side
        else if (hs > 1.2) targetYaw = Math.atan2(-v.x, -v.z) + cam.side
        if (targetYaw === null || targetYaw === undefined) targetYaw = r.yaw
        cam.target = targetYaw
        if (s.move === 'glide') targetPitch = cam.glidePitch
        r.distance += (cam.dist - r.distance) * (1 - Math.exp(-H / 0.8))
      }
      const w = 2 / Math.max(0.05, cam.lag)
      const e = ang(r.yaw, targetYaw)
      cam.yawVel += (w * w * e - 2 * w * cam.yawVel) * H
      cam.yawVel = clamp(cam.yawVel, -cam.maxRate, cam.maxRate)
      const ep = targetPitch - r.pitch
      cam.pitchVel += (w * w * ep - 2 * w * cam.pitchVel) * H
      lx = -cam.yawVel * H
      ly = cam.pitchVel * H
    }
    // 一直给一点点视角输入：游戏的“悄悄帮忙”只在玩家不碰镜头时才转，这里由驾驶员全权负责
    if (!cinematic && cam.mode !== 'auto') {
      if (lx === 0) lx = 1e-9
    }
    game.input.virtual.lookX = lx
    game.input.virtual.lookY = ly
  }

  function recordStep(dt) {
    if (!reader) return
    reader.read(scene, dt)
    const pp = st().position
    const R = game.world?.layout.playRadius ?? Infinity
    const r = Math.hypot(pp.x, pp.z)
    // 与 src/audio/index.ts 相同：smoothstep(R + 10, R + 90, r)
    const k = clamp((r - R - 10) / 80, 0, 1)
    scene.edge = Math.max(edgeAmount, k * k * (3 - 2 * k))
    steps.push({ scene: { ...scene }, paused: !!game.paused, ev: pending })
    pending = []
  }

  function oneStep() {
    for (const a of actions) if (due(a)) fire(a)
    drive()
    if (pilot.every) {
      const press = (b, dur) => {
        if (pilot.holds.has(b) || pilot.taps.some((x) => x.b === b && t < x.until)) return
        pilot.taps.push({ b, from: t, until: t + (dur ?? (b === 'jump' ? 0.45 : 0.12)) })
      }
      pilot.every(lb, game, window.__rec, t, press)
    }
    vnow += H * 1000
    game.step(H)
    game.input.virtual.lookX = 0
    game.input.virtual.lookY = 0
    recordStep(H)
    t += H
    stepIndex++
  }

  // ───────────────────────────── 对外 ─────────────────────────────
  const results = new Map()
  const encode = (a) => {
    const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
    let s = ''
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
    return btoa(s)
  }

  window.__rec = {
    /** 开机：读入这一段的设定，装好钟和录音的耳朵，摆好镜头 */
    async setup(segment) {
      spec = segment
      stepsPerFrame = Math.max(1, Math.round(60 / (segment.fps ?? 60)))
      actions = (segment.timeline ?? []).map((a) => ({ ...a }))
      t = -(segment.preroll ?? 0)
      const sc = await import('/src/audio/scene.ts')
      SceneReader = sc.SceneReader
      createScene = sc.createScene
      reader = new SceneReader(game)
      scene = createScene()
      for (const name of EVENT_NAMES) {
        game.events.on(name, (e) => {
          if (name === 'edge:near') edgeAmount = Number.isFinite(e.amount) ? e.amount : 0
          else pending.push({ k: 'e', name, p: plain(e) })
        })
      }
      // 界面直接点名的声音（标题的“开卷”、钤印……）也记下来；真的 AudioContext 一个都不开
      if (game.audio) {
        game.audio.play = (name, opts) => pending.push({ k: 'play', name, opts: plain(opts ?? null) })
        game.audio.unlock = () => {}
      }
      // 界面的动画按真游戏的样子走（harness 会让长卷“啪”地一下打开），时间由上面那只钟管
      game.flags.harness = false
      installClock()
      const c = segment.camera ?? {}
      Object.assign(pilot.cam, { lag: 0.9, side: 0, pitch: -0.13, glidePitch: -0.24, dist: 8.6, maxRate: 1.5 }, c)
      pilot.cam.mode = c.mode ?? 'follow'
      if (pilot.cam.mode === 'hold') {
        pilot.cam.fixedYaw = c.yaw ?? rig().yaw
        pilot.cam.fixedPitch = c.pitch ?? rig().pitch
      }
      if (c.yaw !== undefined || c.pitch !== undefined || c.dist !== undefined) {
        lb.setCam(c.yaw ?? rig().yaw, c.pitch ?? rig().pitch, c.dist ?? rig().distance)
      }
      if (segment.audio?.start) pending.push({ k: 'e', name: 'game:start', p: {} })
      return { stepsPerFrame, t }
    },

    /** 预滚：开拍前先跑这么久（镜头、布料、声音的床都稳下来），不出画 */
    preroll() {
      while (t < -1e-9) oneStep()
      game.render()
      syncAnimations()
      return { t, steps: steps.length }
    },

    /** 一个视频帧：推进 stepsPerFrame 个物理步，对准 CSS 动画，渲染。返回这一帧的遥测。 */
    frame() {
      const evs = []
      const s0 = steps.length
      for (let i = 0; i < stepsPerFrame; i++) oneStep()
      for (let i = s0; i < steps.length; i++) for (const e of steps[i].ev) evs.push(e.k === 'e' ? e.name : e.k === 'play' ? 'play:' + e.name : 'cue:' + e.cue)
      syncAnimations()
      game.render()
      const s = st()
      const c = game.camera
      // 镜头这一帧相对上一帧转了多少（双精度在页面里算，省得四元数取整后噪声比信号大）
      const q = c.quaternion
      let turn = 0
      if (lastQ) {
        const dot = Math.min(1, Math.abs(q.x * lastQ[0] + q.y * lastQ[1] + q.z * lastQ[2] + q.w * lastQ[3]))
        turn = (2 * Math.acos(dot) * 180) / Math.PI
      }
      lastQ = [q.x, q.y, q.z, q.w]
      const r = rig()
      const out = {
        f: frameNo++,
        t: +t.toFixed(4),
        p: [s.position.x, s.position.y, s.position.z].map((v) => +v.toFixed(4)),
        m: s.move,
        c: [c.position.x, c.position.y, c.position.z].map((v) => +v.toFixed(4)),
        turn: +turn.toFixed(5),
        yaw: +r.yaw.toFixed(5),
        pitch: +r.pitch.toFixed(5),
        fov: +c.fov.toFixed(3),
        st: +s.stamina.toFixed(1),
      }
      if (evs.length) out.e = evs
      return out
    },

    /** 调试：此刻画布上的像素（与截图对比，确认截到的就是刚渲染的那一帧） */
    canvasPng() {
      return game.canvas.toDataURL('image/png')
    },

    /**
     * 把整段（含预滚）的声音离线重放出来。引擎、种子、电平都和游戏里一样；合成走 sync（不会有“还没合成好就不响”）。
     * 返回 { id, sr, length, ms, stats }，采样用 chunk() 分块取。
     */
    async renderAudio(opts = {}) {
      const sr = opts.sr ?? 48000
      const { Engine } = await import('/src/audio/engine.ts')
      const total = steps.length * H
      const ctx = new OfflineAudioContext(2, Math.ceil((total + 0.02) * sr), sr)
      const engine = new Engine(ctx, { mode: 'sync', seed: game.flags.seed })
      await engine.mx.calibrated
      if (opts.solo) engine.mx.solo(opts.solo)
      const t0 = realNow()
      engine.prewarm()
      const prewarmMs = realNow() - t0
      let i = 0
      let paused = false
      let maxVoices = 0
      const tick = () => {
        const rec = steps[i]
        if (rec.paused !== paused) {
          paused = rec.paused
          engine.mx.setPaused(paused, false)
        }
        // 游戏里：声音系统在这一步的 update 里读场景、推进引擎；之后物理步里发生的事件立刻转给引擎
        if (!paused) engine.update(H, rec.scene)
        for (const e of rec.ev) {
          try {
            if (e.k === 'e') engine.emit(e.name, e.p)
            else if (e.k === 'play') engine.play(e.name, e.opts ?? undefined)
            else if (e.k === 'cue') engine.cue(e.cue, e.mode)
          } catch (err) {
            console.warn('[rec] 声音事件出错', e, err)
          }
        }
        const v = engine.mx.voices()
        if (v > maxVoices) maxVoices = v
        i++
        if (i < steps.length) {
          void ctx.suspend(i * H).then(() => {
            tick()
            void ctx.resume()
          })
        }
      }
      tick()
      const buf = await ctx.startRendering()
      const stats = engine.stats()
      engine.dispose()
      const id = results.size + 1
      results.set(id, [buf.getChannelData(0), buf.getChannelData(1)])
      return { id, sr, length: buf.length, ms: realNow() - t0, prewarmMs, maxVoices, stats: { created: stats.created, stolen: stats.stolen, dropped: stats.dropped, bank: stats.bank } }
    },

    chunk(id, ch, from, to) {
      const r = results.get(id)
      return encode(r[ch].subarray(from, Math.min(to, r[ch].length)))
    },

    release(id) {
      results.delete(id)
    },

    info() {
      return { steps: steps.length, t, frame: frameNo, fired: actions.filter((a) => a.done).map((a) => ({ ...a, done: undefined })), pending: actions.filter((a) => !a.done).length }
    },
  }
})()
