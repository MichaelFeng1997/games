#!/usr/bin/env node
// 手工打一个 macOS 的桌面包（不用打包工具；做法同 Electron 文档「手动分发」一节）：
//
//   npm run build && npm run desktop:build && node tools/desktop-pack.mjs [--all-locales] [--zip] [--release]
//   → desktop/release/mac/Liubai.app（还有 --zip 时的 Liubai-mac-arm64.zip）
//
//   默认打的是「测试包」：Electron 的 fuse 原样，Playwright 能连上去跑冒烟（node tools/electron-smoke.mjs --app …）。
//   --release 打「发行包」：手工翻掉四个 fuse（见第 6 步），Playwright 就连不上了，只能黑盒地开。
//
// 做的事：
//   1. 把 node_modules 里的 Electron.app 复制一份（APFS 上是克隆，不占地方）
//   2. 去掉 Electron 自带的 default_app.asar；在 Contents/Resources/app/ 放进 package.json、desktop/out/、dist/
//   3. 主程序和四个 Helper 改名为 Liubai（Electron 按主程序的名字找 Helper；改了名 app.isPackaged 才是 true，开发者工具才关）
//   4. Info.plist：显示名「留白」、版本、bundle id（占位）、游戏类别（macOS 的游戏模式靠它）
//   5. 只留英文、简体、繁体三种 Chromium 语言包（--all-locales 全留）
//   6. 只在 --release 时：翻 fuse（Electron Framework 里那一串 “dL7pK…” 标记后面的开关字节，@electron/fuses 做的也就是这个）
//        RunAsNode                            关：ELECTRON_RUN_AS_NODE=1 不能把游戏当 node 用
//        EnableNodeOptionsEnvironmentVariable 关：NODE_OPTIONS 不起作用
//        EnableNodeCliInspectArguments        关：--inspect 不起作用（Steam 的 steam://run/<id>//<参数> 能从网页带参数启动游戏）
//        GrantFileProtocolExtraPrivileges     关：游戏不用 file://
//      没动的：OnlyLoadAppFromAsar、EmbeddedAsarIntegrityValidation（要先有 asar）；EnableCookieEncryption（要钥匙串，游戏不用 cookie）
//   7. 重新做一次 ad-hoc 签名（改了 Info.plist 和框架，原来的签名就不对了）
//
// 这不是正式的发行包：没有 asar、没有 Developer ID 签名和公证、只有 arm64。
// 那些要 @electron/packager（或 electron-builder）、@electron/asar、@electron/osx-sign、@electron/notarize，
// 现在还不装。

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from './lib.mjs'
import { DIST, ELECTRON, MAIN, ROOT, checkBuilt } from './electron-lib.mjs'

const args = parseArgs()
const NAME = 'Liubai'
const DISPLAY = '留白'
/** 占位：真的 bundle id 等注册 Apple 开发者账号时定 */
const BUNDLE_ID = 'com.liubai.game'
const PKG = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'))
const KEEP_LOCALES = new Set(['en.lproj', 'zh_CN.lproj', 'zh_TW.lproj', 'Base.lproj'])

if (process.platform !== 'darwin') {
  console.log('只会打 macOS 的包')
  process.exit(2)
}
checkBuilt()

const SRC_APP = resolve(ELECTRON, '../../..')
const OUT = resolve(ROOT, 'desktop/release/mac')
const APP = join(OUT, `${NAME}.app`)
const C = join(APP, 'Contents')

const t0 = Date.now()
rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })
// cp -c：APFS 上克隆（瞬间、不占空间）；不是 APFS 时退回普通复制
try {
  execFileSync('cp', ['-cR', SRC_APP, APP])
} catch {
  cpSync(SRC_APP, APP, { recursive: true, verbatimSymlinks: true })
}

// ── 2. 游戏本身 ──
rmSync(join(C, 'Resources/default_app.asar'), { force: true })
const APPDIR = join(C, 'Resources/app')
mkdirSync(join(APPDIR, 'desktop'), { recursive: true })
cpSync(resolve(MAIN, '..'), join(APPDIR, 'desktop/out'), { recursive: true })
cpSync(DIST, join(APPDIR, 'dist'), { recursive: true })
writeFileSync(
  join(APPDIR, 'package.json'),
  JSON.stringify({ name: PKG.name, productName: DISPLAY, version: PKG.version, private: true, type: 'module', main: 'desktop/out/main.js' }, null, 2) + '\n',
)

// ── 3、4. 改名、Info.plist ──
const plist = (file, key, type, value) => {
  try {
    execFileSync('plutil', ['-replace', key, `-${type}`, value, file])
  } catch {
    execFileSync('plutil', ['-insert', key, `-${type}`, value, file])
  }
}
renameSync(join(C, 'MacOS/Electron'), join(C, `MacOS/${NAME}`))
const mainPlist = join(C, 'Info.plist')
plist(mainPlist, 'CFBundleExecutable', 'string', NAME)
plist(mainPlist, 'CFBundleName', 'string', NAME)
plist(mainPlist, 'CFBundleDisplayName', 'string', DISPLAY)
plist(mainPlist, 'CFBundleIdentifier', 'string', BUNDLE_ID)
plist(mainPlist, 'CFBundleShortVersionString', 'string', PKG.version)
plist(mainPlist, 'CFBundleVersion', 'string', PKG.version)
plist(mainPlist, 'LSApplicationCategoryType', 'string', 'public.app-category.action-games')
plist(mainPlist, 'LSSupportsGameMode', 'bool', 'YES')
plist(mainPlist, 'NSHumanReadableCopyright', 'string', DISPLAY)

const FW = join(C, 'Frameworks')
for (const dir of readdirSync(FW).filter((n) => /^Electron Helper.*\.app$/.test(n))) {
  const suffix = dir.slice('Electron Helper'.length, -'.app'.length) // '' | ' (GPU)' | ' (Renderer)' | ' (Plugin)'
  const newName = `${NAME} Helper${suffix}`
  const hApp = join(FW, `${newName}.app`)
  renameSync(join(FW, dir), hApp)
  renameSync(join(hApp, 'Contents/MacOS', `Electron Helper${suffix}`), join(hApp, 'Contents/MacOS', newName))
  const p = join(hApp, 'Contents/Info.plist')
  plist(p, 'CFBundleExecutable', 'string', newName)
  plist(p, 'CFBundleName', 'string', newName)
  plist(p, 'CFBundleDisplayName', 'string', newName)
  const idSuffix = suffix.replace(/[ ()]/g, '').toLowerCase()
  plist(p, 'CFBundleIdentifier', 'string', `${BUNDLE_ID}.helper${idSuffix ? '.' + idSuffix : ''}`)
}

// ── 5. 语言包 ──
let dropped = 0
if (!args['all-locales']) {
  const res = join(FW, 'Electron Framework.framework/Versions/A/Resources')
  for (const n of readdirSync(res).filter((n) => n.endsWith('.lproj') && !KEEP_LOCALES.has(n))) {
    rmSync(join(res, n), { recursive: true, force: true })
    dropped++
  }
}

// ── 6. fuse（只在 --release 时）──
/** Electron 的 fuse 线：标记串之后一个版本字节、一个长度字节，然后每个 fuse 一个字节（'0' 关、'1' 开、'r' 已删） */
const FUSE_SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX')
/** FuseV1Options 的下标（@electron/fuses 的顺序） */
const FUSE = { RunAsNode: 0, EnableCookieEncryption: 1, EnableNodeOptionsEnvironmentVariable: 2, EnableNodeCliInspectArguments: 3, EnableEmbeddedAsarIntegrityValidation: 4, OnlyLoadAppFromAsar: 5, LoadBrowserProcessSpecificV8Snapshot: 6, GrantFileProtocolExtraPrivileges: 7 }
const FUSES_OFF = ['RunAsNode', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments', 'GrantFileProtocolExtraPrivileges']
const FW_BIN = join(C, 'Frameworks/Electron Framework.framework/Versions/A/Electron Framework')
/** 读出 fuse 线（{ 名字: '0' | '1' | 'r' }）；写的时候把 FUSES_OFF 里的翻成 '0' */
function fuses(write) {
  const bin = readFileSync(FW_BIN)
  const at = bin.indexOf(FUSE_SENTINEL)
  if (at < 0 || bin.indexOf(FUSE_SENTINEL, at + 1) >= 0) throw new Error('fuse 标记串没找到或不止一处（universal 包要逐个改）')
  const ver = bin[at + FUSE_SENTINEL.length]
  const len = bin[at + FUSE_SENTINEL.length + 1]
  const wire = at + FUSE_SENTINEL.length + 2
  if (ver !== 1) throw new Error(`不认得的 fuse 版本 ${ver}`)
  if (write) {
    for (const name of FUSES_OFF) {
      const i = FUSE[name]
      if (i >= len || bin[wire + i] === 0x72 /* r */) throw new Error(`fuse ${name} 不在这个 Electron 里`)
      bin[wire + i] = 0x30
    }
    // cp -c 克隆出来的文件，写的时候 APFS 自己分开，不会改到 node_modules 里那一份
    writeFileSync(FW_BIN, bin)
  }
  return Object.fromEntries(Object.entries(FUSE).filter(([, i]) => i < len).map(([n, i]) => [n, String.fromCharCode(bin[wire + i])]))
}
const fuseState = fuses(!!args.release)

// ── 7. 签名 ──
execFileSync('codesign', ['--force', '--deep', '--sign', '-', APP], { stdio: 'ignore' })
execFileSync('codesign', ['--verify', '--deep', '--strict', APP])

const du = (p) => Number(execFileSync('du', ['-sk', p]).toString().split('\t')[0]) * 1024
const MB = (b) => (b / 1048576).toFixed(1)
console.log(`打好了：${APP}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
console.log(`  ${MB(du(APP))} MB；其中游戏 ${MB(du(APPDIR))} MB；去掉了 ${dropped} 种语言`)
console.log(`  ${args.release ? '发行包：fuse 翻过了' : '测试包：fuse 原样（发行用 --release）'}：${Object.entries(fuseState).map(([n, v]) => `${n}=${v}`).join(' ')}`)
console.log(`  运行：open "${APP}"   或   "${join(C, 'MacOS', NAME)}" --lb-args="skipIntro=1"`)

if (args.zip) {
  const zip = join(OUT, `${NAME}-mac-arm64.zip`)
  execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', APP, zip])
  console.log(`  zip：${zip}（${MB(statSync(zip).size)} MB）`)
}
if (!existsSync(join(C, 'MacOS', NAME))) process.exit(1)
