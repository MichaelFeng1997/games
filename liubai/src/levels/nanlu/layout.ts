// 南麓与稿院：房间、坐标、遭遇表、歇处。只有数据（和两个取方向的小函数），由 drafts / encounters / rest 读。
//
// 方向的约定同 props/buildings.ts：朝向 yaw 的前方 = (−sin yaw, −cos yaw)，右手 = (cos yaw, −sin yaw)；
// yaw 0 朝北（−z）。+z 是南。
//
// 地形（按 world-lib 的 1 米网格量的）：
//   回望坡的顶是一片 32–34 米的平台（x −88..−40，z 316..340），西坡 0.35 左右的缓坡下到鞍部；
//   鞍部是一条东北—西南走向的谷（12–15 米），东北口开向回望北面的洼地；
//   竹里馆的台地 18.4 米（x −142..−130，z 240..252），西边陡升到西丘；
//   西丘顶 29–30 米（x −178..−158，z 264..280），砚池在它的南坡上。
//   院门原来在 (−85,300)、前院在 (−105,292)，落在回望北面的陡坎上，放不下；院门挪到回望平台的西北沿，
//   前院挪到鞍部谷底；晒画场 (−158,265) 在西丘东肩的竹丛里，挪到丘顶偏北的平处。

export type XZ = [number, number]

export const fwd = (yaw: number): XZ => [-Math.sin(yaw), -Math.cos(yaw)]
export const right = (yaw: number): XZ => [Math.cos(yaw), -Math.sin(yaw)]

// ───────────────────────────── 房间 ─────────────────────────────

export interface RoomDef {
  id: string
  name: string
  /** 中心 */
  at: XZ
  /** 这一间教的那一件事（文档、测试用） */
  idea: string
}

export const ROOMS: RoomDef[] = [
  { id: 'huiwang', name: '回望坡', at: [-50, 326], idea: '歇处①；墨滴在坡上，抢高处' },
  { id: 'yuanmen', name: '院门', at: [-97, 315], idea: '炭稿踩不住、挡不住；怎么走过就落成什么；一处只落一稿' },
  { id: 'qianyuan', name: '前院', at: [-124, 295], idea: '爬上院墙，版上不来；从墙头坠下' },
  { id: 'huashi', name: '画室', at: [-136, 246], idea: '歇处②；题壁；色标；劈开后门' },
  { id: 'shaihua', name: '晒画场', at: [-164, 262], idea: '第一次混编：扇翻版，爬上晒架坠击圭角' },
  { id: 'qiangtou', name: '墙头', at: [-156, 277], idea: '不放怪；走墙头上砚堂的屋顶' },
  { id: 'yantang', name: '砚堂', at: [-169, 284], idea: '歇处③，Boss 门口' },
]

// ───────────────────────────── 稿院的各处稿（drafts.ts 照这里建） ─────────────────────────────

export const GAOYUAN = {
  /** 院门：回望平台西北沿的一方石台，朝前院（西北偏西）开 */
  gate: { at: [-97, 315] as XZ, yaw: 0.94, base: { w: 9, d: 6 } },
  /** 前院：鞍部谷底，长边顺着谷（东北—西南）。a = 顺谷往西南，b = 横过谷往东南（朝回望） */
  court: { at: [-124, 295] as XZ, a: [-0.7071, 0.7071] as XZ, b: [0.7071, 0.7071] as XZ, halfA: 11, halfB: 10 },
  /** 爬山廊：院门石台的西北沿 → 前院东南墙的门口（自上而下） */
  corridor: { from: [-101.6, 310.5] as XZ, to: [-116.2, 301.4] as XZ },
  /** 前院里的石台（坠击落成），在院子当中偏西南 */
  terrace: { at: [-127.5, 296] as XZ, half: 2.1, h: 1.35 },
  /** 画室：竹里馆（不改它），题壁、画案、坐处画框都放在它周围 */
  hut: { at: [-136, 246] as XZ, yaw: -0.4 },
  /** 后门与廊桥：竹里馆台地的东南角 → 回望坡北面的西肩 */
  bridge: { door: [-131.6, 255.8] as XZ, to: [-104.5, 290.5] as XZ },
  /** 晒画场：西丘顶偏北，四副晒架（中心、朝向） */
  yard: {
    at: [-164, 262] as XZ,
    racks: [
      { at: [-170, 261] as XZ, yaw: 0.15 },
      { at: [-160, 257] as XZ, yaw: 0.15 },
      { at: [-168.5, 266.5] as XZ, yaw: 0.15 },
      { at: [-159.5, 265.5] as XZ, yaw: 0.15 },
    ],
  },
  /** 墙头：从晒画场东南角起，从竹子中间穿过去，最后一段斜搭到砚堂北坡的檐口下（人顺墙头走上屋面；折线，自北而南） */
  wall: [
    [-156.5, 270.5],
    [-160.5, 276.6],
    [-165.5, 279.8],
  ] as XZ[],
  /** 砚堂：面阔 12（x）进深 8（z），坐北朝南；南墙在 z ≤ 288 */
  hall: { at: [-169, 284] as XZ, w: 12, d: 7.4 },
} as const

// ───────────────────────────── 歇处 ─────────────────────────────

export interface RestDef {
  id: string
  name: string
  /** 坐处的 id（seats.ts 的，或 levels/drafts.ts 推进 SEATS 的）；砚池没有坐处，由墨猪石接手 */
  seat: string | null
  /** 重新点出时站在哪儿、朝哪儿 */
  stand: XZ
  yaw: number
  /** 重新点出时镜头看的那一点（不给 = 人身后） */
  look?: [number, number, number]
}

export const RESTS: RestDef[] = [
  { id: 'huiwang', name: '回望', seat: 'huiwang', stand: [-50.3, 327.6], yaw: 0.9 },
  { id: 'huashi', name: '画室', seat: 'huashi', stand: [-136.6, 251.6], yaw: 2.5 },
  // x −169 → −170.35。−169 正好是前檐当中那根檐柱（drafts.ts buildHall，柱在 z 287.2）的后面 0.8 米：
  // 点出来一推摇杆朝砚池走，人就抱着柱子爬上去了。挪到西边那一间的当中（和砚堂手卷的机位同一间），往前一推就下到砚池
  { id: 'yantang', name: '砚堂', seat: 'yantang', stand: [-170.35, 286.4], yaw: Math.PI },
  // 打赢墨猪以后：砚池北沿（在墨猪的场地里，只拿来当重新点出的地方）
  { id: 'yanchi', name: '砚池', seat: null, stand: [-170, 291.5], yaw: Math.PI },
]

export const restById = (id: string): RestDef | undefined => RESTS.find((r) => r.id === id)

// ───────────────────────────── 遭遇表 ─────────────────────────────

export interface SpawnDef {
  kind: 'modi' | 'ban' | 'guijiao'
  at: XZ
  yaw?: number
  /** 高出地面（晒架顶上的圭角） */
  lift?: number
}

export interface EncounterDef {
  id: string
  name: string
  /** 战场中心：入画、收稿都按它量 */
  center: XZ
  /** 走进这么近（或有一只醒了）就开打 */
  engage: number
  /** 入画半径：离开就收稿 */
  leash: number
  spawns: SpawnDef[]
  /** 提笔以后才有 */
  afterBrush?: boolean
}

/** 入画半径 */
export const LEASH = 40
/** 在战场上方这么高、待满这么久就收稿 */
export const HOVER_H = 8
export const HOVER_S = 6

export const ENCOUNTERS: EncounterDef[] = [
  {
    // 茅屋前的第一滴墨：提笔时落下，逃往南麓，停在回望坡北脚的乱石边等你
    id: 'diyidi',
    name: '第一滴墨',
    center: [-37, 272],
    // 16 → 12，和墨滴自己醒的距离（modi.ts MODI.alert）一样。
    // 原来 12–16 米之间已经交战（提示、乐声都起了），那一滴却看不见人，一直不过来
    engage: 12,
    leash: LEASH,
    afterBrush: true,
    spawns: [{ kind: 'modi', at: [-37, 272], yaw: 2.6 }],
  },
  {
    // 回望坡北面：三只在坡上，人从下面上来吃亏，绕到上面去
    id: 'huiwang',
    name: '回望坡',
    center: [-64, 288],
    engage: 18,
    leash: LEASH,
    spawns: [
      { kind: 'modi', at: [-60, 291], yaw: 0.2 },
      { kind: 'modi', at: [-67, 293], yaw: -0.2 },
      { kind: 'modi', at: [-64, 296], yaw: 0 },
    ],
  },
  {
    id: 'qianyuan',
    name: '前院',
    center: [-124, 295],
    engage: 14,
    leash: LEASH,
    spawns: [
      { kind: 'ban', at: [-129.5, 299.5], yaw: 0.8 },
      { kind: 'ban', at: [-122.5, 300.5], yaw: 0.6 },
      { kind: 'ban', at: [-131, 292], yaw: 1.2 },
      { kind: 'modi', at: [-120, 290], yaw: 0.7 },
      { kind: 'modi', at: [-125.5, 289], yaw: 0.9 },
    ],
  },
  {
    // 入画半径收到 19 米：砚堂（歇处③）就在晒画场南边二十来米（坐凳离场心 20.2 米、前廊 25 米），
    // 半径再大，人进了砚堂这一场还拖着（交战中坐不下），晒架上醒着的圭角也会从堂里把人叫回去。
    // 场子 18×18（角上离场心 12.7 米），墙头（离场心 11–18 米）还在半径里，上了砚堂的屋面就出去了
    id: 'shaihua',
    name: '晒画场',
    center: [-164, 262],
    engage: 13,
    leash: 19,
    spawns: [
      // 两幅会转过来的画：挂在晒架前
      { kind: 'ban', at: [-160, 258.6], yaw: 0.15 },
      { kind: 'ban', at: [-168.5, 268.1], yaw: 0.15 },
      // 架顶两只圭角
      { kind: 'guijiao', at: [-170, 261], lift: 3.7, yaw: 0.15 },
      { kind: 'guijiao', at: [-159.5, 265.5], lift: 3.7, yaw: 0.15 },
    ],
  },
]

export const encounterById = (id: string): EncounterDef | undefined => ENCOUNTERS.find((e) => e.id === id)

/** 疵的 id：'nanlu:<遭遇>:<序号>'（存档 blight 的键） */
export const blightId = (enc: string, i: number): string => `nanlu:${enc}:${i}`

/** 第一滴墨逃跑的路：笔山旁落下 → 往西南 → 回望坡北脚（折线，地面高度运行时取） */
export const FLEE_PATH: XZ[] = [
  [3.1, 204.2],
  [-2, 214],
  [-6, 228],
  [-14, 241],
  [-24, 254],
  [-31, 264],
  [-37, 272],
]
