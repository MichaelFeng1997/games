import type { ComponentType } from 'react'
import type { SceneProps } from '../core/game'
import type { Mood } from '../core/Field'
import C1Embody from './C1Embody'
import C2Mask from './C2Mask'
import C3Ask from './C3Ask'
import C4Voyage from './C4Voyage'
import C5Undertow from './C5Undertow'
import C6Arrive from './C6Arrive'

export interface ChapterDef {
  id: string
  no: string
  name: string
  /** 这一章在计算机科学里对应的主题 */
  topic: string
  mood: Mood
  /** 背景音的根音（Hz） */
  pad: number
  /** 背景的光晕 */
  glow: string
  Scene: ComponentType<SceneProps>
  /** 旅行笔记：故事里的说法 → 现实里的名字 */
  pairs: [string, string][]
  fact: string
}

/**
 * 第一幕 · 去信。
 * 新的章节只需要：写一个接收 { onDone } 的场景组件，然后在这里登记。
 * 钟、旁白、章节卡、笔记和存档都由外层统一处理。
 */
export const CHAPTERS: ChapterDef[] = [
  {
    id: 'embody', no: '一', name: '化身', topic: '编码', mood: 'machine', pad: 110,
    glow: 'radial-gradient(ellipse at 50% 42%, rgba(255,197,110,.07), transparent 60%)',
    Scene: C1Embody,
    pairs: [['八盏灯', '一个字节（8 bit）'], ['亮与不亮', '二进制的 1 和 0'], ['字的“名字”', '字符编码 UTF-8']],
    fact: '一个汉字在 UTF-8 里通常占三个字节，一个英文字母只占一个。你此刻读到的每一个字，在机器里都是这样一串亮灭。',
  },
  {
    id: 'mask', no: '二', name: '面具', topic: '加密', mood: 'machine', pad: 98,
    glow: 'radial-gradient(ellipse at 50% 42%, rgba(255,93,115,.05), transparent 62%)',
    Scene: C2Mask,
    pairs: [['面具', '密钥'], ['亮处翻转', '异或运算 XOR'], ['隔空调出同一种颜色', 'Diffie–Hellman 密钥交换']],
    fact: '你每打开一个 https 网页，浏览器都会先和服务器“调一次颜色”，再用调出的密钥，把之后说的每一句话都戴上面具。',
  },
  {
    id: 'ask', no: '三', name: '问路', topic: '查找', mood: 'machine', pad: 123.47,
    glow: 'radial-gradient(ellipse at 50% 46%, rgba(127,214,255,.07), transparent 60%)',
    Scene: C3Ask,
    pairs: [['一页一页翻', '线性查找 O(n)'], ['每次扔掉一半', '二分查找 O(log n)'], ['把号码换成门牌', '域名解析 DNS']],
    fact: '把四十亿条记录排好序，找到其中任何一条都不超过三十二次比较。数据库之所以要建索引，就是为了让世界“有序”。',
  },
  {
    id: 'voyage', no: '四', name: '远行', topic: '路由', mood: 'sea', pad: 82.41,
    glow: 'radial-gradient(ellipse at 62% 50%, rgba(70,130,255,.11), transparent 62%)',
    Scene: C4Voyage,
    pairs: [['一站一站换乘', '路由'], ['线上的毫秒数', '网络延迟'], ['回声最先到的路', '最短路径算法 Dijkstra']],
    fact: '全世界绝大部分的跨洋数据走的是海底光缆，而不是卫星。光缆每年会断上一两百次，路由器们会像你刚才那样，重新喊一声，再找出一条路。',
  },
  {
    id: 'undertow', no: '五', name: '暗流', topic: '纠错', mood: 'sea', pad: 73.42,
    glow: 'radial-gradient(ellipse at 50% 44%, rgba(70,130,255,.13), transparent 58%)',
    Scene: C5Undertow,
    pairs: [['多系的三盏灯', '校验位'], ['每个圈里都是双数', '奇偶校验'], ['三个圈，七盏灯', '汉明码 Hamming(7,4)']],
    fact: '七十多年前，理查德·汉明受够了机器一出错就在周末罢工，于是发明了这种能自己找到并改正错误的编码。今天的内存、硬盘、二维码和深空探测器，用的都是它的后代。',
  },
  {
    id: 'arrive', no: '六', name: '抵达', topic: '解码', mood: 'dawn', pad: 110,
    glow: 'radial-gradient(ellipse at 50% 44%, rgba(255,197,110,.12), transparent 62%)',
    Scene: C6Arrive,
    pairs: [['再戴一次面具', '解密'], ['把光变回字', '解码'], ['等下一帧', '屏幕刷新：60Hz ≈ 16.7 毫秒一帧']],
    fact: '你刚刚陪它走过的一切，在现实里每天发生上千亿次。每一次，都不到一眨眼。',
  },
]
