// 桌面版的 preload（沙盒里跑，所以是 CommonJS、只能 require('electron')）。
//
// 经 contextBridge 往页面挂一个很小的 window.lbDesktop（类型见 desktop/api.d.ts）：
// 外壳名、操作系统、版本、退出、全屏。别的什么都不给：页面拿不到 Node，也拿不到 ipcRenderer。

import type { DesktopOs, LbDesktopApi } from './api.d.ts'

const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron')

/** 主进程经 additionalArguments 传进来的 --lb-version=… */
function argValue(name: string): string {
  const pre = `--${name}=`
  return process.argv.find((a) => a.startsWith(pre))?.slice(pre.length) ?? ''
}

const os: DesktopOs = process.platform === 'win32' || process.platform === 'linux' ? process.platform : 'darwin'

const api: LbDesktopApi = {
  shell: 'electron',
  os,
  version: argValue('lb-version'),
  quit: () => ipcRenderer.send('lb:quit'),
  setFullscreen: (on: boolean) => ipcRenderer.invoke('lb:fullscreen:set', on === true) as Promise<boolean>,
  isFullscreen: () => ipcRenderer.invoke('lb:fullscreen:get') as Promise<boolean>,
}

contextBridge.exposeInMainWorld('lbDesktop', api)
