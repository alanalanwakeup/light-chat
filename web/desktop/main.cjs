const { app, BrowserWindow, dialog, ipcMain, Menu, screen, session } = require('electron')
const { readFile } = require('node:fs/promises')
const { existsSync, readFileSync } = require('node:fs')
const { dirname, extname, join } = require('node:path')
const { settings, route, allowedSocket } = require('./routes.cjs')

const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
}

async function respond(config, request) {
  const { method } = request
  const target = route(config, method, request.url)
  if (!target) return new Response(null, { status: 403 })
  if (target.asset) {
    const connect = config.port ? `'self' ws://127.0.0.1:${config.port}` : "'none'"
    const headers = {
      'Content-Type': types[extname(target.asset)],
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; ` +
        `img-src 'self' data: blob:; connect-src ${connect}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    }
    try {
      return new Response(await readFile(join(__dirname, 'dist', target.asset)), { headers })
    } catch {
      return new Response(null, { status: 404 })
    }
  }
  // 只转发业务请求，防止入口返回页面、脚本或跳转替换客户端。
  const headers = new Headers()
  for (const name of ['content-type', 'authorization', 'x-lightchat-uid', 'x-lightchat-message']) {
    if (request.headers.has(name)) headers.set(name, request.headers.get(name))
  }
  try {
    const response = await fetch(target.url, {
      method, headers, redirect: 'error', signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
      body: method === 'POST' ? await request.arrayBuffer() : undefined,
    })
    return new Response(response.body, {
      status: response.status,
      headers: { 'Content-Type': response.headers.get('content-type') || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' },
    })
  } catch {
    return new Response(null, { status: 502 })
  }
}

function start() {
  const path = join(dirname(process.execPath), 'config.json')
  const config = settings(process.argv.slice(1), () => existsSync(path) ? readFileSync(path, 'utf8') : undefined)
  const client = session.fromPartition('lightchat')
  client.protocol.handle('http', request => respond(config, request))
  client.webRequest.onBeforeRequest({ urls: ['ws://*/*', 'wss://*/*'] }, ({ url }, next) => {
    next({ cancel: !allowedSocket(config, url) })
  })
  client.setPermissionRequestHandler((_contents, _permission, answer) => answer(false))
  client.setPermissionCheckHandler(() => false)
  Menu.setApplicationMenu(null)
  const win = new BrowserWindow({
    title: config.port ? 'LightChat · 轻聊' : 'LightChat · 离线演示',
    width: 300, height: 500, useContentSize: true, show: false, backgroundColor: '#ffffff',
    icon: join(__dirname, 'icon.png'),
    webPreferences: { session: client, sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: join(__dirname, 'preload.cjs') },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.on('page-title-updated', event => event.preventDefault())
  ipcMain.on('layout', (event, layout) => {
    if (win.isDestroyed() || event.senderFrame !== win.webContents.mainFrame) return
    const [width, height] = layout === 'chat' ? [1050, 900] : layout === 'reset' ? [354, 538] : [300, 500]
    const area = screen.getDisplayMatching(win.getBounds()).workAreaSize
    if (win.isMaximized()) win.unmaximize()
    win.setContentSize(Math.min(width, area.width - 24), Math.min(height, area.height - 64))
    win.center()
  })
  win.once('ready-to-show', () => win.show())
  return win.loadURL(config.origin + '/')
}

app.on('window-all-closed', () => app.quit())
app.whenReady().then(start).catch(() => {
  dialog.showErrorBox('LightChat 启动失败', '请检查端口配置和桌面包是否完整。')
  app.exit(1)
})
