// 布景：树、石、石林、亭屋桥碑舟、颜料点。都在 init 里一次性摆好（按 layout 与地形查询，确定性的），
// update 里只做远近换档（树）和颜料点的“取走以后安静下来”。

import * as THREE from 'three'
import { mulberry32 } from '../core/math'
import type { Game, System } from '../core/types'
import { buildBuildings } from './buildings'
import { buildCover, type CoverHandle } from './cover'
import { buildGroves, type GrovesHandle } from './groves'
import { Builder, tube } from './geom'
import { buildPillars } from './pillars'
import { createRocks } from './rocks'
import { buildSites, type SitesHandle } from './sites'
import { buildTrees, type HeroPine, type TreesHandle } from './trees'

const dirOf = (yaw: number) => new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw))

export default function createProps(g: Game): System {
  let trees: TreesHandle | null = null
  let sites: SitesHandle | null = null
  let grovesH: GrovesHandle | null = null
  let cover: CoverHandle | null = null
  return {
    name: 'props',
    init() {
      const world = g.world
      const layout = world.layout
      const rng = mulberry32(4242)
      const before = new Set(g.scene.children)
      const pillars = buildPillars(g)

      // ── 主角树：石峰顶上的松、亭边崖口的松、湖心岛上的一棵 ──
      const heroes: HeroPine[] = []
      // 石峰顶上的松：长在哪、朝哪探由 pillars.ts 定（让开踏顶的路线）
      for (const t of pillars.tops) for (const p of t.pines) heroes.push({ ...p, kind: 'cliff' })
      // 亭边：在亭子外 6–10 米找一处脚下能站、外面往下掉得最狠的地方，松往外探
      const cliffPine = (cx: number, cz: number, rMin: number, rMax: number, seed: number, s: number) => {
        let best = -Infinity
        let at: [number, number, number] = [cx + rMin, cz, 0]
        for (let k = 0; k < 32; k++) {
          const yaw = (k / 32) * Math.PI * 2
          const d = dirOf(yaw)
          for (const r of [rMin, (rMin + rMax) / 2, rMax]) {
            const x = cx + d.x * r
            const z = cz + d.z * r
            if (world.slopeAt(x, z) > 0.55 || world.waterLevelAt(x, z) > world.heightAt(x, z) - 0.2) continue
            const drop = world.heightAt(x, z) - world.heightAt(x + d.x * 5, z + d.z * 5)
            if (drop > best) {
              best = drop
              at = [x, z, yaw]
            }
          }
        }
        heroes.push({ x: at[0], z: at[1], kind: 'cliff', yaw: at[2], s, seed })
      }
      for (const lm of layout.landmarks) {
        if (lm.id === 'mid-pavilion') cliffPine(lm.pos.x, lm.pos.z, 6.5, 10, 3301, 0.95)
        if (lm.id === 'view-pavilion') cliffPine(lm.pos.x, lm.pos.z, 6.5, 10, 3307, 0.85)
        if (lm.id === 'lake-pavilion') {
          // 湖心岛：亭子西边一棵，探向水面（桥在东边）
          heroes.push({ x: lm.pos.x - 6, z: lm.pos.z + 2.5, kind: 'cliff', yaw: Math.PI / 2 + 0.25, s: 0.7, seed: 3313 })
        }
      }

      trees = buildTrees(g, [], heroes)
      trees.update(0, true)
      const groves = buildGroves(g, trees.grid)
      groves.update(0, true)
      grovesH = groves
      // 树干的碰撞体（能爬）：
      //   直的树 —— 一根竖的六棱柱，从根下 1 米到第一根枝（至少 3.5 米），粗细把干的弯包进去；
      //   斜的树（卷首松、崖松）—— 顺着画出来的干走一根六棱的管子。
      //   竹丛 —— 中间一根细柱（竹竿挤着，人能贴进去一点）。
      {
        const cb = new Builder()
        const trunkCol = (t: { x: number; y: number; z: number; pts: THREE.Vector3[]; rs: number[] }) => {
          if (t.pts.length < 2) return
          const top = t.pts[t.pts.length - 1].y
          let dev = 0
          for (const p of t.pts) dev = Math.max(dev, Math.hypot(p.x - t.x, p.z - t.z))
          const r0 = Math.max(0.16, t.rs[0] * 0.8)
          if (dev < 0.45) {
            const r = Math.min(r0 + dev, r0 + 0.35)
            tube(cb, [new THREE.Vector3(t.x, t.y - 1, t.z), new THREE.Vector3(t.x, top, t.z)], [r, r * 0.85], 0, { sides: 6, capEnd: true, capStart: true })
          } else {
            const pts = [t.pts[0].clone().add(new THREE.Vector3(0, -1, 0)), ...t.pts.slice(1)]
            tube(cb, pts, t.rs.map((r) => Math.max(0.14, r * 0.9)), 0, { sides: 6, capEnd: true, capStart: true })
          }
        }
        for (const t of trees.trunks) trunkCol(t)
        for (const t of groves.trunks) trunkCol(t)
        for (const c of groves.bamboo) tube(cb, [new THREE.Vector3(c.x, c.y - 1, c.z), new THREE.Vector3(c.x, c.y + 4, c.z)], [c.r * 0.45, c.r * 0.4], 0, { sides: 6, capEnd: true, capStart: true })
        world.addCollider(cb.buildPositions())
        // 给测试脚本：树干的根与高（只放前 200 棵）
        // 第 6 个数：干在离地 1.2 米处的水平位置（斜的树用）
        trees.heroMesh.userData.trunks = trees.trunks.slice(0, 200).map((t) => {
          const p = t.pts.find((q) => q.y > t.y + 1.2) ?? t.pts[t.pts.length - 1]
          return [t.x, t.y, t.z, t.r, t.h, p.x, p.z]
        })
      }
      const rocks = createRocks(g, [], trees.grid)
      // 石峰脚下几块落石
      for (const t of pillars.tops) {
        const n = 2 + Math.floor(rng() * 3)
        for (let k = 0; k < n; k++) {
          const a = rng() * Math.PI * 2
          const r = t.baseR + 0.6 + rng() * 3
          const x = t.base.x + Math.cos(a) * r
          const z = t.base.z + Math.sin(a) * r
          if (world.waterLevelAt(x, z) > world.heightAt(x, z) - 0.3) continue
          rocks.place(x, world.heightAt(x, z), z, 0.9 + rng() * 1.8, rng() * 6.28, { variant: Math.floor(rng() * 4) })
        }
      }
      rocks.build()
      sites = buildSites(g)
      cover = buildCover(g, () => false)
      cover.update(0, true)
      buildBuildings(g)
      // 本模块加进场景的东西都打个记号（量 draw call、三角形时好单独开关）
      for (const o of g.scene.children) if (!before.has(o)) o.userData.lbProps = true
    },
    update(dt) {
      trees?.update(dt)
      grovesH?.update(dt)
      cover?.update(dt)
      sites?.update(dt)
    },
  }
}
