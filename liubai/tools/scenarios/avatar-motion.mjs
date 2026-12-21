// 旅人的动作联系表：每种状态按时间取若干帧，像动画师检查原画那样一排排看。
//   node tools/play.mjs tools/scenarios/avatar-motion.mjs [--only idle,gait,jump,...,wade,...] [--q "t=0.42&pig=all"]
//
// 控制器是冻结的：脚本直接改 PlayerState（位置、速度、gait……），模型只管照着摆。
// 每张表存到 .shots/av-m-<名字>.png。

import { drive, grab, orbit, orbitWorld, resetMem, sheet, stage, SET_MOVE, STAGE } from './avatar-lib.mjs'

const SIDE = Math.PI / 2
const BACK34 = 0.55

/** 一圈步态走多远（脚本里扮演控制器的角色） */
const cycleLen = (v) => 0.55 + 0.3 * v

/** 在舞台上立一面测试用的岩壁（只是看的，没有碰撞）：面朝 +Z，顶沿高出地面 top 米 */
async function addWall(t, top = 7, dz = -0.32) {
  await t.eval(`
    const M = await import('/src/render/materials.ts')
    const body = game.player.object.children[0]
    const Geo = body.geometry.constructor
    const Attr = body.geometry.getAttribute('position').constructor
    const Mesh = body.constructor
    const old = game.scene.getObjectByName('av-test-wall')
    if (old) game.scene.remove(old)
    const y0 = game.world.heightAt(${STAGE.x}, ${STAGE.z})
    const z = ${STAGE.z} + (${dz})
    const x0 = ${STAGE.x} - 4, x1 = ${STAGE.x} + 4, y1 = y0 + ${top}, zb = z - 3
    const g = new Geo()
    // 正面 + 顶面
    g.setAttribute('position', new Attr([x0, y0 - 2, z, x1, y0 - 2, z, x1, y1, z, x0, y1, z, x0, y1, z, x1, y1, z, x1, y1, zb, x0, y1, zb], 3))
    g.setAttribute('normal', new Attr([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3))
    g.setAttribute('uv', new Attr([0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1], 2))
    g.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7])
    const mat = M.makePaintMaterial({ name: 'av-test-wall', id: 90, fragment: 'void paint(inout vec3 col, inout float line, vec3 N) { float v = 0.62 + 0.2 * fbm(vWorldPos.xy * 1.3) + 0.1 * N.y; col = inkWash(v); col = layPigment(col, C_AZURITE_PALE, 0.5, PIG_BLUE, vWorldPos); }' })
    const m = new Mesh(g, mat)
    m.name = 'av-test-wall'
    m.frustumCulled = false
    game.scene.add(m)
  `)
}

async function removeWall(t) {
  await t.eval(`const old = game.scene.getObjectByName('av-test-wall'); if (old) game.scene.remove(old)`)
}

/**
 * 拍一条：先 warm 秒预热，再每隔 interval 秒拍一帧，共 frames 帧；每帧可以拍多个机位（多行）。
 * views: [{ label, az, el, dist, lookY, world }]
 */
async function strip(t, name, { body, warm = 0.8, frames = 8, interval = 0.1, views, cellW = 300, w = 420, h = 520, fov = 30 }) {
  await drive(t, warm, body)
  const rows = views.map(() => [])
  for (let f = 0; f < frames; f++) {
    if (f > 0) await drive(t, interval, body)
    for (let k = 0; k < views.length; k++) {
      const v = views[k]
      const fn = v.world ? orbitWorld : orbit
      await fn(t, v.az, v.el ?? 0.08, v.dist ?? 4.6, v.lookY ?? 0.86, v.fov ?? fov)
      rows[k].push({ img: await grab(t, w, h), label: `${name} ${v.label ?? ''} ${f}` })
    }
  }
  await sheet(t, `av-m-${name}`, rows.flat(), frames, cellW)
}

const SECTIONS = {
  // ── 发呆 ──
  async idle(t) {
    await stage(t)
    await resetMem(t)
    await strip(t, 'idle', {
      body: ``,
      warm: 1,
      frames: 8,
      interval: 1.4,
      views: [
        { label: '前侧', az: Math.PI * 0.8 },
        { label: '背侧', az: 0.6 },
      ],
    })
  },

  // ── 走 / 跑 / 冲刺：一圈步态取 8 帧 ──
  async gait(t, args) {
    const speeds = args.speeds ? String(args.speeds).split(',').map(Number) : [1.6, 5.2, 8.4]
    for (const v of speeds) {
      await stage(t)
      await resetMem(t)
      const L = cycleLen(v)
      const period = L / v
      await strip(t, `gait-${v}`, {
        body: `
          s.move = 'ground'; s.grounded = true
          s.speed = ${v}; s.velocity.set(0, 0, -${v}); s.sprinting = ${v > 6}
          s.position.z -= ${v} * dt
          s.position.y = game.world.heightAt(s.position.x, s.position.z)
          s.gait += ${v} * dt / ${L}
        `,
        warm: 1.2,
        frames: 8,
        interval: period / 8,
        views: [
          { label: '侧', az: SIDE },
          { label: '背侧', az: BACK34, el: 0.18 },
          { label: '正', az: Math.PI, el: 0.05 },
        ],
      })
    }
  },

  // ── 起步、急停、转弯 ──
  async accel(t) {
    await stage(t)
    await resetMem(t)
    await strip(t, 'accel', {
      body: `
        const v = Math.min(5.2, Math.max(0, (T - 0.3) * 14)) * (T > 1.6 ? Math.max(0, 1 - (T - 1.6) * 5) : 1)
        s.speed = v; s.velocity.set(0, 0, -v)
        s.position.z -= v * dt
        s.position.y = game.world.heightAt(s.position.x, s.position.z)
        s.gait += v * dt / (0.55 + 0.3 * Math.max(v, 1))
      `,
      warm: 0.3,
      frames: 10,
      interval: 0.18,
      views: [{ label: '侧', az: SIDE }],
    })
    await stage(t)
    await resetMem(t)
    await strip(t, 'turn', {
      body: `
        const v = 5.2
        s.turnRate = T < 1.2 ? 2.2 : -2.2
        s.yaw += s.turnRate * dt
        s.speed = v; s.velocity.set(-Math.sin(s.yaw) * v, 0, -Math.cos(s.yaw) * v)
        s.position.addScaledVector(s.velocity, dt)
        s.position.y = game.world.heightAt(s.position.x, s.position.z)
        s.gait += v * dt / ${cycleLen(5.2)}
      `,
      warm: 0.7,
      frames: 8,
      interval: 0.15,
      views: [
        { label: '背', az: 0, el: 0.2 },
        { label: '正', az: Math.PI, el: 0.1 },
      ],
    })
  },

  // ── 上坡 / 下坡 ──
  async slope(t) {
    for (const [name, nz] of [
      ['up', 0.55],
      ['down', -0.55],
    ]) {
      await stage(t)
      await resetMem(t)
      const v = 4
      await strip(t, `slope-${name}`, {
        body: `
          s.speed = ${v}; s.velocity.set(0, ${v * nz}, -${v})
          s.groundNormal.set(0, 1, ${nz}).normalize()
          s.position.z -= ${v} * dt
          s.position.y += ${v * nz} * dt
          s.gait += ${v} * dt / ${cycleLen(v)}
        `,
        warm: 1,
        frames: 8,
        interval: cycleLen(v) / v / 8,
        views: [{ label: '侧', az: SIDE }],
      })
    }
  },

  // ── 跳：起跳 → 顶点 → 下落 → 落地 ──
  async jump(t) {
    await stage(t)
    await resetMem(t)
    await strip(t, 'jump', {
      body: `
        ${SET_MOVE}
        const v = 5.2
        mem.y0 ??= s.position.y
        if (T < 0.5) {
          setMove('ground'); s.grounded = true; s.velocity.set(0, 0, -v)
          s.gait += v * dt / ${cycleLen(5.2)}
        } else if (!mem.landed) {
          if (!mem.jumped) { mem.jumped = true; s.velocity.y = 8.6; setMove('air'); s.grounded = false; game.events.emit('player:jump', { pos: s.position.clone() }) }
          s.velocity.y -= 26 * dt
          s.airTime += dt
          s.position.y += s.velocity.y * dt
          if (s.position.y <= mem.y0 && s.velocity.y < 0) {
            mem.landed = true; s.position.y = mem.y0
            s.landing = Math.min(1, Math.max(0, (-s.velocity.y - 4) / 16))
            game.events.emit('player:land', { pos: s.position.clone(), speed: -s.velocity.y, surface: 'grass' })
            s.velocity.y = 0; setMove('ground'); s.grounded = true; s.airTime = 0
          }
        } else {
          s.landing = Math.max(0, s.landing - dt * 4)
          s.gait += v * dt / ${cycleLen(5.2)}
        }
        s.speed = v
        s.position.z -= v * dt
      `,
      warm: 0.45,
      frames: 12,
      interval: 0.075,
      views: [
        { label: '侧', az: SIDE, lookY: 1.2, dist: 6 },
        { label: '背侧', az: BACK34, el: 0.18, lookY: 1.2, dist: 6 },
      ],
      h: 560,
    })
  },

  // ── 长距离下落 + 重落地 ──
  async fall(t) {
    await stage(t)
    await resetMem(t)
    await strip(t, 'fall', {
      body: `
        ${SET_MOVE}
        mem.y0 ??= s.position.y
        if (!mem.init) { mem.init = true; s.position.y = mem.y0 + 30; s.velocity.set(0, 0, -2); setMove('air'); s.grounded = false }
        if (!mem.landed) {
          s.velocity.y = Math.max(-24, s.velocity.y - 26 * dt)
          s.airTime += dt
          s.position.y += s.velocity.y * dt
          s.position.z -= 2 * dt
          if (s.position.y <= mem.y0) {
            mem.landed = true; s.position.y = mem.y0
            s.landing = 1
            game.events.emit('player:land', { pos: s.position.clone(), speed: -s.velocity.y, surface: 'grass' })
            s.velocity.set(0, 0, 0); setMove('ground'); s.grounded = true; s.airTime = 0; s.speed = 0
          }
        } else {
          s.landing = Math.max(0, s.landing - dt * 3)
        }
      `,
      warm: 1.25,
      frames: 12,
      interval: 0.1,
      // 第二行：游戏里跟随相机的距离，看落地那团墨在画面里是不是“一团墨”而不是一块脏
      views: [
        { label: '前侧', az: Math.PI * 0.75, lookY: 1.0, dist: 6 },
        { label: '游戏', az: 0.35, el: 0.2, lookY: 0.8, dist: 8 },
      ],
      h: 560,
    })
  },

  // ── 落地冲击逐级 ──
  async landing(t) {
    await stage(t)
    await resetMem(t)
    const cells = []
    for (const k of [0, 0.25, 0.5, 0.75, 1]) {
      await stage(t)
      await drive(t, 0.6, ``)
      await drive(t, 0.08, `s.landing = ${k}`)
      await orbit(t, Math.PI * 0.72, 0.08, 4.6, 0.8, 30)
      cells.push({ img: await grab(t, 420, 520), label: `landing ${k}` })
      await drive(t, 0.3, `s.landing = Math.max(0, s.landing - dt * 4)`)
      await orbit(t, Math.PI * 0.72, 0.08, 4.6, 0.8, 30)
      cells.push({ img: await grab(t, 420, 520), label: `landing ${k} +0.3s` })
    }
    await sheet(t, 'av-m-landing', cells, 10, 240)
  },

  // ── 攀爬：上 / 横 / 下 / 挂着 ──
  async climb(t, args) {
    await addWall(t)
    const dirs = [
      ['up', 0, 2.3],
      ['right', 2.6, 0],
      ['left', -2.6, 0],
      ['down', 0, -3.2],
      ['hang', 0, 0],
    ]
    const only = args.dir ? String(args.dir).split(',') : null
    for (const [name, cx, cy] of dirs) {
      if (only && !only.includes(name)) continue
      await stage(t)
      await resetMem(t)
      const sp = Math.hypot(cx, cy)
      const Lc = 0.6
      await strip(t, `climb-${name}`, {
        body: `
          ${SET_MOVE}
          if (!mem.init) { mem.init = true; s.position.y += ${name === 'down' ? 5 : 1.5}; setMove('climb'); s.grounded = false }
          s.climbNormal.set(0, 0, 1); s.climbVel.set(${cx}, ${cy})
          s.velocity.set(${cx}, ${cy}, 0); s.speed = Math.abs(${cx})
          s.position.x += ${cx} * dt; s.position.y += ${cy} * dt
          s.gait += ${sp} * dt / ${Lc}
        `,
        warm: 0.9,
        frames: 8,
        interval: sp > 0 ? Lc / sp / 8 : 0.9,
        views: [
          { label: '背', az: 0.0, el: 0.1, world: true, lookY: 0.9 },
          { label: '侧', az: SIDE * 0.92, el: 0.05, world: true, lookY: 0.9 },
          { label: '背侧', az: 0.75, el: 0.25, world: true, lookY: 0.9 },
        ],
      })
    }
    await removeWall(t)
  },

  // ── 攀爬中纵身一跃 ──
  async leap(t) {
    await addWall(t)
    await stage(t)
    await resetMem(t)
    await strip(t, 'leap', {
      body: `
        ${SET_MOVE}
        if (!mem.init) { mem.init = true; s.position.y += 1.5; setMove('climb'); s.grounded = false; s.climbNormal.set(0, 0, 1) }
        let vy = 0
        if (T > 0.6 && !mem.leapt) { mem.leapt = true; mem.t0 = T; s.climbVel.set(0, 2.3); game.events.emit('climb:leap', { pos: s.position.clone() }) }
        if (mem.leapt) { const u = T - mem.t0; vy = u < 0.32 ? 2.6 / 0.32 * Math.sin(Math.min(1, u / 0.32) * Math.PI) * 1.57 : 0 }
        s.climbVel.set(0, vy); s.velocity.set(0, vy, 0)
        s.position.y += vy * dt
        s.gait += Math.abs(vy) * dt / 0.6
      `,
      warm: 0.55,
      frames: 10,
      interval: 0.05,
      views: [
        { label: '背', az: 0.0, el: 0.1, world: true, lookY: 1.4, dist: 6 },
        { label: '侧', az: SIDE * 0.92, el: 0.05, world: true, lookY: 1.4, dist: 6 },
      ],
      h: 600,
    })
    await removeWall(t)
  },

  // ── 体力将尽时的攀爬（发抖） ──
  async tired(t) {
    await addWall(t)
    await stage(t)
    await resetMem(t)
    await strip(t, 'climb-tired', {
      body: `
        ${SET_MOVE}
        if (!mem.init) { mem.init = true; s.position.y += 1.5; setMove('climb'); s.grounded = false }
        s.climbNormal.set(0, 0, 1); s.climbVel.set(0, 0); s.stamina = s.staminaMax * 0.05
      `,
      warm: 0.9,
      frames: 6,
      interval: 1 / 30,
      views: [{ label: '背', az: 0.0, el: 0.1, world: true, lookY: 0.9 }],
    })
    await removeWall(t)
  },

  // ── 翻上崖顶：mantle 0 → 1 ──
  async mantle(t) {
    await addWall(t, 1.25, -0.32)
    await stage(t)
    await resetMem(t)
    // 约定：翻越期间控制器把脚底从崖下抬到崖顶，并向前挪过崖沿
    await strip(t, 'mantle', {
      body: `
        ${SET_MOVE}
        mem.p0 ??= s.position.clone()
        if (T < 0.5) { setMove('climb'); s.grounded = false; s.climbNormal.set(0, 0, 1); s.climbVel.set(0, 0); s.mantle = 0 }
        else {
          setMove(mem.done ? 'ground' : 'mantle')
          const m = Math.min(1, (T - 0.5) / 0.7)
          s.mantle = m
          const e = m * m * (3 - 2 * m)
          const rise = Math.min(1, m / 0.7), fwd = Math.max(0, (m - 0.45) / 0.55)
          s.position.y = mem.p0.y + 1.25 * (rise * rise * (3 - 2 * rise))
          s.position.z = mem.p0.z - 0.75 * (fwd * fwd * (3 - 2 * fwd))
          if (m >= 1) { mem.done = true; s.mantle = 0; s.grounded = true }
        }
      `,
      warm: 0.5,
      frames: 12,
      interval: 0.07,
      views: [
        { label: '侧', az: SIDE, el: 0.08, world: true, lookY: 1.3, dist: 6.5 },
        { label: '背侧', az: 0.6, el: 0.3, world: true, lookY: 1.3, dist: 6.5 },
      ],
      h: 600,
    })
    await removeWall(t)
  },

  // ── 撑伞：glide 0 → 1，然后滑翔 ──
  async open(t) {
    await stage(t)
    await resetMem(t)
    await strip(t, 'umbrella-open', {
      body: `
        ${SET_MOVE}
        if (!mem.init) { mem.init = true; s.position.y += 40; setMove('air'); s.grounded = false; s.velocity.set(0, -6, -5) }
        if (T > 0.4) { setMove('glide'); if (!mem.ev) { mem.ev = true; game.events.emit('glide:open', {}) } s.glide = Math.min(1, s.glide + dt / 0.35); s.velocity.y += (-1.6 - s.velocity.y) * Math.min(1, dt * 6); s.velocity.z += (-10 - s.velocity.z) * Math.min(1, dt * 2) }
        else { s.velocity.y -= 26 * dt; s.airTime += dt }
        s.speed = -s.velocity.z
        s.position.addScaledVector(s.velocity, dt)
      `,
      warm: 0.38,
      frames: 12,
      interval: 0.05,
      views: [
        { label: '背侧', az: 0.6, el: 0.12, lookY: 1.5, dist: 8 },
        { label: '侧', az: SIDE, el: 0.0, lookY: 1.5, dist: 8 },
      ],
      w: 520,
      h: 600,
    })
  },

  async glide(t) {
    await stage(t)
    await resetMem(t)
    await strip(t, 'glide', {
      body: `
        ${SET_MOVE}
        if (!mem.init) { mem.init = true; s.position.y += 60; setMove('glide'); s.grounded = false; s.glide = 1; s.velocity.set(0, -1.6, -10) }
        s.turnRate = T > 1.5 && T < 3.0 ? 1.1 : T >= 3.0 && T < 4.5 ? -1.1 : 0
        s.yaw += s.turnRate * dt
        s.velocity.set(-Math.sin(s.yaw) * 10, -1.6, -Math.cos(s.yaw) * 10)
        s.speed = 10
        s.position.addScaledVector(s.velocity, dt)
      `,
      warm: 1.2,
      frames: 10,
      interval: 0.4,
      views: [
        { label: '背', az: 0, el: 0.22, lookY: 1.5, dist: 8.5 },
        { label: '侧', az: SIDE, el: 0.0, lookY: 1.5, dist: 8.5 },
        { label: '仰', az: Math.PI * 0.85, el: -0.5, lookY: 1.5, dist: 8.5 },
      ],
      w: 520,
      h: 600,
    })
  },

  // ── 收伞 ──
  async close(t) {
    await stage(t)
    await resetMem(t)
    await strip(t, 'umbrella-close', {
      body: `
        ${SET_MOVE}
        if (!mem.init) { mem.init = true; s.position.y += 40; setMove('glide'); s.grounded = false; s.glide = 1; s.velocity.set(0, -1.6, -10) }
        if (T > 1.0) { setMove('air'); s.glide = Math.max(0, s.glide - dt / 0.25); s.velocity.y -= 26 * dt; s.airTime += dt }
        s.speed = -s.velocity.z
        s.position.addScaledVector(s.velocity, dt)
      `,
      warm: 0.95,
      frames: 10,
      interval: 0.06,
      views: [{ label: '背侧', az: 0.6, el: 0.12, lookY: 1.5, dist: 8 }],
      w: 520,
      h: 600,
    })
  },

  // ── 游泳 ──
  async swim(t) {
    // 镜湖里
    for (const [name, v] of [
      ['tread', 0],
      ['stroke', 3],
      ['fast', 4.5],
    ]) {
      await stage(t, '', { x: 0, z: 60 })
      await resetMem(t)
      const L = 2.2
      await strip(t, `swim-${name}`, {
        body: `
          ${SET_MOVE}
          const lvl = game.world.waterLevelAt(s.position.x, s.position.z)
          if (!mem.init) { mem.init = true; setMove('swim'); s.grounded = false; mem.lvl = Number.isFinite(lvl) ? lvl : s.position.y + 1.2 }
          s.waterDepth = 1.15
          s.position.y = mem.lvl - s.waterDepth
          s.velocity.set(0, 0, -${v}); s.speed = ${v}
          s.position.z -= ${v} * dt
          s.gait += ${v} * dt / ${L}
        `,
        warm: 1.2,
        frames: 8,
        interval: v > 0 ? L / v / 8 : 0.35,
        views: [
          { label: '背侧', az: 0.6, el: 0.3, lookY: 1.1 },
          { label: '侧', az: SIDE, el: 0.06, lookY: 1.1 },
          // 游戏里跟随相机的距离：水面上看得见的只有笠、水纹和身后的人字水痕
          { label: '游戏', az: 0.15, el: 0.24, lookY: 0.9, dist: 8 },
        ],
      })
    }
  },

  // ── 从镜湖南岸游上岸：出水甩水、袍摆滴水 ──
  async wade(t) {
    await stage(t, '', { x: 0, z: 103 })
    await resetMem(t)
    await strip(t, 'wade', {
      body: `
        ${SET_MOVE}
        const h = game.world.heightAt(s.position.x, s.position.z)
        const lvl = 0
        if (!mem.init) { mem.init = true; s.yaw = Math.PI; setMove('swim'); s.grounded = false }
        const deep = lvl - h > 1.0
        const v = deep ? 3 : 2.4
        if (deep) { setMove('swim'); s.waterDepth = 1.15; s.position.y = lvl - 1.15; s.gait += v * dt / 2.2 }
        else { setMove('ground'); s.grounded = true; s.waterDepth = Math.max(0, lvl - h); s.position.y = h; s.gait += v * dt / ${cycleLen(2.4)} }
        s.velocity.set(0, 0, v); s.speed = v
        s.position.z += v * dt
      `,
      warm: 2.2,
      frames: 10,
      interval: 0.22,
      views: [{ label: '侧', az: SIDE, el: 0.1, lookY: 0.9, dist: 5.5 }],
      w: 520,
    })
  },

  // ── 陡坡滑落 ──
  async slide(t) {
    await stage(t)
    await resetMem(t)
    await strip(t, 'slide', {
      body: `
        ${SET_MOVE}
        setMove('slide'); s.grounded = true
        s.groundNormal.set(0, 0.62, -0.78).normalize()
        s.velocity.set(0, -4.5, -3.6); s.speed = 3.6
        s.position.addScaledVector(s.velocity, dt)
      `,
      warm: 0.8,
      frames: 6,
      interval: 0.12,
      views: [
        { label: '侧', az: SIDE, lookY: 0.55 },
        { label: '前侧', az: Math.PI * 0.75, el: 0.15, lookY: 0.55 },
      ],
    })
  },

  // ── 气竭 ──
  async exhausted(t) {
    await stage(t)
    await resetMem(t)
    await strip(t, 'exhausted', {
      body: `s.exhausted = T > 0.5 && T < 2.7; s.stamina = 0`,
      warm: 0.5,
      frames: 10,
      interval: 0.3,
      views: [
        { label: '前侧', az: Math.PI * 0.75 },
        { label: '侧', az: SIDE },
      ],
    })
  },

  // ── 研色 ──
  async grind(t) {
    await stage(t)
    await resetMem(t)
    await strip(t, 'grind', {
      body: `if (T > 0.3 && !mem.ev) { mem.ev = true; s.move = 'still'; game.events.emit('pigment:found', { id: 'green', pos: s.position.clone() }) }`,
      warm: 0.3,
      frames: 12,
      interval: 0.27,
      views: [
        { label: '前侧', az: Math.PI * 0.75, el: 0.12, lookY: 0.6 },
        { label: '背侧', az: 0.6, el: 0.2, lookY: 0.6 },
      ],
    })
  },
}

export default async function (t, args) {
  await t.open(String(args.q || 't=0.42&pig=all'))
  const only = args.only ? String(args.only).split(',') : Object.keys(SECTIONS)
  for (const name of only) {
    if (!SECTIONS[name]) {
      console.log(`没有这一段：${name}`)
      continue
    }
    await SECTIONS[name](t, args)
  }
}
