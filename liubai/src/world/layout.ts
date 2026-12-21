// 世界的布局：出生点、五种颜料的所在、地标、水体、气流、林区。
// 其他模块（布景、环境、界面、流程）都从这里读位置，不要在别处写死坐标。
//
// 地形的形状在 heightfield.ts 里；两边共用的要点（峰顶、悬湖、潭、岛……）从它的 PLACE 取，
// 这里只补上“摆在地形上的东西”。

import * as THREE from 'three'
import type { ForestRegion, Landmark, Layout } from '../core/types'
import { LAKE_LEVEL, PLACE } from './heightfield'

type HeightFn = (x: number, z: number) => number

export function createLayout(heightAt: HeightFn): Layout {
  const on = (x: number, z: number, lift = 0) => new THREE.Vector3(x, heightAt(x, z) + lift, z)
  const at = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
  const v2 = (x: number, z: number) => new THREE.Vector2(x, z)

  // 石林：十三根石峰。scale = 高度（米），data.radius = 底部半径的建议值。
  // 三丛：西北一丛最高（擎天、倚剑、抱月），东边一丛（问云、孤直、藏锋），南边几根矮的散到水边。
  // 两丛之间留一条斜的空当，从青崖（46 米）撑伞起跳，顺着它穿过石林一直滑到苔岸和湖边；
  // 空当中段有一股上升气流，乘上去能落到擎天、问云的顶上。
  const pillars: [number, number, number, number, string][] = [
    [-206, -160, 68, 8.5, '擎天'],
    [-196, -192, 58, 7.5, '倚剑'],
    [-230, -180, 48, 7, '抱月'],
    [-124, -140, 52, 7, '问云'],
    [-128, -168, 40, 6, '孤直'],
    // 藏锋原来 32 米：从它滑到砥柱（湖边）差两三米够不着，加到 37，踏顶的主线才连得起来
    [-104, -166, 37, 5, '藏锋'],
    [-168, -112, 34, 5.5, '望湖'],
    [-149, -93, 24, 4.5, '小笔'],
    [-96, -74, 26, 4.5, '砥柱'],
    [-200, -108, 28, 5, '半截'],
    [-224, -134, 44, 6.5, '听松'],
    [-252, -198, 36, 5.5, '西屏'],
    [-150, -222, 42, 6, '北岫'],
  ]
  const pillarMarks: Landmark[] = pillars.map(([x, z, height, radius, name], i) => ({
    id: `pillar-${i + 1}`,
    kind: 'pillar',
    name,
    pos: on(x, z),
    scale: height,
    data: { radius },
  }))

  // 林区。卷首前面、各处观景点前面、赭坡和丹岩都留空。
  const forests: ForestRegion[] = [
    // 西边的松岗：石林背后、湖西岸的几座圆山
    { center: v2(-336, -40), radius: 84, density: 0.75, kind: 'pine' },
    { center: v2(-318, 70), radius: 80, density: 0.65, kind: 'pine' },
    { center: v2(-240, 220), radius: 70, density: 0.5, kind: 'pine' },
    // 主峰的两肩：西南山嘴的石阶上、东谷谷头山路两旁，稀稀落落
    { center: v2(-26, -160), radius: 38, density: 0.3, kind: 'pine' },
    { center: v2(210, -200), radius: 60, density: 0.55, kind: 'pine' },
    // 东南岭
    { center: v2(240, 252), radius: 44, density: 0.45, kind: 'pine' },
    // 东边台地上杂树成林；南边小山上是阔叶树
    { center: v2(285, -50), radius: 75, density: 0.4, kind: 'mixed' },
    { center: v2(190, 300), radius: 58, density: 0.5, kind: 'broadleaf' },
    // 瀑布脚下溪西岸的一小片枫林：有了朱砂才红
    { center: v2(10, -138), radius: 26, density: 0.6, kind: 'maple' },
    // 竹里馆的竹林
    { center: v2(-150, 262), radius: 34, density: 0.8, kind: 'bamboo' },
  ]

  return {
    playRadius: 420,
    // 卷首：湖的南岸，面朝北，隔水望见主峰
    spawn: { pos: on(PLACE.spawn.x, PLACE.spawn.z), yaw: 0 },
    pigments: [
      { id: 'green', pos: on(PLACE.green.x, PLACE.green.z), place: '苔岸' },
      { id: 'ochre', pos: on(PLACE.ochre.x, PLACE.ochre.z), place: '赭坡' },
      { id: 'blue', pos: on(-202, -239), place: '青崖' },
      { id: 'red', pos: on(PLACE.red.x, PLACE.red.z), place: '丹岩' },
      { id: 'gold', pos: on(PLACE.summit.x, PLACE.summit.z), place: '主峰之巅' },
    ],
    landmarks: [
      { id: 'home', kind: 'hut', name: '卷首茅屋', pos: on(27, 160), yaw: 0.5, data: { pineX: -8.5, pineZ: 197.5 } },
      { id: 'lake-pavilion', kind: 'pavilion', name: '湖心亭', pos: on(PLACE.island.x, PLACE.island.z), yaw: 0 },
      { id: 'zigzag-bridge', kind: 'bridge', name: '九曲桥', pos: on(15, 32, 0.6), end: on(-24, 45, 0.6) },
      { id: 'mid-pavilion', kind: 'pavilion', name: '半山亭', pos: on(PLACE.saddle.x, PLACE.saddle.z), yaw: 0 },
      { id: 'view-pavilion', kind: 'pavilion', name: '望岳亭', pos: on(PLACE.viewPavilion.x, PLACE.viewPavilion.z), yaw: 0.2 },
      { id: 'main-peak', kind: 'peak', name: '主峰', pos: on(PLACE.summit.x, PLACE.summit.z) },
      {
        id: 'waterfall',
        kind: 'waterfall',
        name: '一线瀑',
        pos: at(PLACE.fallLip.x, PLACE.tarn.level, PLACE.fallLip.z),
        end: at(PLACE.pool.x, PLACE.pool.level, PLACE.pool.z - PLACE.pool.r + 1.5),
        scale: 3,
      },
      // 潭水从南沿的石坎上翻下去，四米高的一道叠水，接上流进湖里的溪
      {
        id: 'cascade',
        kind: 'waterfall',
        name: '叠水',
        pos: at(PLACE.cascade.x, PLACE.pool.level, PLACE.cascade.z0),
        end: at(PLACE.cascade.x, LAKE_LEVEL, PLACE.cascade.z1),
        scale: 4,
      },
      // 第二座桥：北岸小路跨过瀑布流下来的溪
      { id: 'stream-bridge', kind: 'bridge', name: '溪桥', pos: on(13, -100, 0.3), end: on(33, -102, 0.3) },
      // 几处值得走过去的地方。yaw = 站在这里最该看的方向（forward(yaw)，0 = 北）。
      // data.access：没写 = 走得到；'glide' = 要乘气流或撑伞落下去；'climb' = 要爬
      { id: 'falls-view', kind: 'vista', name: '观瀑', pos: on(46, -122), yaw: 0.16 },
      { id: 'pillar-view', kind: 'vista', name: '万笏台', pos: on(PLACE.pillarView.x, PLACE.pillarView.z), yaw: -1.33 },
      { id: 'gorge-view', kind: 'vista', name: '峡口', pos: on(PLACE.gorgeRim.x, PLACE.gorgeRim.z), yaw: 0.48, data: { access: 'glide' } },
      { id: 'look-back', kind: 'vista', name: '回望', pos: on(-50, 326), yaw: 0.1 },
      { id: 'trail-stele', kind: 'stele', name: '问道碑', pos: on(190, -96), yaw: -0.6 },
      { id: 'gorge-stele', kind: 'stele', name: '题壁', pos: on(230, 124), yaw: -1.9 },
      { id: 'bamboo-hut', kind: 'hut', name: '竹里馆', pos: on(PLACE.bambooHut.x, PLACE.bambooHut.z), yaw: -0.4 },
      { id: 'fisher-hut', kind: 'hut', name: '渔舍', pos: on(-166, 156), yaw: -2.6 },
      { id: 'boat', kind: 'boat', name: '孤舟', pos: at(-118, LAKE_LEVEL, 132), yaw: 0.9 },
      ...pillarMarks,
    ],
    waters: [
      { id: 'lake', level: LAKE_LEVEL, center: v2(0, 0), radius: 640 },
      { id: 'tarn', level: PLACE.tarn.level, center: v2(PLACE.tarn.x, PLACE.tarn.z), radius: PLACE.tarn.r + 2 },
      { id: 'pool', level: PLACE.pool.level, center: v2(PLACE.pool.x, PLACE.pool.z), radius: PLACE.pool.r + 0.5 },
    ],
    updrafts: [
      { pos: at(250, LAKE_LEVEL, 113), radius: 14, height: 110, strength: 9 },
      { pos: at(PLACE.pool.x, PLACE.pool.level, PLACE.pool.z), radius: 10, height: 44, strength: 7 },
      { pos: on(-160, -160), radius: 11, height: 85, strength: 8 },
    ],
    forests,
  }
}
