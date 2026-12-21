// 印章：方形，边缘有磨损，印泥不匀。全作唯一饱和的点缀。
//
// 两种刻法：
//   'bai' 白文——印面是色，字是绢色（字刻下去了）
//   'zhu' 朱文——只有边框和字是色（字留出来了）
// 颜色可以是任意 CSS 颜色；不给时用 var(--ui-seal)：没有朱砂时是墨色，得了朱砂变红（见 theme.ts）。

let defsReady = false

/** 在文档里放一次共用的滤镜（磨损的边、不匀的印泥） */
export function ensureSealDefs(): void {
  if (defsReady) return
  defsReady = true
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.style.position = 'absolute'
  svg.innerHTML = `
  <defs>
    <filter id="lb-seal-rough" x="-8%" y="-8%" width="116%" height="116%" color-interpolation-filters="sRGB">
      <feTurbulence type="fractalNoise" baseFrequency="0.09" numOctaves="2" seed="4" result="n1"/>
      <feDisplacementMap in="SourceGraphic" in2="n1" scale="3.2" xChannelSelector="R" yChannelSelector="G" result="d"/>
      <feTurbulence type="fractalNoise" baseFrequency="0.55" numOctaves="2" seed="11" result="n2"/>
      <feColorMatrix in="n2" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -3.4 2.55" result="speck"/>
      <feComposite in="d" in2="speck" operator="in"/>
    </filter>
  </defs>`
  document.body.appendChild(svg)
}

export interface SealOpts {
  kind?: 'bai' | 'zhu'
  color?: string
  /** 竖长的印（两个字时更自然） */
  tall?: boolean
}

/** 返回一段 SVG 字符串。大小由外层元素的 CSS 决定（宽度撑满，高度按比例） */
export function sealSvg(text: string, opts: SealOpts = {}): string {
  ensureSealDefs()
  const chars = Array.from(text)
  const kind = opts.kind ?? 'bai'
  const color = opts.color ?? 'var(--ui-seal)'
  const n = chars.length
  const tall = opts.tall ?? n === 2
  const W = 100
  const H = tall ? 150 : 100
  // 印文用随游戏发的朱雀仿宋，描一圈同色的边加重（每台机器上一样）；系统宋体只兜底
  const font = `font-family="'Liubai Text','Songti SC','STSong','Noto Serif SC',serif" font-weight="400"`
  const fg = kind === 'bai' ? 'rgb(var(--ui-mist, 236 225 195))' : color
  let glyphs = ''
  const put = (ch: string, x: number, y: number, size: number) => {
    glyphs += `<text x="${x}" y="${y}" font-size="${size}" ${font} fill="${fg}" stroke="${fg}" stroke-width="2.2" stroke-linejoin="round" text-anchor="middle" dominant-baseline="central">${ch}</text>`
  }
  if (n === 1) put(chars[0], W / 2, H / 2 + 2, tall ? 78 : 66)
  else if (n === 2) {
    put(chars[0], W / 2, H * 0.29 + 2, 58)
    put(chars[1], W / 2, H * 0.71, 58)
  } else if (n === 3) {
    // 右边一列两个字，左边一个长字
    put(chars[0], W * 0.71, H * 0.29 + 2, 40)
    put(chars[1], W * 0.71, H * 0.71, 40)
    put(chars[2], W * 0.29, H / 2, 46)
  } else {
    // 四字：先右列、后左列，自上而下
    put(chars[0], W * 0.71, H * 0.29 + 2, 40)
    put(chars[1], W * 0.71, H * 0.71, 40)
    put(chars[2], W * 0.29, H * 0.29 + 2, 40)
    put(chars[3], W * 0.29, H * 0.71, 40)
  }
  const body =
    kind === 'bai'
      ? `<rect x="3" y="3" width="${W - 6}" height="${H - 6}" rx="3" fill="${color}"/>`
      : `<rect x="6" y="6" width="${W - 12}" height="${H - 12}" rx="2" fill="none" stroke="${color}" stroke-width="6.5"/>`
  return `<svg class="lb-seal-svg" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg"><g filter="url(#lb-seal-rough)">${body}${glyphs}</g></svg>`
}
