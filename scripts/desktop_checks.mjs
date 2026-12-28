import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const input = JSON.parse(readFileSync(0, 'utf8'))
const { _electron } = createRequire(input.review + '/package.json')('playwright')
const clients = new Set()
const step = n => console.log('STEP ' + n)
const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
const visible = locator => locator.waitFor({ state: 'visible' })
const heading = (page, name) => visible(page.getByRole('heading', { name, exact: true }))
const log = page => page.getByRole('log')
let errors = 0

async function launch(name, args = []) {
  const home = join(process.env.HOME, name)
  mkdirSync(home, { recursive: true })
  const app = await _electron.launch({
    executablePath: input.app, cwd: home, timeout: 25000,
    env: { ...process.env, HOME: home },
    args: ['--disable-gpu', ...(input.testNoSandbox ? ['--no-sandbox'] : []), ...args],
  })
  clients.add(app)
  const page = await app.firstWindow({ timeout: 15000 })
  page.setDefaultTimeout(12000)
  page.on('pageerror', () => errors++)
  await heading(page, '登录 LightChat')
  assert.equal(await page.getByLabel('邮箱', { exact: true }).inputValue(), '')
  assert.equal(await page.getByLabel('密码', { exact: true }).inputValue(), '')
  assert(await page.locator('.login-picture').evaluate(image => image.naturalWidth > 0))
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
  return { app, page }
}

async function checkLayout(page, width, height) {
  await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height])
  const size = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])
  assert.deepEqual(size, [width, height])
}

async function login(client, name, remark) {
  const { page } = client
  const paths = []
  page.on('websocket', socket => paths.push(new URL(socket.url()).pathname))
  await page.getByLabel('邮箱', { exact: true }).fill(name + '@example.invalid')
  await page.getByLabel('密码', { exact: true }).fill(input[name])
  await click(page, '登录')
  await heading(page, remark)
  await visible(page.getByLabel('消息草稿'))
  assert.equal(paths.length, 1)
  return paths[0]
}

async function logout({ page }) {
  await click(page, '账号设置')
  await click(page, '退出登录')
  await heading(page, '登录 LightChat')
  assert.equal(await log(page).count(), 0)
}

async function close({ app, page }) {
  const exited = once(app.process(), 'exit', { signal: AbortSignal.timeout(12000) })
  await page.close()
  assert.deepEqual(await exited, [0, null])
  clients.delete(app)
}

async function send(source, target, text) {
  await source.getByLabel('消息草稿').fill(text)
  await click(source, '发送消息')
  await visible(log(target).getByText(text, { exact: true }))
  await visible(log(source).getByText('已发送', { exact: true }))
}

async function history(page) {
  await visible(log(page).getByText(input.messages[1], { exact: true }))
  assert.deepEqual(await log(page).locator('p').allTextContents(), input.messages)
}

try {
  const demo = await launch('offline')
  await checkLayout(demo.page, 300, 500)
  await demo.page.screenshot({ path: join(input.screens, 'login.png') })
  for (const action of ['注册', '忘记密码']) {
    await click(demo.page, action)
    await heading(demo.page, action)
    if (action === '注册') await checkLayout(demo.page, 300, 500)
    else await checkLayout(demo.page, 354, 538)
    await click(demo.page, '返回登录')
  }
  await click(demo.page, '体验离线演示')
  await heading(demo.page, '苏晴')
  await checkLayout(demo.page, 1050, 900)
  await demo.page.screenshot({ path: join(input.screens, 'chat.png') })
  step(1)
  await logout(demo)
  await checkLayout(demo.page, 300, 500)
  await close(demo)
  step(2)

  const path = join(dirname(input.app), 'config.json')
  writeFileSync(path, JSON.stringify({ port: input.gate, filePort: input.filePort }), { flag: 'wx' })
  const left = await launch('first')
  const node = await login(left, 'seven', '甲')
  // 第二个客户端必须实际使用命令行。第一个客户端重开时再恢复配置。
  writeFileSync(path, '{}')
  const right = await launch('second', ['--port=' + input.gate, '--file-port=' + input.filePort])
  const other = await login(right, 'eight', '乙')
  assert.deepEqual([node, other].sort(), ['/ws/node_a', '/ws/node_b'])
  step(3)
  await send(left.page, right.page, input.messages[0])
  step(4)
  await send(right.page, left.page, input.messages[1])
  await history(left.page)
  await history(right.page)
  step(5)
  await close(left)
  step(6)
  writeFileSync(path, JSON.stringify({ port: input.gate, filePort: input.filePort }))
  const reopened = await launch('first')
  await login(reopened, 'seven', '甲')
  await history(reopened.page)
  step(7)
  await logout(reopened)
  await close(reopened)
  await logout(right)
  await close(right)
  assert.equal(errors, 0)
  step(8)
} finally {
  await Promise.allSettled([...clients].map(app => app.close()))
}
