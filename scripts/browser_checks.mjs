import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { preview } from 'vite'

const input = JSON.parse(readFileSync(0, 'utf8'))
const { chromium } = createRequire(input.review + '/package.json')('playwright')
const server = await preview({
  logLevel: 'silent',
  preview: { host: '127.0.0.1', port: input.port, strictPort: true },
})
const sockets = new Set()
server.httpServer.on('upgrade', (request, socket) => {
  if (request.url.startsWith('/ws/')) {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  }
})

let errors = 0
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' })
const visible = locator => locator.waitFor({ state: 'visible' })
const click = (page, name) => button(page, name).click()
const step = n => console.log('STEP ' + n)
const shot = (page, name) => page.screenshot({ path: input.screens + '/' + name + '.png' })

async function login(page, name, password) {
  await page.getByLabel('邮箱', { exact: true }).fill(name + '@example.invalid')
  await page.getByLabel('密码', { exact: true }).fill(password)
  await click(page, '登录')
}

async function home(page, name, remark) {
  await visible(page.getByRole('heading', { name: remark, level: 2, exact: true }))
  await visible(page.locator('footer').getByText(name, { exact: true }))
  await visible(page.getByRole('region', { name: '与' + remark + '的对话' }))
  assert.equal(await page.locator('.thread').count(), 1)
  assert.equal(await page.getByLabel('搜索会话').inputValue(), '')
  assert.equal(await page.getByLabel('消息草稿').inputValue(), '')
  assert(await button(page, '发送消息').isDisabled())
}

async function signedOut(page, name, remark) {
  await visible(button(page, '登录'))
  assert.equal(await page.locator('.inbox').count(), 0)
  assert.equal(await page.getByText(name, { exact: true }).count(), 0)
  assert.equal(await page.getByText(remark, { exact: true }).count(), 0)
  assert.equal(await page.getByLabel('密码', { exact: true }).inputValue(), '')
}

async function check(browser) {
  const options = { viewport: { width: 1280, height: 800 }, locale: 'zh-CN' }
  const [left, right] = await Promise.all([browser.newPage(options), browser.newPage(options)])
  assert.notEqual(left.context(), right.context())
  for (const page of [left, right]) {
    page.setDefaultTimeout(8000)
    page.on('pageerror', () => errors++)
    await page.goto(input.origin)
    await visible(button(page, '登录'))
  }
  await shot(left, 'login')
  step(1)
  await Promise.all([login(left, 'seven', input.seven), login(right, 'eight', input.eight)])
  await home(left, '七号', '甲')
  await home(right, '八号', '乙')
  await shot(left, 'inbox')
  step(2)

  await click(left, '联系人')
  await click(right, '联系人')
  await visible(button(left, /甲.*@demoeight/))
  await visible(button(right, /乙.*@demoseven/))
  assert.equal(await left.locator('.thread').count(), 2)
  assert.equal(await right.locator('.thread').count(), 1)
  await shot(right, 'contacts')
  step(3)
  await click(left, /Ten/)
  await visible(left.getByText('尚未建立会话'))
  step(4)
  await click(left, /甲.*@demoeight/)
  await click(left, '查看会话')
  await home(left, '七号', '甲')
  step(5)

  await right.setViewportSize({ width: 390, height: 844 })
  await click(right, /乙.*@demoseven/)
  await click(right, '返回联系人列表')
  await click(right, /乙.*@demoseven/)
  await click(right, '查看会话')
  await visible(right.getByRole('region', { name: '与乙的对话' }))
  assert(await right.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await shot(right, 'mobile')
  await click(right, '返回会话列表')
  await visible(right.getByLabel('搜索会话'))
  step(6)

  await left.getByLabel('搜索会话').fill('甲')
  await left.getByLabel('消息草稿').fill('临时草稿')
  await click(left, '退出登录')
  await signedOut(left, '七号', '甲')
  await login(left, 'seven', input.eight)
  await visible(left.getByRole('alert'))
  await signedOut(left, '七号', '甲')
  step(7)

  for (const socket of sockets) socket.destroy()
  await visible(right.getByText('连接已断开，请重新登录。'))
  await signedOut(right, '八号', '乙')
  step(8)
  await login(left, 'eight', input.eight)
  await home(left, '八号', '乙')
  await click(left, '退出登录')
  step(9)
  assert.equal(errors, 0)
  step(10)
}

let browser
try {
  browser = await chromium.launch()
  await check(browser)
} finally {
  await browser?.close()
  await server.close()
}
